"""evals/cassette.py: record Google responses once, replay them with zero Google calls. Fakes only."""
import json

import pytest

from evals.cassette import CassetteGoogleClient, CassetteMaps, CassetteMiss, PlacesOnlyMaps, cassette_key

ORIGIN = (18.530261, 73.847500)
DEST = (18.501800, 73.863600)
PUNE = (18.5204, 73.8567)


class FakeMaps:
    """A `MapsClient` that answers from its arguments and remembers every call."""

    def __init__(self):
        self.calls = []

    def places(self, query, location, radius):
        self.calls.append(("places", query))
        return {"results": [{"name": query, "geometry": {"location": {"lat": location[0], "lng": location[1]}}}]}

    def directions(self, origin, destination, *, mode, transit_mode=None, alternatives=True):
        self.calls.append(("directions", mode, transit_mode))
        return [{"summary": f"{mode}/{transit_mode}", "legs": [{"start_location": list(origin)}]}]


def _record(path):
    inner = FakeMaps()
    tape = CassetteMaps(inner, path, "record")
    got = (
        tape.places("Swargate", PUNE, 30_000),
        tape.directions(ORIGIN, DEST, mode="transit", transit_mode="bus"),
        tape.directions(ORIGIN, DEST, mode="driving"),
    )
    return inner, tape, got


def test_record_then_replay_round_trips_with_zero_inner_calls(tmp_path):
    path = tmp_path / "golden.json"
    inner, tape, recorded = _record(path)
    assert len(inner.calls) == 3 and tape.recorded == 3

    replay = CassetteMaps(None, path, "replay")
    replayed = (
        replay.places("Swargate", PUNE, 30_000),
        replay.directions(ORIGIN, DEST, mode="transit", transit_mode="bus"),
        replay.directions(ORIGIN, DEST, mode="driving"),
    )
    assert replayed == recorded
    assert (replay.hits, replay.misses) == (3, 0)
    assert replay.served == {"places": 1, "directions": 2}


def test_replay_never_calls_inner_even_when_given_one(tmp_path):
    path = tmp_path / "c.json"
    _record(path)
    inner = FakeMaps()
    CassetteMaps(inner, path, "replay").places("Swargate", PUNE, 30_000)
    assert inner.calls == []


def test_record_saves_on_every_write_as_method_args_response(tmp_path):
    path = tmp_path / "c.json"
    tape = CassetteMaps(FakeMaps(), path, "record")
    tape.places("Swargate", PUNE, 30_000)
    data = json.loads(path.read_text(encoding="utf-8"))
    (entry,) = data.values()
    assert entry["method"] == "places"
    assert entry["args"] == {"query": "Swargate", "location": [18.5204, 73.8567], "radius": 30000}
    assert entry["response"]["results"][0]["name"] == "Swargate"
    assert not list(tmp_path.glob("*.tmp"))  # the temp file was moved into place
    tape.directions(ORIGIN, DEST, mode="walking")
    assert len(json.loads(path.read_text(encoding="utf-8"))) == 2


def test_replay_miss_raises_naming_method_and_args(tmp_path):
    path = tmp_path / "c.json"
    _record(path)
    replay = CassetteMaps(None, path, "replay")
    with pytest.raises(CassetteMiss) as e:
        replay.directions(ORIGIN, DEST, mode="walking")
    msg = str(e.value)
    assert "directions" in msg and "walking" in msg and "18.53026" in msg
    assert e.value.method == "directions"
    assert replay.misses == 1 and replay.miss_log == [e.value]


def test_replay_of_a_missing_file_fails_up_front(tmp_path):
    with pytest.raises(FileNotFoundError):
        CassetteMaps(None, tmp_path / "nope.json", "replay")


def test_record_needs_an_inner_client(tmp_path):
    with pytest.raises(ValueError):
        CassetteMaps(None, tmp_path / "c.json", "record")


def test_keys_are_stable_across_float_noise_and_tuples():
    a = cassette_key("directions", {"origin": (18.530261, 73.8475), "mode": "transit"})
    b = cassette_key("directions", {"mode": "transit", "origin": [18.5302612, 73.84750001]})
    assert a == b
    assert len(a) == 64  # sha256 hex
    assert a != cassette_key("directions", {"origin": (18.5303, 73.8475), "mode": "transit"})
    assert a != cassette_key("places", {"origin": (18.530261, 73.8475), "mode": "transit"})


def test_replay_matches_requests_with_float_noise(tmp_path):
    path = tmp_path / "c.json"
    _record(path)
    replay = CassetteMaps(None, path, "replay")
    replay.directions((18.5302612, 73.8475), DEST, mode="driving")
    assert replay.hits == 1


def test_served_since_counts_responses_per_method(tmp_path):
    path = tmp_path / "c.json"
    _record(path)
    replay = CassetteMaps(None, path, "replay")
    replay.places("Swargate", PUNE, 30_000)
    mark = replay.snapshot()
    replay.directions(ORIGIN, DEST, mode="driving")
    replay.directions(ORIGIN, DEST, mode="driving")
    assert replay.served_since(mark) == {"directions": 2}


def test_replayed_responses_are_copies(tmp_path):
    path = tmp_path / "c.json"
    _record(path)
    replay = CassetteMaps(None, path, "replay")
    replay.places("Swargate", PUNE, 30_000)["results"].clear()
    assert replay.places("Swargate", PUNE, 30_000)["results"]


class FakeGmaps:
    """Stands in for googlemaps.Client (the places agent's tools call it directly)."""

    def __init__(self):
        self.calls = []

    def geocode(self, address, **kwargs):
        self.calls.append(("geocode", address))
        return [{"geometry": {"location": {"lat": 18.5, "lng": 73.8}}}]


def test_google_client_proxy_records_and_replays_any_method(tmp_path):
    path = tmp_path / "c.json"
    raw = FakeGmaps()
    CassetteGoogleClient(CassetteMaps(FakeMaps(), path, "record"), raw).geocode("FC Road", region="in")
    assert raw.calls == [("geocode", "FC Road")]

    replay = CassetteMaps(None, path, "replay")
    proxy = CassetteGoogleClient(replay, None)
    assert proxy.geocode("FC Road", region="in")[0]["geometry"]["location"]["lat"] == 18.5
    assert replay.served == {"geocode": 1}  # counted under the Google method name, for pricing
    with pytest.raises(CassetteMiss, match="gmaps.geocode"):
        proxy.geocode("JM Road")


def test_places_only_maps_sends_the_locator_to_places(tmp_path):
    from evals.locate import Locator

    path = tmp_path / "c.json"
    inner = FakeMaps()
    locator = Locator(PlacesOnlyMaps(CassetteMaps(inner, path, "record")), bias=(PUNE, 30_000))
    assert locator.find("Swargate")[0]["name"] == "Swargate"
    assert inner.calls == [("places", "Swargate")] and locator.method == "places"
