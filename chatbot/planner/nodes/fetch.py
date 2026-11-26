"""fetch_candidates: Directions for bus, metro and auto in parallel, through the cache, as Candidates."""
from __future__ import annotations

import re
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Callable

from planner.cache import DRIVING_BUCKET_S, TRANSIT_BUCKET_S, directions_key
from planner.ports import DirectionsCache, LatLng, MapsClient
from planner.state import Candidate, Mode, PlannerState, Step

# planner mode → (Google mode, Google transit_mode), in display order
MODES: dict[Mode, tuple[str, str | None]] = {
    "bus": ("transit", "bus"),
    "metro": ("transit", "subway"),
    "auto": ("driving", None),
}


RAIL_VEHICLES = {"SUBWAY", "METRO_RAIL", "HEAVY_RAIL", "RAIL", "COMMUTER_TRAIN", "MONORAIL", "TRAM", "LIGHT_RAIL"}


def actual_mode(requested: Mode, route: dict) -> Mode | None:
    """What the route really uses. Google treats transit_mode as a preference: a "subway" request can come back
    as a bus-only or walking-only itinerary. Any rail step → metro, else any transit step → bus, walking only → None."""
    if requested == "auto":
        return "auto"
    vehicles = {s.get("transit_details", {}).get("line", {}).get("vehicle", {}).get("type", "")
                for s in route["legs"][0]["steps"] if "transit_details" in s}
    if vehicles & RAIL_VEHICLES:
        return "metro"
    if vehicles:
        return "bus"
    return None


def _strip_html(text: str) -> str:
    return re.sub(r"<[^>]+>", " ", text).strip()


def build_steps(leg: dict, google_mode: str) -> list[Step]:
    """Like the legacy _build_steps (evals/legacy_agents/route.py), but without the rain tag:
    enrich adds that once the weather is known."""
    steps = []
    for j, s in enumerate(leg["steps"], 1):
        transit_info = None
        if "transit_details" in s:
            t = s["transit_details"]
            line = t.get("line", {})
            transit_info = {
                "vehicle_type": line.get("vehicle", {}).get("type", "transit"),
                "line_name": line.get("name", line.get("short_name", "")),
                "departure_stop": t["departure_stop"]["name"],
                "arrival_stop": t["arrival_stop"]["name"],
                "num_stops": t.get("num_stops", 0),
            }
        steps.append(Step(
            step_number=j,
            instruction=_strip_html(s.get("html_instructions", "")),
            distance=s["distance"]["text"],
            distance_m=int(s["distance"].get("value", 0)),
            duration=s["duration"]["text"],
            travel_mode=s.get("travel_mode", google_mode.upper()),
            transit_info=transit_info,
        ))
    return steps


def to_candidate(mode: Mode, alternative: int, route: dict) -> Candidate:
    leg = route["legs"][0]
    google_mode = MODES[mode][0]
    walking_m = sum(s.get("distance", {}).get("value", 0) for s in leg["steps"]
                    if s.get("travel_mode", google_mode.upper()) == "WALKING")
    fare = route.get("fare") or {}
    return Candidate(
        mode=mode,
        alternative=alternative,
        distance_m=leg["distance"]["value"],
        duration_s=leg["duration"]["value"],
        distance_text=leg["distance"].get("text", ""),
        duration_text=leg["duration"].get("text", ""),
        start_address=leg.get("start_address", ""),
        end_address=leg.get("end_address", ""),
        polyline=route.get("overview_polyline", {}).get("points", ""),
        walking_m=walking_m,
        steps=build_steps(leg, google_mode),
        api_fare_inr=float(fare["value"]) if "value" in fare else None,
    )


def make_fetch(maps: MapsClient, cache: DirectionsCache,
               now: Callable[[], datetime] = lambda: datetime.now(timezone.utc)):
    def fetch_mode(mode: Mode, o: LatLng, d: LatLng, at: datetime) -> tuple[list[dict] | None, int]:
        """(routes or None on error, number of Google calls made)."""
        google_mode, transit_mode = MODES[mode]
        key = directions_key(o, d, google_mode, transit_mode, at)
        try:
            cached = cache.get(key)
        except Exception:
            cached = None  # a cache outage is a cache miss, never a failed request
        if cached is not None:
            return cached, 0
        try:
            routes = maps.directions(o, d, mode=google_mode, transit_mode=transit_mode, alternatives=True)
        except Exception:
            return None, 1
        try:
            cache.set(key, routes, ttl_s=TRANSIT_BUCKET_S if google_mode == "transit" else DRIVING_BUCKET_S)
        except Exception:
            pass
        return routes, 1

    def fetch_candidates(state: PlannerState) -> dict:
        started = time.perf_counter()
        o = (state["origin"].lat, state["origin"].lng)
        d = (state["destination"].lat, state["destination"].lng)
        request = state.get("request")
        avoid = set(request.avoid_modes) if request else set()
        modes = [m for m in MODES if m not in avoid]
        at = now()

        with ThreadPoolExecutor(max_workers=3) as pool:
            results = list(pool.map(lambda m: fetch_mode(m, o, d, at), modes))

        # Label each route by what it really uses, drop walking-only and duplicate itineraries, then number
        # alternatives per real mode.
        by_mode: dict[Mode, list[dict]] = {m: [] for m in MODES}
        seen: set[str] = set()
        google_calls = 0
        for requested, (routes, calls) in zip(modes, results):
            google_calls += calls
            for route in routes or []:
                try:
                    real = actual_mode(requested, route)
                    polyline = route.get("overview_polyline", {}).get("points", "")
                except (KeyError, IndexError, TypeError, AttributeError):
                    continue  # a malformed Google payload is skipped, never fails the request
                if real is None or real in avoid:
                    continue
                if polyline and polyline in seen:
                    continue
                seen.add(polyline)
                by_mode[real].append(route)

        candidates: list[Candidate] = []
        unavailable: list[str] = []
        for mode in modes:
            converted: list[Candidate] = []
            for route in by_mode[mode]:
                try:
                    converted.append(to_candidate(mode, len(converted) + 1, route))
                except (KeyError, IndexError, TypeError, ValueError):
                    continue
            if converted:
                candidates.extend(converted)
            else:
                unavailable.append(mode)

        return {
            "candidates": candidates,
            "modes_unavailable": unavailable,
            "trace": [{"node": "fetch_candidates", "ms": round((time.perf_counter() - started) * 1000, 1),
                       "llm_calls": 0, "google_calls": google_calls}],
        }

    return fetch_candidates
