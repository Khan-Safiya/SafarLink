"""Adapters keep the legacy /agent, /route and /fare response shapes exactly."""
from planner import legacy_models
from planner.adapters import to_agent_root, to_fares, to_routes
from planner.cache import MemoryDirectionsCache
from planner.graph import plan
from planner.runtime import Ports
from planner.state import Explanation, TripRequest
from tests.planner_tests.fakes import (
    FakeLLM,
    FakeMaps,
    FakeWeather,
    directions_route,
    place_result,
    step,
    transit_details,
)

PLACES = {"Shivajinagar": [place_result("Shivajinagar", 18.5303, 73.8499)],
          "Swargate": [place_result("Swargate", 18.5018, 73.8636)]}


def run(directions, weather=None, explanation="Take the auto, it is the quickest."):
    maps = FakeMaps(PLACES, directions)
    llm = FakeLLM({"TripRequest": [TripRequest(intent="trip", origin="Shivajinagar", destination="Swargate")],
                   "Explanation": [Explanation(text=explanation)] * 2})
    return plan("Shivajinagar to Swargate", Ports(maps=maps, llm=llm, weather=weather or FakeWeather(),
                                                  cache=MemoryDirectionsCache(), places_agent=lambda q: ""))


def bus(polyline="bus1"):
    return directions_route(4200, 1500, fare_inr=20, polyline=polyline, steps=[
        step("WALKING", 300, 240), step("TRANSIT", 3700, 1200, "Bus", transit_details()), step("WALKING", 200, 60)])


def metro():
    return directions_route(5000, 1100, fare_inr=25, polyline="metro1", steps=[
        step("WALKING", 200, 120), step("TRANSIT", 4800, 980, "Metro", transit_details(vehicle="SUBWAY"))])


FULL = {"transit:bus": [bus(), bus("bus2")], "transit:subway": [metro()],
        "driving": [directions_route(3800, 900, polyline="road")]}


def test_legacy_models_are_identical_to_the_originals():
    from evals.legacy_agents.fare import FareComparisonOutput
    from evals.legacy_agents.route import RouteAgentOutput

    assert legacy_models.RouteAgentOutput.model_json_schema() == RouteAgentOutput.model_json_schema()
    assert legacy_models.FareComparisonOutput.model_json_schema() == FareComparisonOutput.model_json_schema()


def test_agent_root_validates_against_the_legacy_shapes():
    root = to_agent_root("Shivajinagar to Swargate", run(FULL))
    assert set(root) >= {"query", "routes", "fares", "buddy"}
    legacy_models.RouteAgentOutput.model_validate(root["routes"])
    legacy_models.FareComparisonOutput.model_validate(root["fares"])
    assert root["buddy"]["type"] == "route"
    assert root["planner"]["status"] == "ok" and root["planner"]["explanation"]


def test_routes_keep_the_legacy_mode_labels_and_order():
    routes = to_routes(run(FULL))
    assert [t["mode"] for t in routes["transit_options"]] == ["Bus", "Metro / Subway", "Auto / Cab"]
    bus_opt = routes["transit_options"][0]
    assert bus_opt["available"] and len(bus_opt["routes"]) == 2
    assert bus_opt["routes"][0]["route_number"] == 1 and bus_opt["routes"][1]["route_number"] == 2
    assert bus_opt["routes"][0]["steps"][1]["transit_info"]["line_name"] == "PMPML 158"
    assert routes["origin"] == "Shivajinagar" and routes["destination"] == "Swargate"


def test_heavy_rain_puts_metro_first_with_the_umbrella_label():
    routes = to_routes(run(FULL, weather=FakeWeather(raining=True, heavy=True)))
    assert routes["transit_options"][0]["mode"] == "Metro / Subway 🌂"
    assert routes["is_raining"] is True and routes["weather_advisory"]


def test_fares_are_ranked_and_labelled_like_the_legacy_fare_agent():
    fares = to_fares(run(FULL))
    costs = [f["estimated_fare_inr"] for f in fares["ranked_by_cost"]]
    times = [f["duration_minutes"] for f in fares["ranked_by_speed"]]
    assert costs == sorted(costs) and times == sorted(times)
    assert fares["cheapest"] == fares["ranked_by_cost"][0]
    assert fares["fastest"] == fares["ranked_by_speed"][0]
    assert fares["cheapest"]["actual_fare"] == "₹20" and fares["cheapest"]["fare_source"] == "api"
    assert fares["fastest"]["mode"] == "Auto / Cab"


def test_unavailable_modes_and_no_routes_still_produce_the_documented_shape():
    state = run({"transit:bus": RuntimeError("x"), "transit:subway": [], "driving": []})
    root = to_agent_root("q", state)
    assert all(not t["available"] for t in root["routes"]["transit_options"])
    legacy_models.FareComparisonOutput.model_validate(root["fares"])
    assert root["fares"]["cheapest"]["mode"] == "N/A"


def test_a_clarify_state_becomes_an_empty_route_with_the_question():
    from planner.adapters import to_agent_root as adapt

    state = {"status": "clarify", "clarify": "Which 'Station' do you mean: A or B?",
             "request": TripRequest(intent="trip", origin="Station", destination="Swargate"), "trace": []}
    root = adapt("Station to Swargate", state)
    assert root["routes"]["transit_options"] == []
    assert root["buddy"] == {"type": "clarify", "answer": "Which 'Station' do you mean: A or B?"}
    assert root["planner"]["clarify"].startswith("Which")
