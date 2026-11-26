"""Auth + rate-limit tests for the AI service. No Groq, no Google, no Clerk: agents are stubbed
and the Clerk JWKS lookup is replaced by an in-test RSA key."""
import os
import time
from types import SimpleNamespace

# main.py refuses to import without these; dummy values (googlemaps wants an "AIza" prefix).
os.environ.setdefault("GROQ_API_KEY", "gsk_test_dummy")
os.environ.setdefault("GOOGLE_MAPS_API_KEY", "AIza_test_dummy")

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

import auth
import main
from planner.state import TripRequest

SERVICE_TOKEN = "test-service-token"
JWKS_URL = "https://clerk.example.test/.well-known/jwks.json"


class FakeClock:
    def __init__(self, start=1_000_000.0):
        self.now = start

    def __call__(self):
        return self.now

    def advance(self, seconds):
        self.now += seconds


@pytest.fixture(scope="module")
def rsa_key():
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


@pytest.fixture
def clock():
    return FakeClock()


@pytest.fixture
def client(monkeypatch, rsa_key, clock):
    monkeypatch.setenv("SERVICE_TOKEN", SERVICE_TOKEN)
    monkeypatch.setenv("CLERK_JWKS_URL", JWKS_URL)
    monkeypatch.delenv("CLERK_AUTHORIZED_PARTIES", raising=False)
    monkeypatch.delenv("DEMO_MODE", raising=False)

    # Point the JWKS lookup at the in-test key instead of Clerk.
    fake_jwk_client = SimpleNamespace(
        get_signing_key_from_jwt=lambda token: SimpleNamespace(key=rsa_key.public_key())
    )
    monkeypatch.setattr(auth, "_jwk_client", lambda url: fake_jwk_client)
    monkeypatch.setattr(auth, "limiter", auth.RateLimiter(per_minute=30, per_day=200, clock=clock))
    monkeypatch.setattr(auth, "service_limiter", auth.RateLimiter(per_minute=600, per_day=20000, clock=clock))

    stub_state = {"status": "ok", "request": TripRequest(intent="trip", origin="A", destination="B"), "trace": []}
    monkeypatch.setattr(main, "run_plan", lambda q: stub_state)
    monkeypatch.setattr(main, "run_app_assistant", lambda q: {"answer": "stub"})
    monkeypatch.setattr(main, "get_pune_weather", lambda: {"temperature_c": 30})
    return TestClient(main.app)


def make_jwt(key, *, sub="user_123", exp_delta=300, **extra):
    now = int(time.time())
    claims = {"sub": sub, "iat": now, "nbf": now - 5, "exp": now + exp_delta, **extra}
    return jwt.encode(claims, key, algorithm="RS256", headers={"kid": "test-kid"})


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


SERVICE = {"X-Service-Token": SERVICE_TOKEN}


def test_agent_without_auth_is_401(client):
    res = client.post("/agent", json={"query": "Shivajinagar to Hinjewadi"})
    assert res.status_code == 401
    assert res.json() == {"detail": "Unauthenticated"}


def test_wrong_service_token_is_401(client):
    res = client.post("/agent", json={"query": "x"}, headers={"X-Service-Token": "nope"})
    assert res.status_code == 401


def test_service_token_passes(client):
    res = client.post("/agent", json={"query": "Shivajinagar to Hinjewadi"}, headers=SERVICE)
    assert res.status_code == 200
    assert res.json()["buddy"]["type"] == "route"  # stubbed planner run, legacy /agent shape


def test_empty_service_token_env_never_matches(client, monkeypatch):
    monkeypatch.setenv("SERVICE_TOKEN", "")
    res = client.post("/agent", json={"query": "x"}, headers={"X-Service-Token": ""})
    assert res.status_code == 401


def test_valid_jwt_passes(client, rsa_key):
    res = client.post("/app-assistant", json={"query": "how do I book?"}, headers=bearer(make_jwt(rsa_key)))
    assert res.status_code == 200


