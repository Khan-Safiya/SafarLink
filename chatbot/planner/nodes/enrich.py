"""enrich: weather at the origin (one call), then fare, CO2 and rain exposure for every candidate."""
from __future__ import annotations

import re
import time

from planner.fares import estimate_fare
from planner.ports import WeatherSource
from planner.state import Candidate, PlannerState

# g CO2 per km, same factors as server/utils/routeCalculations.ts
CO2_G_PER_KM = {"metro": 14, "bus": 82, "auto": 110}

# Same text as the legacy route agent's _build_steps (evals/legacy_agents/route.py)
RAIN_TAG = "☔ Rain: exposed walk"
HEAVY_RAIN_TAG = "⛈️ Heavy rain: seek shelter"
EXPOSED_WALK_MIN_M = 100

_DISTANCE = re.compile(r"([\d.,]+)\s*(km|m)\b")


def _metres(distance_text: str) -> int:
    """Step keeps Google's distance text only; '250 m' → 250, '1.2 km' → 1200, unparseable → 0."""
    m = _DISTANCE.search(distance_text)
    if not m:
        return 0
    value = float(m.group(1).replace(",", ""))
    return round(value * 1000) if m.group(2) == "km" else round(value)


def _enrich(c: Candidate, raining: bool, heavy: bool) -> Candidate:
    inr, source = estimate_fare(c.mode, c.distance_m / 1000, c.api_fare_inr)
    steps = c.steps
    exposed = 0
    if raining:
        tag = HEAVY_RAIN_TAG if heavy else RAIN_TAG
        steps = []
        for s in c.steps:
            if s.travel_mode == "WALKING" and (m := s.distance_m or _metres(s.distance)) > EXPOSED_WALK_MIN_M:
                exposed += m
                s = s.model_copy(update={"instruction": f"{s.instruction} [{tag}]"})
            steps.append(s)
    return c.model_copy(update={
        "fare_inr": inr,
        "fare_source": source,
        "co2_g": round(c.distance_m / 1000 * CO2_G_PER_KM[c.mode]),
        "rain_exposed_walk_m": exposed,
        "steps": steps,
    })


def make_enrich(weather: WeatherSource):
    def enrich(state: PlannerState) -> dict:
        started = time.perf_counter()
        origin = state["origin"]
        w = weather.at(origin.lat, origin.lng)
        raining, heavy = bool(w.get("is_raining")), bool(w.get("is_heavy_rain"))
        return {
            "candidates": [_enrich(c, raining, heavy) for c in state.get("candidates", [])],
            "weather": w,
            "trace": [{"node": "enrich", "ms": round((time.perf_counter() - started) * 1000, 1),
                       "llm_calls": 0, "google_calls": 0}],
        }

    return enrich
