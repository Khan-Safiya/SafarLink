import googlemaps.exceptions

from evals.locate import Locator


class FakeMaps:
    def __init__(self, geocode_enabled: bool):
        self.geocode_enabled = geocode_enabled
        self.geocode_calls = 0
        self.places_calls = []

    def geocode(self, text, **kwargs):
        self.geocode_calls += 1
        if not self.geocode_enabled:
            raise googlemaps.exceptions.ApiError("REQUEST_DENIED", "This API is not activated on your API project.")
        loc = {"lat": 18.5, "lng": 73.8}
        return [{"geometry": {"location": loc}, "formatted_address": "via geocode", "place_id": "g"}]

    def places(self, query, **kwargs):
        self.places_calls.append((query, kwargs))
        loc = {"lat": 18.6, "lng": 73.9}
        return {"results": [{"geometry": {"location": loc}, "formatted_address": "via places", "place_id": "p"}]}


def test_uses_geocoding_when_available():
    maps = FakeMaps(geocode_enabled=True)
    results = Locator(maps).find("Swargate, Pune")
    assert results[0]["formatted_address"] == "via geocode"
    assert maps.places_calls == []


def test_falls_back_to_places_when_geocoding_is_not_enabled_and_stops_trying_geocode():
    maps = FakeMaps(geocode_enabled=False)
    locator = Locator(maps, bias=((18.52, 73.86), 30_000))
    first = locator.find("Swargate, Pune")
    second = locator.find("Kothrud, Pune")
    assert first[0]["formatted_address"] == "via places"
    assert second[0]["geometry"]["location"] == {"lat": 18.6, "lng": 73.9}
    assert maps.geocode_calls == 1  # learned once, then went straight to Places
    assert maps.places_calls[0][1] == {"location": (18.52, 73.86), "radius": 30_000}
    assert locator.method == "places"


def test_other_geocoding_errors_still_raise():
    class Broken(FakeMaps):
        def geocode(self, text, **kwargs):
            raise googlemaps.exceptions.ApiError("OVER_QUERY_LIMIT", "quota")

    try:
        Locator(Broken(geocode_enabled=True)).find("x")
    except googlemaps.exceptions.ApiError as e:
        assert e.status == "OVER_QUERY_LIMIT"
    else:
        raise AssertionError("expected the quota error to propagate")
