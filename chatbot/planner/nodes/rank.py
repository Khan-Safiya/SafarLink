"""Deterministic ranking of candidates. No LLM: scores, labels and reasons are plain code."""
from __future__ import annotations

import time

from planner.state import Candidate, Label, PlannerState, RankedOption, TripRequest

# (fare weight, duration weight, walking weight)
WEIGHTS: dict[str, tuple[float, float, float]] = {
    "balanced": (0.5, 0.5, 0.0),
    "cost": (0.8, 0.2, 0.0),
    "time": (0.2, 0.8, 0.0),
    "comfort": (0.3, 0.4, 0.3),
}
MAX_WALK_PENALTY = 1.0
WOMEN_SAFETY_PENALTY = 0.3
WOMEN_SAFETY_WALK_M = 800
RAIN_PENALTY = 0.3
RAIN_EXPOSED_WALK_M = 300


def _fare(c: Candidate) -> float:
    return float(c.fare_inr if c.fare_inr is not None else (c.api_fare_inr or 0.0))


def _normalise(values: list[float]) -> list[float]:
    lo, hi = min(values), max(values)
    if hi == lo:
        return [0.0] * len(values)
    return [(v - lo) / (hi - lo) for v in values]


def format_fare(fare: float) -> str:
    """28.0 → "28", 56.25 → "56.2". Shared with explain so the template matches the reasons."""
    r = round(fare, 1)
    return str(int(r)) if r.is_integer() else f"{r:.1f}"


def duration_min(c: Candidate) -> int:
    return round(c.duration_s / 60)


def _penalty(c: Candidate, req: TripRequest, heavy_rain: bool) -> float:
    p = 0.0
    if req.max_walk_m is not None and c.walking_m > req.max_walk_m:
        p += MAX_WALK_PENALTY
    if req.women_safety:
        if c.mode == "bus":
            p += WOMEN_SAFETY_PENALTY
        if c.walking_m > WOMEN_SAFETY_WALK_M:
            p += WOMEN_SAFETY_PENALTY
    if heavy_rain and c.rain_exposed_walk_m > RAIN_EXPOSED_WALK_M:
        p += RAIN_PENALTY
    return p


def _argmin(values: list[float]) -> int:
    return min(range(len(values)), key=values.__getitem__)


def rank(state: PlannerState) -> dict:
    start = time.perf_counter()
    candidates: list[Candidate] = state.get("candidates") or []
    req = state.get("request") or TripRequest(intent="trip")
    heavy_rain = bool((state.get("weather") or {}).get("is_heavy_rain"))

    ranked: list[RankedOption] = []
    if candidates:
        fares = [_fare(c) for c in candidates]
        durations = [float(c.duration_s) for c in candidates]
        nf, nd, nw = _normalise(fares), _normalise(durations), _normalise([float(c.walking_m) for c in candidates])
        wf, wd, ww = WEIGHTS.get(req.optimise, WEIGHTS["balanced"])
        scores = [
            round(wf * nf[i] + wd * nd[i] + ww * nw[i] + _penalty(c, req, heavy_rain), 6)
            for i, c in enumerate(candidates)
        ]
        # best value = lowest fare per minute, as legacy agents/fare.py does (integer minutes, at least 1)
        per_minute = [fares[i] / max(c.duration_s // 60, 1) for i, c in enumerate(candidates)]

        labels: list[list[Label]] = [[] for _ in candidates]
        labels[_argmin(fares)].append("cheapest")
        labels[_argmin(durations)].append("fastest")
        labels[_argmin(per_minute)].append("best_value")
        labels[_argmin(scores)].append("recommended")

        for i, c in enumerate(candidates):
            reasons = [
                f"mode={c.mode}",
                f"fare_inr={format_fare(fares[i])}",
                f"duration_min={duration_min(c)}",
                f"distance_km={c.distance_m / 1000:.1f}",
                f"walk_m={int(c.walking_m)}",
            ]
            if heavy_rain:
                reasons.append("rain=heavy")
            reasons += [f"label={label}" for label in labels[i]]
            ranked.append(RankedOption(candidate=c, score=scores[i], labels=labels[i], reasons=reasons))
        # stable sort: ties keep candidate order, so the "recommended" (first argmin) stays first
        ranked.sort(key=lambda r: r.score)

    ms = round((time.perf_counter() - start) * 1000, 3)
    return {"ranked": ranked, "trace": [{"node": "rank", "ms": ms, "llm_calls": 0, "google_calls": 0}]}
