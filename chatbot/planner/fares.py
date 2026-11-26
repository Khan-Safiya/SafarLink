"""Fare model: the legacy agents/fare.py table and rounding, keyed by planner mode."""
from __future__ import annotations

from typing import Literal

from planner.state import Mode

# Same numbers as agents/fare.py TRANSIT_FARE_TABLE (bus = "bus", metro = "subway", auto = "driving").
FARE_TABLE: dict[str, dict[str, float]] = {
    "bus": {"base": 10, "per_km": 0.8},
    "metro": {"base": 10, "per_km": 1.5},
    "auto": {"base": 15, "per_km": 8.3},
}


FareSource = Literal["api", "estimated"]


def estimate_fare(mode: Mode, distance_km: float, api_fare_inr: float | None) -> tuple[float, FareSource]:
    """The API fare wins when Google returns one; otherwise base + per-km, rounded to 2 places."""
    if api_fare_inr is not None:
        return float(api_fare_inr), "api"
    table = FARE_TABLE[mode]
    return round(table["base"] + distance_km * table["per_km"], 2), "estimated"