def test_expired_jwt_is_401(client, rsa_key):
    res = client.post("/app-assistant", json={"query": "x"}, headers=bearer(make_jwt(rsa_key, exp_delta=-60)))
    assert res.status_code == 401
    assert res.json() == {"detail": "Unauthenticated"}


def test_jwt_signed_by_other_key_is_401(client):
    other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    res = client.post("/app-assistant", json={"query": "x"}, headers=bearer(make_jwt(other)))
    assert res.status_code == 401


def test_hs256_jwt_is_401(client):
    claims = {"sub": "u", "exp": int(time.time()) + 60}
    token = jwt.encode(claims, "a-shared-secret-of-32-bytes-min!", algorithm="HS256")
    res = client.post("/app-assistant", json={"query": "x"}, headers=bearer(token))
    assert res.status_code == 401


def test_authorized_parties_checked_when_set(client, rsa_key, monkeypatch):
    monkeypatch.setenv("CLERK_AUTHORIZED_PARTIES", "http://localhost:5173, https://safarlink.example")
    good = make_jwt(rsa_key, azp="https://safarlink.example")
    bad = make_jwt(rsa_key, azp="https://evil.example")
    missing = make_jwt(rsa_key)
    assert client.post("/app-assistant", json={"query": "x"}, headers=bearer(good)).status_code == 200
    assert client.post("/app-assistant", json={"query": "x"}, headers=bearer(bad)).status_code == 401
    assert client.post("/app-assistant", json={"query": "x"}, headers=bearer(missing)).status_code == 401


def test_weather_requires_auth(client):
    assert client.get("/weather").status_code == 401
    assert client.get("/weather", headers=SERVICE).status_code == 200


def test_config_endpoint_is_gone(client):
    assert client.get("/config").status_code == 404
    assert client.get("/config", headers=SERVICE).status_code == 404


def test_health_is_open(client):
    res = client.get("/health")
    assert res.status_code == 200
    assert res.json() == {"status": "healthy"}


def test_31st_call_in_a_minute_is_429_then_recovers(client, rsa_key, clock):
    headers = bearer(make_jwt(rsa_key))
    for _ in range(30):
        assert client.post("/app-assistant", json={"query": "x"}, headers=headers).status_code == 200
    res = client.post("/app-assistant", json={"query": "x"}, headers=headers)
    assert res.status_code == 429
    clock.advance(61)
    assert client.post("/app-assistant", json={"query": "x"}, headers=headers).status_code == 200


def test_rate_limit_is_per_caller(client, rsa_key):
    alice = bearer(make_jwt(rsa_key, sub="alice"))
    bob = bearer(make_jwt(rsa_key, sub="bob"))
    for _ in range(30):
        client.post("/app-assistant", json={"query": "x"}, headers=alice)
    assert client.post("/app-assistant", json={"query": "x"}, headers=alice).status_code == 429
    assert client.post("/app-assistant", json={"query": "x"}, headers=bob).status_code == 200


def test_daily_limit_is_200(client, rsa_key, clock):
    alice = bearer(make_jwt(rsa_key, sub="alice"))
    for i in range(200):
        if i and i % 30 == 0:
            clock.advance(61)
        assert client.get("/weather", headers=alice).status_code == 200
    clock.advance(61)
    assert client.get("/weather", headers=alice).status_code == 429
    clock.advance(24 * 3600)
    assert client.get("/weather", headers=alice).status_code == 200


def test_service_caller_has_its_own_higher_limit(client):
    # The WhatsApp bot serves many users through one service token, so it must not hit the per-user 30/min cap.
    for _ in range(100):
        assert client.get("/weather", headers=SERVICE).status_code == 200


def test_http_exception_keeps_its_status_not_502(client):
    res = client.post("/agent", json={"query": "   "}, headers=SERVICE)
    assert res.status_code == 400
    assert res.json() == {"detail": "Query must not be empty."}


def test_unexpected_error_is_502(monkeypatch, client):
    def boom(q):
        raise RuntimeError("upstream down")

    monkeypatch.setattr(main, "run_app_assistant", boom)
    res = TestClient(main.app, raise_server_exceptions=False).post(
        "/app-assistant", json={"query": "x"}, headers=SERVICE
    )
    assert res.status_code == 502


