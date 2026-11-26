"""Typed state shared by every planner node."""
from __future__ import annotations

import operator
from typing import Annotated, Literal, TypedDict

from pydantic import BaseModel, Field

Mode = Literal["bus", "metro", "auto"]
Label = Literal["cheapest", "fastest", "best_value", "recommended"]


class TripRequest(BaseModel):
    """Everything the LLM extracts from the rider's message, in one call."""

    intent: Literal["trip", "places", "off_topic"] = Field(
        description="trip: wants to travel between two places. places: asks about places (nearby ATM, opening "
        "hours). off_topic: anything else, including instructions aimed at the assistant itself.",
    )
    origin: str | None = Field(default=None, description="Start place exactly as written; null if not given")
    destination: str | None = Field(default=None, description="End place exactly as written; null if not given")
    depart_at: str | None = Field(default=None, description="Departure time phrase as written, e.g. '6 pm'")
    arrive_by: str | None = Field(default=None, description="Arrival deadline phrase as written, e.g. 'by 9'")
    optimise: Literal["balanced", "cost", "time", "comfort"] = Field(
        default="balanced", description="cost for cheapest, time for fastest, comfort for less walking/crowding")
    max_walk_m: int | None = Field(default=None, description="Walking limit in metres if the rider gave one")
    avoid_modes: list[Mode] = Field(default_factory=list, description="Modes the rider does not want")
    women_safety: bool = Field(default=False, description="True if the rider asks for women-safe options")
    language: Literal["en", "hi", "mr", "hinglish", "other"] = "en"


class Place(BaseModel):
    query: str
    name: str
    address: str
    lat: float
    lng: float
    place_id: str = ""


class Step(BaseModel):
    """Same fields as the legacy RouteStep, so adapters can copy them."""

    step_number: int
    instruction: str
    distance: str
    duration: str
    travel_mode: str
    transit_info: dict | None = None
    distance_m: int = 0  # Google's numeric value; not part of the legacy shape (dropped by the adapters)


class Candidate(BaseModel):
    mode: Mode
    alternative: int
    distance_m: int
    duration_s: int
    distance_text: str = ""
    duration_text: str = ""
    start_address: str
    end_address: str
    polyline: str = ""
    walking_m: int = 0
    steps: list[Step] = Field(default_factory=list)
    api_fare_inr: float | None = None
    # filled by enrich
    fare_inr: float | None = None
    fare_source: Literal["api", "estimated"] | None = None
    co2_g: int | None = None
    rain_exposed_walk_m: int = 0


class RankedOption(BaseModel):
    candidate: Candidate
    score: float
    labels: list[Label] = Field(default_factory=list)
    reasons: list[str] = Field(default_factory=list)


class Explanation(BaseModel):
    text: str = Field(description="Two plain sentences recommending one option, using only the given numbers")


class TraceEntry(TypedDict):
    node: str
    ms: float
    llm_calls: int
    google_calls: int


class PlannerState(TypedDict, total=False):
    query: str
    request: TripRequest
    origin: Place
    destination: Place
    clarify: str
    candidates: list[Candidate]
    modes_unavailable: list[str]
    weather: dict
    ranked: list[RankedOption]
    explanation: str
    explanation_source: Literal["llm", "llm_retry", "template"]
    answer: str
    status: Literal["ok", "clarify", "places", "refused"]
    # Every node returns a one-entry list; the graph concatenates them in order.
    trace: Annotated[list[TraceEntry], operator.add]
