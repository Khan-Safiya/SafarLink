"""Response models for /v2/plan and its stream, so the OpenAPI schema (and the generated client types) are exact."""
from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

from planner.state import Place, RankedOption, TripRequest


class TraceStep(BaseModel):
    node: str
    ms: float
    llm_calls: int
    google_calls: int


class PlanResponse(BaseModel):
    status: Literal["ok", "clarify", "places", "refused"]
    query: str
    request: TripRequest | None = None
    origin: Place | None = None
    destination: Place | None = None
    options: list[RankedOption] = Field(default_factory=list, description="Best first; labels mark cheapest etc.")
    explanation: str | None = None
    explanation_source: Literal["llm", "llm_retry", "template"] | None = None
    clarify: str | None = Field(default=None, description="The question to ask when status is clarify")
    answer: str | None = Field(default=None, description="The reply when status is places or refused")
    modes_unavailable: list[str] = Field(default_factory=list)
    weather: dict[str, Any] | None = None
    trace: list[TraceStep] = Field(default_factory=list)
    legacy: dict[str, Any] | None = Field(
        default=None, description="The /agent body for the same run (stream only), so existing views can render it")


class ProgressEvent(BaseModel):
    node: str
    label: str
    ms: float