def test_rate_limiter_unit():
    clock = FakeClock()
    limiter = auth.RateLimiter(per_minute=2, per_day=3, clock=clock)
    assert limiter.hit("k") and limiter.hit("k")
    assert not limiter.hit("k")
    assert limiter.hit("other")
    clock.advance(60.01)
    assert limiter.hit("k")
    clock.advance(60.01)
    assert not limiter.hit("k")  # day budget of 3 spent


# --- demo guests (Plan 4) -------------------------------------------------------------------------

BUDGET_MSG = "The demo's daily AI budget is used up. Try again tomorrow or run it locally."


@pytest.fixture
def guest_limits(monkeypatch, clock):
    """Fresh, clock-controlled guest limiters so tests never share the module singletons."""
    monkeypatch.delenv("DEMO_MODE", raising=False)
    monkeypatch.setattr(auth, "guest_limiter", auth.RateLimiter(per_minute=5, per_day=10**9, clock=clock))
    monkeypatch.setattr(auth, "guest_daily", auth.MemoryDailyCounter(limit=20, clock=clock))
    monkeypatch.setattr(auth, "guest_budget", auth.MemoryDailyCounter(limit=150, clock=clock))


def _verify(rsa_key, monkeypatch, **extra):
    monkeypatch.setenv("CLERK_JWKS_URL", JWKS_URL)
    monkeypatch.delenv("CLERK_AUTHORIZED_PARTIES", raising=False)
    monkeypatch.setattr(
        auth, "_jwk_client",
        lambda url: SimpleNamespace(get_signing_key_from_jwt=lambda t: SimpleNamespace(key=rsa_key.public_key())),
    )
    return auth.verify_session_token(make_jwt(rsa_key, **extra))


def test_guest_claim_true_marks_caller_as_guest(rsa_key, monkeypatch):
    assert _verify(rsa_key, monkeypatch, guest=True) == ("user_123", True)


def test_guest_claim_string_true_counts(rsa_key, monkeypatch):
    assert _verify(rsa_key, monkeypatch, guest="true") == ("user_123", True)


def test_missing_guest_claim_is_a_normal_user(rsa_key, monkeypatch):
    assert _verify(rsa_key, monkeypatch) == ("user_123", False)
    assert _verify(rsa_key, monkeypatch, guest="false") == ("user_123", False)


def test_guest_is_limited_to_daily_guest_limit(client, rsa_key, clock, guest_limits):
    headers = bearer(make_jwt(rsa_key, sub="guest_1", guest=True))
    for i in range(20):
        if i and i % 5 == 0:
            clock.advance(61)
        assert client.get("/weather", headers=headers).status_code == 200
    clock.advance(61)
    res = client.get("/weather", headers=headers)
    assert res.status_code == 429
    assert res.json() == {"detail": "Too many requests"}


def test_global_guest_budget_returns_budget_message(client, rsa_key, monkeypatch, clock, guest_limits):
    monkeypatch.setattr(auth, "guest_budget", auth.MemoryDailyCounter(limit=1, clock=clock))
    one = bearer(make_jwt(rsa_key, sub="guest_1", guest=True))
    two = bearer(make_jwt(rsa_key, sub="guest_2", guest=True))
    assert client.get("/weather", headers=one).status_code == 200
    res = client.get("/weather", headers=two)
    assert res.status_code == 429
    assert res.json() == {"detail": BUDGET_MSG}


def test_normal_users_do_not_spend_the_guest_budget(client, rsa_key, monkeypatch, clock, guest_limits):
    monkeypatch.setattr(auth, "guest_budget", auth.MemoryDailyCounter(limit=1, clock=clock))
    alice = bearer(make_jwt(rsa_key, sub="alice"))
    for _ in range(5):
        assert client.get("/weather", headers=alice).status_code == 200
    assert client.get("/weather", headers=SERVICE).status_code == 200
    assert client.get("/weather", headers=bearer(make_jwt(rsa_key, sub="g", guest=True))).status_code == 200


