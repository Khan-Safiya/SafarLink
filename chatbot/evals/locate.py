"""Turn a place name into coordinates for scoring.

Prefers the Geocoding API. Some keys only have Directions and Places enabled; when Geocoding answers
REQUEST_DENIED the locator switches to Places text search for the rest of the run (once, not per call).
Results are returned in Geocoding's shape: a list of {geometry: {location: {lat, lng}}, formatted_address, place_id}.
"""
from __future__ import annotations

from typing import Any

import googlemaps.exceptions


class Locator:
    def __init__(
        self,
        maps: Any,
        bias: tuple[tuple[float, float], int] | None = None,
        geocode_kwargs: dict | None = None,
    ):
        self.maps = maps
        self.bias = bias  # ((lat, lng), radius_m) for Places text search
        self.geocode_kwargs = geocode_kwargs or {}
        self.method = "geocode"

    def find(self, text: str) -> list[dict[str, Any]]:
        if self.method == "geocode":
            try:
                return self.maps.geocode(text, **self.geocode_kwargs)
            except googlemaps.exceptions.ApiError as e:
                if e.status != "REQUEST_DENIED":
                    raise
                self.method = "places"
        kwargs = {"location": self.bias[0], "radius": self.bias[1]} if self.bias else {}
        return self.maps.places(text, **kwargs).get("results", [])
