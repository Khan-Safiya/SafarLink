from planner.nodes.resolve import make_resolve
from planner.ports import PUNE_CENTRE, PUNE_RADIUS_M
from planner.state import Place, TripRequest
from tests.planner_tests.fakes import FakeMaps, place_result

SHIVAJINAGAR_PUNE = place_result("Shivajinagar", 18.5308, 73.8475, place_id="pune_sj")
SHIVAJI_NAGAR_BLR = place_result("Shivaji Nagar", 12.9857, 77.6057, "Shivaji Nagar, Bengaluru, Karnataka, India",
                                 place_id="blr_sj")
HINJEWADI = place_result("Hinjewadi", 18.5913, 73.7389, place_id="hinj")
SWARGATE = place_result("Swargate", 18.5018, 73.8636, place_id="swg")


def _trip(origin: str | None, destination: str | None) -> dict:
    return {"query": "q", "request": TripRequest(intent="trip", origin=origin, destination=destination)}


def test_resolves_both_places_with_one_pune_biased_call_each():
    maps = FakeMaps({"Shivajinagar": [SHIVAJINAGAR_PUNE], "Hinjewadi": [HINJEWADI]})

    out = make_resolve(maps)(_trip("Shivajinagar", "Hinjewadi"))

    assert maps.places_calls == [("Shivajinagar", PUNE_CENTRE, PUNE_RADIUS_M),
                                 ("Hinjewadi", PUNE_CENTRE, PUNE_RADIUS_M)]
    assert out["origin"] == Place(query="Shivajinagar", name="Shivajinagar",
                                  address="Shivajinagar, Pune, Maharashtra, India", lat=18.5308, lng=73.8475,
                                  place_id="pune_sj")
    assert out["destination"].name == "Hinjewadi"
    assert "clarify" not in out
    assert out["trace"] == [{"node": "resolve_places", "ms": out["trace"][0]["ms"], "llm_calls": 0,
                             "google_calls": 2}]


def test_picks_the_pune_result_over_a_bengaluru_one():
    maps = FakeMaps({"Shivajinagar": [SHIVAJINAGAR_PUNE, SHIVAJI_NAGAR_BLR], "Hinjewadi": [HINJEWADI]})

    out = make_resolve(maps)(_trip("Shivajinagar", "Hinjewadi"))

    assert out["origin"].place_id == "pune_sj"


def test_skips_an_out_of_bounds_result_even_when_places_lists_it_first():
    maps = FakeMaps({"Shivaji Nagar": [SHIVAJI_NAGAR_BLR, SHIVAJINAGAR_PUNE], "Hinjewadi": [HINJEWADI]})

    out = make_resolve(maps)(_trip("Shivaji Nagar", "Hinjewadi"))

    assert out["origin"].place_id == "pune_sj"
    assert 18.40 <= out["origin"].lat <= 18.72


def test_only_out_of_bounds_results_ask_for_a_landmark_and_stop():
    maps = FakeMaps({"Shivaji Nagar": [SHIVAJI_NAGAR_BLR], "Hinjewadi": [HINJEWADI]})

    out = make_resolve(maps)(_trip("Shivaji Nagar", "Hinjewadi"))

    assert out["clarify"] == "I couldn't find 'Shivaji Nagar' in Pune. Can you give a landmark or area nearby?"
    assert "origin" not in out and "destination" not in out
    assert len(maps.places_calls) == 1  # the destination is never looked up
    assert out["trace"][0]["google_calls"] == 1


def test_no_results_ask_for_a_landmark():
    maps = FakeMaps({"Swargate": [SWARGATE]})

    out = make_resolve(maps)(_trip("Swargate", "Xyzzyville"))

    assert out["clarify"] == "I couldn't find 'Xyzzyville' in Pune. Can you give a landmark or area nearby?"
    assert out["trace"][0]["google_calls"] == 2


def test_two_stations_5km_apart_ask_which_one():
    pune_station = place_result("Pune Railway Station", 18.5289, 73.8744)
    hadapsar_station = place_result("Hadapsar Railway Station", 18.4993, 73.9408)  # ~7.7 km away
    maps = FakeMaps({"Station": [pune_station, hadapsar_station], "Swargate": [SWARGATE]})

    out = make_resolve(maps)(_trip("Station", "Swargate"))

    assert out["clarify"] == "Which 'Station' do you mean: Pune Railway Station or Hadapsar Railway Station?"
    assert len(maps.places_calls) == 1


