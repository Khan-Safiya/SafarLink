"""The outside world, as small protocols. Real implementations live in planner/runtime.py; tests use fakes."""
from __future__ import annotations

from typing import Protocol

from pydantic import BaseModel

LatLng = tuple[float, float]

# Pune: Places text-search bias, and the box a resolved place must fall inside.
PUNE_CENTRE: LatLng = (18.5204, 73.8567)
PUNE_RADIUS_M = 30_000
PUNE_BOUNDS = {"south": 18.40, "west": 73.65, "north": 18.72, "east": 74.05}


def in_pune(lat: float, lng: float) -> bool:
    b = PUNE_BOUNDS
    return b["south"] <= lat <= b["north"] and b["west"] <= lng <= b["east"]


class MapsClient(Protocol):
    def places(self, query: str, location: LatLng, radius: int) -> dict: ...

    def directions(
        self, origin: LatLng, destination: LatLng, *, mode: str, transit_mode: str | None = None,
        alternatives: bool = True,
    ) -> list[dict]: ...


class LLM(Protocol):
    def structured(self, schema: type[BaseModel], prompt: str) -> BaseModel: ...


class WeatherSource(Protocol):
    def at(self, lat: float, lng: float) -> dict: ...


class DirectionsCache(Protocol):
    def get(self, key: str) -> list[dict] | None: ...

    def set(self, key: str, value: list[dict], ttl_s: int) -> None: ...
