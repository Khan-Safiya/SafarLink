"""resolve_places: turn the rider's origin and destination into Pune coordinates, or ask a clarifying question."""
from __future__ import annotations

import math
import time
from typing import Callable

from planner.ports import PUNE_CENTRE, PUNE_RADIUS_M, MapsClient, in_pune
from planner.state import Place, PlannerState, TraceEntry

AMBIGUOUS_KM = 3.0
MAX_OPTIONS = 3
MISSING = {"origin": "Where are you starting from?", "destination": "Where do you want to go?"}


def _km(a: tuple[float, float], b: tuple[float, float]) -> float:
    lat1, lng1, lat2, lng2 = map(math.radians, (*a, *b))
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lng2 - lng1) / 2) ** 2
    return 6371.0 * 2 * math.asin(math.sqrt(h))


def _latlng(result: dict) -> tuple[float, float]:
    loc = result["geometry"]["location"]
    return loc["lat"], loc["lng"]


def _options(name: str, results: list[dict]) -> list[str]:
    """Names to ask about: the first result plus far-away results, all named like the query. One name = no doubt."""
    needle = name.lower()
    first = results[0]
    if needle not in first["name"].lower():
        return []
    picked = [first]
    for r in results[1:]:
        if needle in r["name"].lower() and all(_km(_latlng(r), _latlng(p)) > AMBIGUOUS_KM for p in picked):
            picked.append(r)
    return [r["name"] for r in picked[:MAX_OPTIONS]] if len(picked) > 1 else []


def _ask_which(name: str, options: list[str]) -> str:
    listed = f"{', '.join(options[:-1])} or {options[-1]}"
    return f"Which '{name}' do you mean: {listed}?"


def _resolve_one(maps: MapsClient, name: str) -> Place | str:
    results = [r for r in maps.places(name, PUNE_CENTRE, PUNE_RADIUS_M).get("results", []) if in_pune(*_latlng(r))]
    if not results:
        return f"I couldn't find '{name}' in Pune. Can you give a landmark or area nearby?"
    # The rider named a place exactly (e.g. "Ruby Hall Clinic"): take it rather than asking about branches.
    exact = next((r for r in results if r["name"].strip().lower() == name.strip().lower()), None)
    if exact is not None:
        results = [exact]
    if options := _options(name, results):
        return _ask_which(name, options)
    best = results[0]
    lat, lng = _latlng(best)
    return Place(query=name, name=best["name"], address=best.get("formatted_address", ""), lat=lat, lng=lng,
                 place_id=best.get("place_id", ""))


def make_resolve(maps: MapsClient) -> Callable[[PlannerState], dict]:
    def resolve_places(state: PlannerState) -> dict:
        start = time.perf_counter()
        calls = 0
        out: dict = {}
        request = state.get("request")
        if request is not None and request.intent == "trip":
            for field in ("origin", "destination"):
                name = (getattr(request, field) or "").strip()
                if not name:
                    out["clarify"] = MISSING[field]
                    break
                calls += 1
                resolved = _resolve_one(maps, name)
                if isinstance(resolved, str):
                    out["clarify"] = resolved  # keep the end already resolved
                    break
                out[field] = resolved
        entry: TraceEntry = {"node": "resolve_places", "ms": round((time.perf_counter() - start) * 1000, 2),
                             "llm_calls": 0, "google_calls": calls}
        return {**out, "trace": [entry]}

    return resolve_places