def test_lists_at_most_three_options():
    results = [
        place_result("Pune Station", 18.5289, 73.8744),
        place_result("Shivajinagar Station", 18.5330, 73.8500),  # ~2.7 km from the first: not a separate option
        place_result("Hadapsar Station", 18.4993, 73.9408),
        place_result("Khadki Station", 18.5636, 73.8392),
        place_result("Talegaon Station", 18.7150, 73.6800),
        place_result("Chinchwad Station", 18.6298, 73.7997),
    ]
    maps = FakeMaps({"station": results})

    out = make_resolve(maps)(_trip("station", "Swargate"))

    assert out["clarify"] == "Which 'station' do you mean: Pune Station, Hadapsar Station or Khadki Station?"


def test_nearby_results_with_the_same_name_are_not_ambiguous():
    maps = FakeMaps({"Swargate": [SWARGATE, place_result("Swargate Bus Stand", 18.5010, 73.8650)],
                     "Hinjewadi": [HINJEWADI]})

    out = make_resolve(maps)(_trip("Swargate", "Hinjewadi"))

    assert "clarify" not in out
    assert out["origin"].place_id == "swg"


def test_far_results_without_the_query_in_their_name_are_not_ambiguous():
    maps = FakeMaps({"FC Road": [place_result("Fergusson College Road", 18.5236, 73.8411),
                                 place_result("Magarpatta City", 18.5146, 73.9260)],
                     "Hinjewadi": [HINJEWADI]})

    out = make_resolve(maps)(_trip("FC Road", "Hinjewadi"))

    assert "clarify" not in out
    assert out["origin"].name == "Fergusson College Road"


def test_missing_origin_asks_for_it_without_calling_places():
    maps = FakeMaps({"Hinjewadi": [HINJEWADI]})

    out = make_resolve(maps)(_trip(None, "Hinjewadi"))

    assert out["clarify"] == "Where are you starting from?"
    assert maps.places_calls == []
    assert out["trace"][0]["google_calls"] == 0


def test_missing_destination_asks_for_it():
    maps = FakeMaps({"Shivajinagar": [SHIVAJINAGAR_PUNE]})

    out = make_resolve(maps)(_trip("Shivajinagar", None))

    assert out["clarify"] == "Where do you want to go?"
    assert len(maps.places_calls) == 1


def test_one_places_call_per_field_even_when_nothing_is_found():
    maps = FakeMaps()

    make_resolve(maps)(_trip("Nowhere", "Hinjewadi"))

    assert [c[0] for c in maps.places_calls] == ["Nowhere"]


def test_non_trip_intent_returns_only_the_trace():
    maps = FakeMaps({"Shivajinagar": [SHIVAJINAGAR_PUNE]})

    for intent in ("off_topic", "places"):
        out = make_resolve(maps)({"query": "q", "request": TripRequest(intent=intent, origin="Shivajinagar")})
        assert set(out) == {"trace"}
        assert out["trace"][0]["google_calls"] == 0
    assert maps.places_calls == []


def test_an_exact_name_match_is_picked_instead_of_asking():
    # simple-19 in the live run: "Ruby Hall Clinic" has branches across Pune, but the rider named it exactly.
    main = place_result("Ruby Hall Clinic", 18.5336, 73.8772)
    branch = place_result("Ruby Hall Clinic Wanowrie", 18.4870, 73.8990)
    maps = FakeMaps({"Ruby Hall Clinic": [main, branch], "Swargate": [SWARGATE]})
    out = make_resolve(maps)(_trip("Ruby Hall Clinic", "Swargate"))
    assert "clarify" not in out
    assert out["origin"].name == "Ruby Hall Clinic"


def test_a_destination_question_keeps_the_resolved_origin():
    pune_station = place_result("Pune Railway Station", 18.5289, 73.8744)
    hadapsar_station = place_result("Hadapsar Railway Station", 18.4993, 73.9408)
    maps = FakeMaps({"Swargate": [SWARGATE], "Station": [pune_station, hadapsar_station]})
    out = make_resolve(maps)(_trip("Swargate", "Station"))
    assert out["clarify"].startswith("Which 'Station'")
    assert out["origin"].name == "Swargate"