def test_demo_mode_logs_guest_claim_warning(monkeypatch, caplog):
    monkeypatch.setenv("DEMO_MODE", "true")
    with caplog.at_level("WARNING"):
        main.warn_if_demo_mode()
    assert "DEMO_MODE is on: guests are limited only if" in caplog.text
    assert "'guest' claim" in caplog.text
    caplog.clear()
    monkeypatch.setenv("DEMO_MODE", "false")
    main.warn_if_demo_mode()
    assert caplog.text == ""


def test_budget_is_daily_only_with_no_minute_cap(client, rsa_key, clock, guest_limits):
    # 60+ guest calls in one minute (from many guests) must not be reported as "daily budget used up".
    for i in range(70):
        headers = bearer(make_jwt(rsa_key, sub=f"guest_{i}", guest=True))
        assert client.get("/weather", headers=headers).status_code == 200


def test_guest_counts_reset_on_the_next_utc_day(client, rsa_key, monkeypatch, clock, guest_limits):
    monkeypatch.setattr(auth, "guest_budget", auth.MemoryDailyCounter(limit=1, clock=clock))
    headers = bearer(make_jwt(rsa_key, sub="guest_1", guest=True))
    assert client.get("/weather", headers=headers).status_code == 200
    assert client.get("/weather", headers=headers).status_code == 429
    clock.advance(24 * 3600)
    assert client.get("/weather", headers=headers).status_code == 200


def test_demo_mode_counts_normal_users_against_the_budget(client, rsa_key, monkeypatch, clock, guest_limits):
    """Fail closed: if the owner forgets the Clerk `guest` claim, guests still cannot pass the global cap."""
    monkeypatch.setenv("DEMO_MODE", "true")
    monkeypatch.setattr(auth, "guest_budget", auth.MemoryDailyCounter(limit=2, clock=clock))
    alice = bearer(make_jwt(rsa_key, sub="alice"))
    assert client.get("/weather", headers=alice).status_code == 200
    assert client.get("/weather", headers=alice).status_code == 200
    res = client.get("/weather", headers=alice)
    assert res.status_code == 429
    assert res.json() == {"detail": BUDGET_MSG}
    assert client.get("/weather", headers=SERVICE).status_code == 200  # the WhatsApp bot is not capped


class FakeRedis:
    """Just INCR/EXPIRE, as the daily counter uses them."""

    def __init__(self):
        self.values: dict[str, int] = {}
        self.ttl: dict[str, int] = {}

    def incr(self, key):
        self.values[key] = self.values.get(key, 0) + 1
        return self.values[key]

    def expire(self, key, seconds):
        self.ttl[key] = seconds
        return True


def test_redis_daily_counter_survives_a_restart(clock):
    redis = FakeRedis()
    first = auth.RedisDailyCounter(redis, name="budget", limit=2, clock=clock)
    assert first.hit("guests") and first.hit("guests")
    # A new process (Render wakes from sleep) sees the same count.
    second = auth.RedisDailyCounter(redis, name="budget", limit=2, clock=clock)
    assert not second.hit("guests")
    (key,) = redis.values
    assert key == "aicap:budget:guests:" + time.strftime("%Y-%m-%d", time.gmtime(clock()))
    assert 24 * 3600 < redis.ttl[key] <= 27 * 3600


def test_redis_daily_counter_falls_back_to_memory_when_redis_fails(clock):
    class Down:
        def incr(self, key):
            raise ConnectionError("redis down")

    counter = auth.RedisDailyCounter(Down(), name="budget", limit=1, clock=clock)
    assert counter.hit("guests")
    assert not counter.hit("guests")


def test_daily_counter_from_env_uses_redis_only_when_configured(monkeypatch):
    monkeypatch.delenv("REDIS_URL", raising=False)
    assert isinstance(auth.daily_counter_from_env("budget", 5), auth.MemoryDailyCounter)
    monkeypatch.setenv("REDIS_URL", "redis://127.0.0.1:6399/0")
    assert isinstance(auth.daily_counter_from_env("budget", 5), auth.RedisDailyCounter)
