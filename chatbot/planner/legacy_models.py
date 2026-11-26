"""The response shapes of the original /route, /fare and /agent endpoints, kept byte-for-byte compatible.

The client (`client/src/types/chatbotRoute.ts`), the WhatsApp bot and the PDF export depend on these.
They were defined in agents/route.py and agents/fare.py; a test checks the schemas are identical.
"""
from typing import Optional

from pydantic import BaseModel, Field


class TransitInfo(BaseModel):
    vehicle_type: str = Field(description="Type of vehicle: bus, subway, train, tram, etc.")
    line_name: str = Field(description="Name or number of the transit line/service")
    departure_stop: str = Field(description="Boarding stop name")
    arrival_stop: str = Field(description="Alighting stop name")
    num_stops: int = Field(description="Number of stops on this leg")


class RouteStep(BaseModel):
    step_number: int = Field(description="Step index starting from 1")
    instruction: str = Field(description="Plain-text navigation instruction for this step")
    distance: str = Field(description="Distance covered in this step e.g. '1.2 km'")
    duration: str = Field(description="Time for this step e.g. '5 mins'")
    travel_mode: str = Field(description="Mode for this step: WALKING, TRANSIT, DRIVING")
    transit_info: Optional[TransitInfo] = Field(default=None, description="Transit details if this step uses transit")


class DetailedRoute(BaseModel):
    route_number: int = Field(description="Route index starting from 1")
    total_distance: str = Field(description="Total distance for the entire route")
    total_duration: str = Field(description="Total travel time for the entire route")
    origin: str = Field(description="Full origin address from the API")
    destination: str = Field(description="Full destination address from the API")
    steps: list[RouteStep] = Field(description="All steps from start to end in order")


class TransitModeRoutes(BaseModel):
    mode: str = Field(description="Transit mode label e.g. Bus, Train, Metro/Subway, Tram, Driving")
    available: bool = Field(description="True if at least one route exists for this mode")
    routes: list[DetailedRoute] = Field(description="All route options for this mode")


class RouteAgentOutput(BaseModel):
    origin: str = Field(description="Origin location from the query")
    destination: str = Field(description="Destination location from the query")
    transit_options: list[TransitModeRoutes] = Field(description="Routes grouped by transit mode")
    weather_advisory: Optional[str] = Field(default=None, description="Monsoon/rain advisory for routing, if applicable")  # noqa: E501 (copied verbatim: the schema must match)
    is_raining: bool = Field(default=False, description="True if it is currently raining in Pune")
    rain_probability_pct: float = Field(default=0.0, description="Current rain probability percentage")
    weather_description: str = Field(default="Clear", description="Human-readable weather description")


class FareRoute(BaseModel):
    mode: str = Field(description="Transit mode e.g. Bus, Metro / Subway, Auto / Cab")
    route_number: int = Field(description="Route alternative index")
    distance_km: float = Field(description="Total distance in kilometres")
    duration_minutes: int = Field(description="Total duration in minutes")
    estimated_fare_inr: float = Field(description="Estimated fare in INR")
    actual_fare: Optional[str] = Field(default=None, description="Actual fare string from API if available")
    origin: str
    destination: str
    fare_source: str = Field(description="'api' if real fare returned, 'estimated' if calculated")


class FareComparisonOutput(BaseModel):
    origin: str
    destination: str
    ranked_by_cost: list[FareRoute] = Field(description="All routes sorted cheapest first")
    ranked_by_speed: list[FareRoute] = Field(description="All routes sorted fastest first")
    cheapest: FareRoute = Field(description="Single cheapest option")
    fastest: FareRoute = Field(description="Single fastest option")
    best_value: FareRoute = Field(description="Best balance of cost and speed (lowest cost-per-minute)")
