"""Caller authentication and per-caller rate limiting for the AI service.

A request is accepted when it carries either
- `Authorization: Bearer <Clerk session JWT>`, verified (RS256) against the JWKS at `CLERK_JWKS_URL`, or
- `X-Service-Token: <SERVICE_TOKEN>` (internal callers such as the WhatsApp bot).

Every authenticated caller is then rate limited (30/min, 200/day, in memory). Demo guests also have a
per-guest daily count and share one global daily budget; both live in Redis when `REDIS_URL` is set, so a
restart (a free host waking from sleep) does not reset them.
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
    guest: bool = False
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


def verify_session_token(token: str) -> tuple[str, bool]:
    """Return (Clerk user id, is_guest) of a valid session token, or raise 401.

    A demo guest carries the custom session-token claim `guest` (true or "true")."""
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
    guest_claim = claims.get("guest")
    is_guest = guest_claim is True or guest_claim == "true"
    return user_id, is_guest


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
    user_id, is_guest = verify_session_token(token.strip())
    return UserCaller(user_id=user_id, guest=is_guest)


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


class MemoryDailyCounter:
    """At most `limit` hits per key per UTC calendar day, in this process only (resets on restart)."""

    def __init__(self, limit: int, clock: Callable[[], float] = time.time):
        self.limit = limit
        self.clock = clock
        self._counts: dict[tuple[str, str], int] = {}
        self._lock = threading.Lock()

    def hit(self, key: str) -> bool:
        day = utc_day(self.clock())
        with self._lock:
            # Keep only today's counts so memory stays bounded.
            for k in [k for k in self._counts if k[1] != day]:
                del self._counts[k]
            count = self._counts.get((key, day), 0)
            if count >= self.limit:
                return False
            self._counts[(key, day)] = count + 1
            return True


class RedisDailyCounter:
    """`MemoryDailyCounter` backed by Redis (INCR + EXPIRE on a per-UTC-day key), shared by every process and
    kept across restarts. If Redis fails, it logs and falls back to an in-memory count for that call."""

    TTL_SECONDS = 26 * 3600  # a day plus slack, so a key outlives its own UTC day

    def __init__(self, client, name: str, limit: int, clock: Callable[[], float] = time.time):
        self._r = client
        self.name = name
        self.limit = limit
        self.clock = clock
        self._fallback = MemoryDailyCounter(limit, clock)

    def hit(self, key: str) -> bool:
        redis_key = f"aicap:{self.name}:{key}:{utc_day(self.clock())}"
        try:
            count = int(self._r.incr(redis_key))
            if count == 1:
                self._r.expire(redis_key, self.TTL_SECONDS)
        except Exception as exc:  # noqa: BLE001 - any Redis/network failure
            log.warning("Daily counter %s: Redis unavailable (%s); counting in memory", self.name, type(exc).__name__)
            return self._fallback.hit(key)
        return count <= self.limit


DailyCounter = Union[MemoryDailyCounter, RedisDailyCounter]


def utc_day(ts: float) -> str:
    return time.strftime("%Y-%m-%d", time.gmtime(ts))


def daily_counter_from_env(name: str, limit: int) -> DailyCounter:
    """Redis-backed when `REDIS_URL` is set (same connection style as the Directions cache), else in memory."""
    url = os.getenv("REDIS_URL")
    if not url:
        return MemoryDailyCounter(limit)
    import redis

    return RedisDailyCounter(redis.Redis.from_url(url, socket_timeout=2), name=name, limit=limit)


def demo_mode() -> bool:
    return os.getenv("DEMO_MODE", "").strip().lower() == "true"


limiter = RateLimiter()
# Service callers (the WhatsApp bot) relay many users through one token, so they get a separate, larger budget.
service_limiter = RateLimiter(per_minute=600, per_day=20_000)
# Demo guests (Clerk session token claim `guest`): 5/min each (in memory), a per-guest daily count, and one
# global daily budget for all guests. The daily ones reset at 00:00 UTC.
guest_limiter = RateLimiter(per_minute=5, per_day=10**9)
guest_daily = daily_counter_from_env("guest", int(os.getenv("GUEST_DAILY_LIMIT", "20")))
guest_budget = daily_counter_from_env("budget", int(os.getenv("GUEST_DAILY_BUDGET", "50")))
GUEST_BUDGET_KEY = "guests"
GUEST_BUDGET_MESSAGE = "The demo's daily AI budget is used up. Try again tomorrow or run it locally."


def current_caller(request: Request) -> Caller:
    """FastAPI dependency: authenticate the caller (401) and apply the per-caller rate limit (429)."""
    caller = authenticate(request)
    if caller.kind == "user" and caller.guest:
        if not guest_limiter.hit(caller.rate_key) or not guest_daily.hit(caller.rate_key):
            raise HTTPException(status_code=429, detail="Too many requests")
        if not guest_budget.hit(GUEST_BUDGET_KEY):
            raise HTTPException(status_code=429, detail=GUEST_BUDGET_MESSAGE)
        return caller
    bucket = service_limiter if caller.kind == "service" else limiter
    if not bucket.hit(caller.rate_key):
        raise HTTPException(status_code=429, detail="Too many requests")
    # Fail closed on the demo: should the Clerk `guest` claim be missing, every web user still spends the
    # global budget, so the cost cap holds (the owner's own calls count too).
    if caller.kind == "user" and demo_mode() and not guest_budget.hit(GUEST_BUDGET_KEY):
        raise HTTPException(status_code=429, detail=GUEST_BUDGET_MESSAGE)
    return caller
