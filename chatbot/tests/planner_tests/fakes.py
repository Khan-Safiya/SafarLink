"""Fakes for planner tests: no network, deterministic, and they record every call."""
from __future__ import annotations

import threading
from collections import defaultdict, deque
from typing import Any, Callable

from pydantic import BaseModel

# ── Google-shaped builders ────────────────────────────────────────────────────


def place_result(name: str, lat: float, lng: float, address: str | None = None, place_id: str = "") -> dict:
    return {
        "name": name,
        "formatted_address": address or f"{name}, Pune, Maharashtra, India",
        "geometry": {"location": {"lat": lat, "lng": lng}},
        "place_id": place_id or f"pid_{name.lower().replace(' ', '_')}",
    }


def step(mode: str, metres: int, seconds: int, text: str = "Head north", transit: dict | None = None) -> dict:
    s = {
        "travel_mode": mode,
        "html_instructions": f"<b>{text}</b>",
        "distance": {"value": metres, "text": f"{metres / 1000:.1f} km" if metres >= 1000 else f"{metres} m"},
        "duration": {"value": seconds, "text": f"{max(1, round(seconds / 60))} mins"},
    }
    if transit:
        s["transit_details"] = transit
    return s


def transit_details(vehicle: str = "BUS", line: str = "PMPML 158", dep: str = "Shivajinagar", arr: str = "Swargate",
                    stops: int = 8) -> dict:
    return {
        "line": {"name": line, "short_name": line, "vehicle": {"type": vehicle}},
        "departure_stop": {"name": dep},
        "arrival_stop": {"name": arr},
        "num_stops": stops,
    }


def directions_route(distance_m: int, duration_s: int, steps: list[dict] | None = None, fare_inr: float | None = None,
                     start: str = "Shivajinagar, Pune", end: str = "Swargate, Pune", polyline: str = "abc") -> dict:
    route: dict[str, Any] = {
        "legs": [{
            "distance": {"value": distance_m, "text": f"{distance_m / 1000:.1f} km"},
            "duration": {"value": duration_s, "text": f"{round(duration_s / 60)} mins"},
            "start_address": start,
            "end_address": end,
            "steps": steps if steps is not None else [step("DRIVING", distance_m, duration_s)],
        }],
        "overview_polyline": {"points": polyline},
    }
    if fare_inr is not None:
        route["fare"] = {"value": fare_inr, "text": f"₹{fare_inr:.0f}", "currency": "INR"}
    return route


# ── Fakes for the ports ───────────────────────────────────────────────────────


class FakeMaps:
    """`places_by_query`: query → list of place_result dicts. `directions_by_mode`: "transit:bus" /
    "transit:subway" / "driving" → list of routes, or an Exception to raise."""

    def __init__(self, places_by_query: dict[str, list[dict]] | None = None,
                 directions_by_mode: dict[str, Any] | None = None,
                 on_directions: Callable[[], None] | None = None):
        self.places_by_query = places_by_query or {}
        self.directions_by_mode = directions_by_mode or {}
        self.on_directions = on_directions
        self.places_calls: list[tuple] = []
        self.directions_calls: list[tuple] = []
        self._lock = threading.Lock()

    def places(self, query: str, location, radius: int) -> dict:
        with self._lock:
            self.places_calls.append((query, location, radius))
        return {"results": self.places_by_query.get(query, [])}

    def directions(self, origin, destination, *, mode, transit_mode=None, alternatives=True) -> list[dict]:
        with self._lock:
            self.directions_calls.append((origin, destination, mode, transit_mode))
        if self.on_directions:
            self.on_directions()
        result = self.directions_by_mode.get(f"{mode}:{transit_mode}" if transit_mode else mode, [])
        if isinstance(result, Exception):
            raise result
        return result


class FakeLLM:
    """Returns queued objects per schema name; records prompts. A queued Exception is raised."""

    def __init__(self, responses: dict[str, list[Any]] | None = None):
        self.queues: dict[str, deque] = defaultdict(deque)
        for name, items in (responses or {}).items():
            self.queues[name].extend(items)
        self.calls: list[tuple[str, str]] = []

    def structured(self, schema: type[BaseModel], prompt: str) -> BaseModel:
        self.calls.append((schema.__name__, prompt))
        if not self.queues[schema.__name__]:
            raise AssertionError(f"FakeLLM has no queued response for {schema.__name__}")
        item = self.queues[schema.__name__].popleft()
        if isinstance(item, Exception):
            raise item
        return item if isinstance(item, BaseModel) else schema.model_validate(item)


class FakeWeather:
    def __init__(self, raining: bool = False, heavy: bool = False):
        self.raining, self.heavy = raining, heavy
        self.calls: list[tuple[float, float]] = []

    def at(self, lat: float, lng: float) -> dict:
        self.calls.append((lat, lng))
        return {
            "temperature_c": 27.0, "rain_probability_pct": 90.0 if self.raining else 5.0,
            "precipitation_mm": 8.0 if self.heavy else (1.0 if self.raining else 0.0),
            "weather_code": 65 if self.heavy else (61 if self.raining else 1),
            "weather_description": "Heavy rain" if self.heavy else ("Slight rain" if self.raining else "Mainly clear"),
            "is_raining": self.raining or self.heavy, "is_heavy_rain": self.heavy,
            "monsoon_advisory": "Heavy rain: prefer metro" if self.heavy else None,
        }
