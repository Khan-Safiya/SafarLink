"""Turn a planner run into the legacy /agent, /route, /fare and /buddy response shapes.

The shapes are built from `planner.legacy_models`, so they validate by construction. New information
(explanation, clarify question, status) only appears under the new optional `planner` key.
"""
from __future__ import annotations

from typing import Any

from planner import legacy_models as lm
from planner.api_models import PlanResponse
from planner.nodes.rank import duration_min
from planner.state import Candidate, PlannerState

LABEL = {"bus": "Bus", "metro": "Metro / Subway", "auto": "Auto / Cab"}
ORDER = ["bus", "metro", "auto"]


def _labels(heavy_rain: bool) -> tuple[list[str], dict[str, str]]:
    """Legacy behaviour: in heavy rain Metro (sheltered) comes first and gets an umbrella."""
    if heavy_rain:
        return ["metro", "bus", "auto"], {**LABEL, "metro": "Metro / Subway 🌂"}
    return ORDER, LABEL


def _names(state: PlannerState) -> tuple[str, str]:
    req = state.get("request")
    origin = state.get("origin")
    destination = state.get("destination")
    o = origin.name if origin else ((req.origin if req else None) or "")
    d = destination.name if destination else ((req.destination if req else None) or "")
    return o, d


def _candidates(state: PlannerState) -> list[Candidate]:
    ranked = state.get("ranked")
    if ranked:
        return [r.candidate for r in ranked]
    return list(state.get("candidates") or [])


def to_routes(state: PlannerState) -> dict[str, Any]:
    weather = state.get("weather") or {}
    order, labels = _labels(bool(weather.get("is_heavy_rain")))
    origin, destination = _names(state)
    by_mode: dict[str, list[Candidate]] = {m: [] for m in ORDER}
    for c in _candidates(state):
        by_mode[c.mode].append(c)

    options = []
    if state.get("status") != "clarify":
        for mode in order:
            cands = sorted(by_mode[mode], key=lambda c: c.alternative)
            options.append(lm.TransitModeRoutes(
                mode=labels[mode],
                available=bool(cands),
                routes=[lm.DetailedRoute(
                    route_number=c.alternative,
                    total_distance=c.distance_text or f"{c.distance_m / 1000:.1f} km",
                    total_duration=c.duration_text or f"{duration_min(c)} mins",
                    origin=c.start_address,
                    destination=c.end_address,
                    steps=[lm.RouteStep.model_validate(s.model_dump()) for s in c.steps],
                ) for c in cands],
            ))

    return lm.RouteAgentOutput(
        origin=origin,
        destination=destination,
        transit_options=options,
        weather_advisory=weather.get("monsoon_advisory"),
        is_raining=bool(weather.get("is_raining", False)),
        rain_probability_pct=float(weather.get("rain_probability_pct", 0.0)),
        weather_description=weather.get("weather_description", "Clear"),
    ).model_dump()


def _fare_route(c: Candidate) -> lm.FareRoute:
    fare = c.fare_inr if c.fare_inr is not None else (c.api_fare_inr or 0.0)
    return lm.FareRoute(
        mode=LABEL[c.mode],
        route_number=c.alternative,
        distance_km=round(c.distance_m / 1000, 2),
        duration_minutes=c.duration_s // 60,
        estimated_fare_inr=fare,
        actual_fare=f"₹{c.api_fare_inr:g}" if c.api_fare_inr is not None else None,
        origin=c.start_address,
        destination=c.end_address,
        fare_source=c.fare_source or ("api" if c.api_fare_inr is not None else "estimated"),
    )


def to_fares(state: PlannerState) -> dict[str, Any]:
    origin, destination = _names(state)
    routes = [_fare_route(c) for c in _candidates(state)]
    if not routes:
        empty = lm.FareRoute(mode="N/A", route_number=0, distance_km=0, duration_minutes=0, estimated_fare_inr=0,
                             origin=origin, destination=destination, fare_source="none")
        return lm.FareComparisonOutput(origin=origin, destination=destination, ranked_by_cost=[empty],
                                       ranked_by_speed=[empty], cheapest=empty, fastest=empty,
                                       best_value=empty).model_dump()
    by_cost = sorted(routes, key=lambda r: r.estimated_fare_inr)
    by_speed = sorted(routes, key=lambda r: r.duration_minutes)
    by_value = sorted(routes, key=lambda r: r.estimated_fare_inr / max(r.duration_minutes, 1))
    return lm.FareComparisonOutput(origin=origin, destination=destination, ranked_by_cost=by_cost,
                                   ranked_by_speed=by_speed, cheapest=by_cost[0], fastest=by_speed[0],
                                   best_value=by_value[0]).model_dump()


def to_buddy(state: PlannerState, routes: dict[str, Any] | None = None) -> dict[str, Any]:
    status = state.get("status")
    if status == "clarify":
        return {"type": "clarify", "answer": state.get("clarify", "")}
    if status in ("places", "refused"):
        return {"type": "general", "answer": state.get("answer", "")}
    return {"type": "route", "data": routes if routes is not None else to_routes(state)}


def planner_summary(state: PlannerState) -> dict[str, Any]:
    ranked = state.get("ranked") or []
    recommended = next((r for r in ranked if "recommended" in r.labels), None)
    return {
        "status": state.get("status"),
        "explanation": state.get("explanation"),
        "explanation_source": state.get("explanation_source"),
        "recommended_mode": LABEL[recommended.candidate.mode] if recommended else None,
        "clarify": state.get("clarify"),
        "modes_unavailable": state.get("modes_unavailable", []),
    }


def to_agent_root(query: str, state: PlannerState) -> dict[str, Any]:
    routes = to_routes(state)
    return {
        "query": query,
        "routes": routes,
        "fares": to_fares(state),
        "buddy": to_buddy(state, routes),
        "planner": planner_summary(state),
    }


def to_plan_response(query: str, state: PlannerState, with_legacy: bool = False) -> PlanResponse:
    """The /v2/plan shape: the planner's own view. The stream also attaches the legacy /agent body."""
    return PlanResponse(
        status=state.get("status"),
        query=query,
        request=state.get("request"),
        origin=state.get("origin"),
        destination=state.get("destination"),
        options=list(state.get("ranked") or []),
        explanation=state.get("explanation"),
        explanation_source=state.get("explanation_source"),
        clarify=state.get("clarify"),
        answer=state.get("answer"),
        modes_unavailable=state.get("modes_unavailable", []),
        weather=state.get("weather"),
        trace=state.get("trace", []),
        legacy=to_agent_root(query, state) if with_legacy else None,
    )
