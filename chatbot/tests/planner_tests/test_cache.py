import os
from datetime import datetime, timedelta, timezone

import pytest

from planner.cache import MemoryDirectionsCache, RedisDirectionsCache, directions_key

T0 = datetime(2026, 11, 25, 3, 32, tzinfo=timezone.utc)
SHIVAJINAGAR = (18.53026, 73.84986)
NEARBY = (18.53030, 73.84990)        # ~5 m away
FURTHER = (18.53206, 73.84986)       # ~200 m north
SWARGATE = (18.50183, 73.86359)


def test_points_a_few_metres_apart_share_a_key():
    assert directions_key(SHIVAJINAGAR, SWARGATE, "transit", "bus", T0) == \
        directions_key(NEARBY, SWARGATE, "transit", "bus", T0)


def test_key_changes_with_distance_mode_and_time_bucket():
    base = directions_key(SHIVAJINAGAR, SWARGATE, "transit", "bus", T0)
    assert base != directions_key(FURTHER, SWARGATE, "transit", "bus", T0)
    assert base != directions_key(SHIVAJINAGAR, SWARGATE, "transit", "subway", T0)
    assert base != directions_key(SHIVAJINAGAR, SWARGATE, "driving", None, T0)
    assert base == directions_key(SHIVAJINAGAR, SWARGATE, "transit", "bus", T0 + timedelta(minutes=5))
    assert base != directions_key(SHIVAJINAGAR, SWARGATE, "transit", "bus", T0 + timedelta(minutes=20))


def test_driving_uses_an_hour_bucket():
    # T0 is 03:32 UTC: +20 min stays in the same UTC hour (beyond a 15-min transit bucket), +2 h does not.
    a = directions_key(SHIVAJINAGAR, SWARGATE, "driving", None, T0)
    assert a == directions_key(SHIVAJINAGAR, SWARGATE, "driving", None, T0 + timedelta(minutes=20))
    assert a != directions_key(SHIVAJINAGAR, SWARGATE, "driving", None, T0 + timedelta(hours=2))


def test_memory_cache_round_trips_and_expires():
    now = [1000.0]
    cache = MemoryDirectionsCache(clock=lambda: now[0])
    cache.set("k", [{"legs": []}], ttl_s=60)
    assert cache.get("k") == [{"legs": []}]
    now[0] += 61
    assert cache.get("k") is None
    assert cache.get("missing") is None


def test_memory_cache_returns_copies():
    cache = MemoryDirectionsCache()
    cache.set("k", [{"a": 1}], ttl_s=60)
    cache.get("k")[0]["a"] = 2
    assert cache.get("k") == [{"a": 1}]


@pytest.mark.skipif(not os.getenv("REDIS_TEST_URL"), reason="set REDIS_TEST_URL to run against a real Redis")
def test_redis_cache_round_trips():
    import redis

    client = redis.Redis.from_url(os.environ["REDIS_TEST_URL"])
    cache = RedisDirectionsCache(client)
    key = f"test:{datetime.now().timestamp()}"
    cache.set(key, [{"legs": [1]}], ttl_s=30)
    assert cache.get(key) == [{"legs": [1]}]
    assert 0 < client.ttl(f"dir:{key}") <= 30
    client.delete(f"dir:{key}")


def test_memory_cache_drops_expired_entries_when_writing():
    now = [0.0]
    cache = MemoryDirectionsCache(clock=lambda: now[0])
    for i in range(5):
        cache.set(f"old{i}", [], ttl_s=10)
    now[0] = 11
    cache.set("new", [], ttl_s=10)
    assert len(cache._entries) == 1
