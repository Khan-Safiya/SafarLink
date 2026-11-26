"""Caller authentication and per-caller rate limiting for the AI service.

A request is accepted when it carries either
- `Authorization: Bearer <Clerk session JWT>`, verified (RS256) against the JWKS at `CLERK_JWKS_URL`, or
- `X-Service-Token: <SERVICE_TOKEN>` (internal callers such as the WhatsApp bot).

Every authenticated caller is then rate limited (30/min, 200/day, in memory; Redis in Plan 3).
"""
from __future__ import annotations

import hmac
import logging
import os
import threading
import time
from collections import defaultdict, deque
from dataclasses import dataclass
from functools import lru_cache
from typing import Callable, Literal, Union

import jwt
from fastapi import HTTPException, Request

log = logging.getLogger(__name__)

SERVICE_NAME = "service"
_JWT_LEEWAY_SECONDS = 5


@dataclass(frozen=True)
class UserCaller:
    user_id: str
    kind: Literal["user"] = "user"

    @property
    def rate_key(self) -> str:
        return f"user:{self.user_id}"


@dataclass(frozen=True)
class ServiceCaller:
    name: str
    kind: Literal["service"] = "service"

    @property
    def rate_key(self) -> str:
        return f"service:{self.name}"


Caller = Union[UserCaller, ServiceCaller]


def _unauthenticated() -> HTTPException:
    return HTTPException(status_code=401, detail="Unauthenticated")


@lru_cache(maxsize=4)
def _jwk_client(url: str) -> jwt.PyJWKClient:
    # PyJWKClient caches the fetched key set itself; lru_cache keeps one client per URL.
    return jwt.PyJWKClient(url, cache_keys=True)


def _authorized_parties() -> list[str]:
    raw = os.getenv("CLERK_AUTHORIZED_PARTIES", "")
    return [p.strip() for p in raw.split(",") if p.strip()]


def verify_session_token(token: str) -> str:
    """Return the Clerk user id (`sub`) of a valid session token, or raise 401."""
    jwks_url = os.getenv("CLERK_JWKS_URL", "").strip()
    if not jwks_url:
        log.warning("Bearer token received but CLERK_JWKS_URL is not set; rejecting")
        raise _unauthenticated()
    try:
        signing_key = _jwk_client(jwks_url).get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256"],
            leeway=_JWT_LEEWAY_SECONDS,
            options={"require": ["exp", "sub"], "verify_exp": True, "verify_nbf": True},
        )
    except jwt.PyJWTError as exc:
        log.info("Rejected session token: %s", type(exc).__name__)
        raise _unauthenticated() from None

    parties = _authorized_parties()
    if parties and claims.get("azp") not in parties:
        raise _unauthenticated()

    user_id = claims.get("sub")
    if not isinstance(user_id, str) or not user_id:
        raise _unauthenticated()
    return user_id


def authenticate(request: Request) -> Caller:
    """Resolve the caller from the request headers, or raise 401."""
    service_token = request.headers.get("x-service-token")
    if service_token is not None:
        expected = os.getenv("SERVICE_TOKEN", "")
        if expected and hmac.compare_digest(service_token.encode(), expected.encode()):
            return ServiceCaller(name=SERVICE_NAME)
        raise _unauthenticated()

    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise _unauthenticated()
    return UserCaller(user_id=verify_session_token(token.strip()))


class RateLimiter:
    """Sliding-window limiter: at most `per_minute` hits in any 60 s and `per_day` in any 24 h, per key."""

    MINUTE = 60.0
    DAY = 24 * 3600.0

    def __init__(self, per_minute: int = 30, per_day: int = 200, clock: Callable[[], float] = time.monotonic):
        self.per_minute = per_minute
        self.per_day = per_day
        self.clock = clock
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = threading.Lock()

    def hit(self, key: str) -> bool:
        """Record a hit for `key` and return True, or return False (recording nothing) if over a limit."""
        now = self.clock()
        with self._lock:
            hits = self._hits[key]
            while hits and hits[0] <= now - self.DAY:
                hits.popleft()
            if len(hits) >= self.per_day:
                return False
            in_last_minute = sum(1 for t in reversed(hits) if t > now - self.MINUTE)
            if in_last_minute >= self.per_minute:
                return False
            hits.append(now)
            return True


limiter = RateLimiter()
# Service callers (the WhatsApp bot) relay many users through one token, so they get a separate, larger budget.
service_limiter = RateLimiter(per_minute=600, per_day=20_000)


def current_caller(request: Request) -> Caller:
    """FastAPI dependency: authenticate the caller (401) and apply the per-caller rate limit (429)."""
    caller = authenticate(request)
    bucket = service_limiter if caller.kind == "service" else limiter
    if not bucket.hit(caller.rate_key):
        raise HTTPException(status_code=429, detail="Too many requests")
    return caller
