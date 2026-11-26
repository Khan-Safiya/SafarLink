import threading
from datetime import datetime, timezone

from planner.cache import MemoryDirectionsCache
from planner.nodes.fetch import make_fetch
from planner.state import Place, TripRequest
from tests.planner_tests.fakes import FakeMaps, directions_route, step, transit_details

T0 = datetime(2026, 11, 25, 3, 32, tzinfo=timezone.utc)
ORIGIN = Place(query="Shivajinagar", name="Shivajinagar", address="Shivajinagar, Pune", lat=18.53026, lng=73.84986)
DEST = Place(query="Swargate", name="Swargate", address="Swargate, Pune", lat=18.50183, lng=73.86359)


def _bus_route(fare=None, polyline="busline"):
    return directions_route(6200, 1800, fare_inr=fare, polyline=polyline, steps=[
        step("WALKING", 250, 180, "Walk to Shivajinagar bus stop"),
        step("TRANSIT", 5800, 1500, "Bus towards Swargate", transit=transit_details()),
        step("WALKING", 150, 120, "Walk to destination"),
    ])


def _metro_route():
    return directions_route(5100, 1200, polyline="metroline", steps=[
        step("WALKING", 80, 60, "Walk to metro"),
        step("TRANSIT", 5020, 1140, "Metro towards Swargate",
             transit=transit_details(vehicle="SUBWAY", line="Purple Line", stops=4)),
    ])


def _all_modes(**override):
    modes = {
        "transit:bus": [_bus_route(fare=15.0), _bus_route(polyline="busline2")],
        "transit:subway": [_metro_route()],
        "driving": [directions_route(5500, 900, polyline="road")],
    }
    modes.update(override)
    return modes


def _state(avoid=None):
    return {"origin": ORIGIN, "destination": DEST, "request": TripRequest(intent="trip", avoid_modes=avoid or [])}


def _run(maps, cache=None, state=None):
    return make_fetch(maps, cache or MemoryDirectionsCache(), now=lambda: T0)(state or _state())


def test_three_modes_are_fetched_in_parallel_with_coordinates():
    barrier = threading.Barrier(3, timeout=2)  # times out unless all three calls are in flight together
    maps = FakeMaps(directions_by_mode=_all_modes(), on_directions=barrier.wait)

    out = _run(maps)

    assert sorted((c[2], c[3]) for c in maps.directions_calls) == [
        ("driving", None), ("transit", "bus"), ("transit", "subway")]
    assert all(c[0] == (ORIGIN.lat, ORIGIN.lng) and c[1] == (DEST.lat, DEST.lng) for c in maps.directions_calls)
    assert [(c.mode, c.alternative) for c in out["candidates"]] == [("bus", 1), ("bus", 2), ("metro", 1), ("auto", 1)]
    assert out["modes_unavailable"] == []
    assert out["trace"][0]["node"] == "fetch_candidates"
    assert out["trace"][0]["google_calls"] == 3
    assert out["trace"][0]["llm_calls"] == 0


def test_second_identical_plan_hits_the_cache():
    maps = FakeMaps(directions_by_mode=_all_modes())
    cache = MemoryDirectionsCache()
    first = _run(maps, cache)
    maps.directions_calls.clear()

    second = _run(maps, cache)

    assert maps.directions_calls == []
    assert second["trace"][0]["google_calls"] == 0
    assert second["candidates"] == first["candidates"]


def test_cache_ttls_follow_the_mode():
    class SpyCache(MemoryDirectionsCache):
        def __init__(self):
            super().__init__()
            self.ttls = {}

        def set(self, key, value, ttl_s):
            self.ttls[key.split(":")[1]] = ttl_s
            super().set(key, value, ttl_s)

    cache = SpyCache()
    _run(FakeMaps(directions_by_mode=_all_modes()), cache)
    assert cache.ttls == {"bus": 900, "subway": 900, "-": 3600}


def test_mode_with_no_routes_is_unavailable_and_others_survive():
    out = _run(FakeMaps(directions_by_mode=_all_modes(**{"transit:subway": []})))
    assert out["modes_unavailable"] == ["metro"]
    assert {c.mode for c in out["candidates"]} == {"bus", "auto"}


def test_mode_that_raises_is_unavailable_and_others_survive():
    out = _run(FakeMaps(directions_by_mode=_all_modes(**{"transit:subway": RuntimeError("OVER_QUERY_LIMIT")})))
    assert out["modes_unavailable"] == ["metro"]
    assert {c.mode for c in out["candidates"]} == {"bus", "auto"}


def test_avoided_modes_are_not_fetched():
    maps = FakeMaps(directions_by_mode=_all_modes())
    out = _run(maps, state=_state(avoid=["auto"]))
    assert all(c[2] == "transit" for c in maps.directions_calls)
    assert {c.mode for c in out["candidates"]} == {"bus", "metro"}
    assert out["modes_unavailable"] == []


