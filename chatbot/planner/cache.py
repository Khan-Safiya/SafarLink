"""Directions cache: the same trip asked twice within a few minutes costs zero Google calls."""
from __future__ import annotations

import copy
import json
import time
from datetime import datetime
from typing import Any, Callable

from planner.ports import LatLng

TRANSIT_BUCKET_S = 15 * 60  # timetables matter: reuse transit answers for 15 minutes
DRIVING_BUCKET_S = 60 * 60  # road routes change slowly: an hour


def directions_key(origin: LatLng, destination: LatLng, mode: str, transit_mode: str | None, now: datetime) -> str:
    """Coordinates rounded to 4 decimals (~11 m) plus a time bucket, so nearby repeat queries share an entry."""
    bucket_s = TRANSIT_BUCKET_S if mode == "transit" else DRIVING_BUCKET_S
    bucket = int(now.timestamp() // bucket_s)
    o = f"{origin[0]:.4f},{origin[1]:.4f}"
    d = f"{destination[0]:.4f},{destination[1]:.4f}"
    return f"{mode}:{transit_mode or '-'}:{o}:{d}:{bucket}"


class MemoryDirectionsCache:
    def __init__(self, clock: Callable[[], float] = time.monotonic):
        self._clock = clock
        self._entries: dict[str, tuple[float, list[dict]]] = {}

    def get(self, key: str) -> list[dict] | None:
        hit = self._entries.get(key)
        if hit is None:
            return None
        expires, value = hit
        if expires <= self._clock():
            self._entries.pop(key, None)
            return None
        return copy.deepcopy(value)

    def set(self, key: str, value: list[dict], ttl_s: int) -> None:
        now = self._clock()
        # Keys include a time bucket, so an expired key is never read again: sweep on write to bound memory.
        for k in [k for k, (expires, _) in list(self._entries.items()) if expires <= now]:
            self._entries.pop(k, None)
        self._entries[key] = (now + ttl_s, copy.deepcopy(value))


class RedisDirectionsCache:
    def __init__(self, client: Any, prefix: str = "dir:"):
        self._r = client
        self._prefix = prefix

    def get(self, key: str) -> list[dict] | None:
        raw = self._r.get(self._prefix + key)
        return json.loads(raw) if raw else None

    def set(self, key: str, value: list[dict], ttl_s: int) -> None:
        self._r.set(self._prefix + key, json.dumps(value), ex=ttl_s)
