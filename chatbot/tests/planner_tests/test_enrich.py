import pytest

from evals.legacy_agents.fare import _estimate_fare
from planner.fares import estimate_fare
from planner.nodes.enrich import make_enrich
from planner.state import Candidate, Place, Step
from tests.planner_tests.fakes import FakeWeather

ORIGIN = Place(query="Shivajinagar", name="Shivajinagar", address="Shivajinagar, Pune", lat=18.53026, lng=73.84986)
DEST = Place(query="Swargate", name="Swargate", address="Swargate, Pune", lat=18.50183, lng=73.86359)
LEGACY_KEY = {"bus": "bus", "metro": "subway", "auto": "driving"}


@pytest.mark.parametrize("mode", ["bus", "metro", "auto"])
@pytest.mark.parametrize("km", [0.35, 1.0, 4.27, 12.5, 23.789])
def test_estimated_fare_matches_legacy(mode, km):
    assert estimate_fare(mode, km, None) == _estimate_fare(LEGACY_KEY[mode], km, None)


@pytest.mark.parametrize("mode", ["bus", "metro", "auto"])
def test_api_fare_wins(mode):
    assert estimate_fare(mode, 7.0, 22.0) == (22.0, "api")
    assert estimate_fare(mode, 7.0, 22.0) == _estimate_fare(LEGACY_KEY[mode], 7.0, {"value": 22.0})


def _step(n, mode, metres, text="Walk"):
    dist = f"{metres / 1000:.1f} km" if metres >= 1000 else f"{metres} m"
    return Step(step_number=n, instruction=text, distance=dist, duration="2 mins", travel_mode=mode)


def _candidate(mode="bus", distance_m=6200, api_fare=None):
    return Candidate(
        mode=mode, alternative=1, distance_m=distance_m, duration_s=1800, start_address="a", end_address="b",
        walking_m=1530, api_fare_inr=api_fare,
        steps=[_step(1, "WALKING", 250, "Walk to stop"), _step(2, "TRANSIT", 5800, "Bus"),
               _step(3, "WALKING", 80, "Cross road"), _step(4, "WALKING", 1200, "Walk home")],
    )


def _state(*candidates):
    return {"origin": ORIGIN, "destination": DEST, "candidates": list(candidates)}


def test_weather_is_fetched_once_at_the_origin():
    weather = FakeWeather()
    out = make_enrich(weather)(_state(_candidate(), _candidate("metro")))
    assert weather.calls == [(ORIGIN.lat, ORIGIN.lng)]
    assert out["weather"]["is_raining"] is False
    assert out["trace"][0]["node"] == "enrich"


def test_fares_and_co2_are_set():
    out = make_enrich(FakeWeather())(_state(
        _candidate("bus", 6200, api_fare=15.0), _candidate("metro", 5100), _candidate("auto", 5500)))
    bus, metro, auto = out["candidates"]
    assert (bus.fare_inr, bus.fare_source) == (15.0, "api")
    assert (metro.fare_inr, metro.fare_source) == _estimate_fare("subway", 5.1, None)
    assert (auto.fare_inr, auto.fare_source) == _estimate_fare("driving", 5.5, None)
    assert (bus.co2_g, metro.co2_g, auto.co2_g) == (round(6.2 * 82), round(5.1 * 14), round(5.5 * 110))


def test_dry_weather_leaves_walks_untagged():
    original = _candidate()
    out = make_enrich(FakeWeather())(_state(original))
    c = out["candidates"][0]
    assert c.rain_exposed_walk_m == 0
    assert [s.instruction for s in c.steps] == ["Walk to stop", "Bus", "Cross road", "Walk home"]


def test_rain_tags_only_walks_over_100m():
    original = _candidate()
    out = make_enrich(FakeWeather(raining=True))(_state(original))
    c = out["candidates"][0]
    assert c.rain_exposed_walk_m == 1450
    assert [s.instruction for s in c.steps] == [
        "Walk to stop [☔ Rain: exposed walk]", "Bus", "Cross road", "Walk home [☔ Rain: exposed walk]"]
    assert original.steps[0].instruction == "Walk to stop"  # input not mutated


def test_heavy_rain_uses_the_legacy_heavy_tag():
    out = make_enrich(FakeWeather(heavy=True))(_state(_candidate()))
    assert out["candidates"][0].steps[0].instruction == "Walk to stop [⛈️ Heavy rain: seek shelter]"


def test_rain_exposure_uses_the_metres_not_the_rounded_text():
    # Google shows 120 m as "0.1 km"; the text alone would read 100 m and miss the > 100 m rule.
    walk = Step(step_number=1, instruction="Walk", distance="0.1 km", duration="2 mins", travel_mode="WALKING",
                distance_m=120)
    c = Candidate(mode="bus", alternative=1, distance_m=3000, duration_s=900, start_address="a", end_address="b",
                  walking_m=120, steps=[walk])
    out = make_enrich(FakeWeather(raining=True))(_state(c))
    assert out["candidates"][0].rain_exposed_walk_m == 120