def test_leg_is_converted_to_a_candidate():
    out = _run(FakeMaps(directions_by_mode=_all_modes()))
    bus = out["candidates"][0]

    assert (bus.distance_m, bus.duration_s) == (6200, 1800)
    assert (bus.distance_text, bus.duration_text) == ("6.2 km", "30 mins")
    assert (bus.start_address, bus.end_address) == ("Shivajinagar, Pune", "Swargate, Pune")
    assert bus.polyline == "busline"
    assert bus.walking_m == 400
    assert bus.api_fare_inr == 15.0
    assert out["candidates"][1].api_fare_inr is None

    walk, ride, _ = bus.steps
    assert (walk.step_number, walk.instruction, walk.distance, walk.duration, walk.travel_mode) == (
        1, "Walk to Shivajinagar bus stop", "250 m", "3 mins", "WALKING")
    assert walk.transit_info is None
    assert ride.transit_info == {"vehicle_type": "BUS", "line_name": "PMPML 158", "departure_stop": "Shivajinagar",
                                 "arrival_stop": "Swargate", "num_stops": 8}


def test_steps_match_legacy_build_steps_without_rain():
    from evals.legacy_agents.route import _build_steps

    out = _run(FakeMaps(directions_by_mode=_all_modes()))
    legacy = _build_steps(_bus_route()["legs"][0], "transit")
    # distance_m is planner-only (dropped by the adapters); every legacy field must match.
    planner_steps = [s.model_dump(exclude={"distance_m"}) for s in out["candidates"][0].steps]
    assert planner_steps == [s.model_dump() for s in legacy]


# ── Final-review fixes ────────────────────────────────────────────────────────



def _katraj_state():
    return {"origin": Place(query="a", name="Katraj", address="Katraj", lat=18.4529, lng=73.8652),
            "destination": Place(query="b", name="Swargate", address="Swargate", lat=18.5018, lng=73.8636),
            "request": TripRequest(intent="trip", origin="Katraj", destination="Swargate")}


def _bus_only(polyline="bus_poly"):
    return directions_route(6000, 1500, polyline=polyline, steps=[
        step("WALKING", 200, 120),
        step("TRANSIT", 5600, 1300, "Bus", transit_details(vehicle="BUS")),
        step("WALKING", 200, 80)])


def _metro(polyline="metro_poly"):
    return directions_route(6000, 1200, polyline=polyline, steps=[
        step("WALKING", 300, 200),
        step("TRANSIT", 5500, 900, "Metro", transit_details(vehicle="SUBWAY", line="Purple Line")),
        step("WALKING", 200, 100)])


def test_a_bus_route_returned_for_the_metro_request_is_labelled_bus_and_metro_is_unavailable():
    maps = FakeMaps(directions_by_mode={"transit:bus": [_bus_only()], "transit:subway": [_bus_only()],
                                     "driving": [directions_route(6200, 900)]})
    out = make_fetch(maps, MemoryDirectionsCache())(_katraj_state())
    modes = [c.mode for c in out["candidates"]]
    assert "metro" not in modes
    assert modes.count("bus") == 1  # same itinerary from both requests appears once
    assert out["modes_unavailable"] == ["metro"]


def test_a_route_with_a_subway_step_is_metro():
    maps = FakeMaps(directions_by_mode={"transit:bus": [_bus_only()], "transit:subway": [_metro()], "driving": []})
    out = make_fetch(maps, MemoryDirectionsCache())(_katraj_state())
    assert sorted(c.mode for c in out["candidates"]) == ["bus", "metro"]


def test_walking_only_transit_results_are_dropped():
    walk = directions_route(900, 700, polyline="walk", steps=[step("WALKING", 900, 700)])
    maps = FakeMaps(directions_by_mode={"transit:bus": [walk], "transit:subway": [walk],
                                        "driving": [directions_route(900, 200)]})
    out = make_fetch(maps, MemoryDirectionsCache())(_katraj_state())
    assert [c.mode for c in out["candidates"]] == ["auto"]
    assert sorted(out["modes_unavailable"]) == ["bus", "metro"]


class _BrokenCache:
    def get(self, key):
        raise ConnectionError("redis down")

    def set(self, key, value, ttl_s):
        raise ConnectionError("redis down")


def test_a_cache_outage_is_a_cache_miss_not_a_failed_request():
    maps = FakeMaps(directions_by_mode={"transit:bus": [_bus_only()], "transit:subway": [_metro()],
                                     "driving": [directions_route(6200, 900)]})
    out = make_fetch(maps, _BrokenCache())(_katraj_state())
    assert len(out["candidates"]) == 3
    assert len(maps.directions_calls) == 3
