"""Streaming the planner: progress per node, then exactly one result (or one error)."""
import json

import pytest
from fastapi.testclient import TestClient

import main
from auth import current_caller
from planner.api_models import PlanResponse
from planner.cache import MemoryDirectionsCache
from planner.graph import stream_plan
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
BUS = directions_route(4200, 1500, polyline="bus", steps=[
    step("WALKING", 300, 240), step("TRANSIT", 3700, 1200, "Bus", transit_details()), step("WALKING", 200, 60)])


def ports(llm, maps=None):
    maps = maps or FakeMaps(PLACES, {"transit:bus": [BUS], "transit:subway": [],
                                     "driving": [directions_route(3800, 900, polyline="road")]})
    return Ports(maps=maps, llm=llm, weather=FakeWeather(), cache=MemoryDirectionsCache(), places_agent=lambda q: "")


def trip_llm():
    return FakeLLM({"TripRequest": [TripRequest(intent="trip", origin="Shivajinagar", destination="Swargate")],
                    "Explanation": [Explanation(text="Take the auto, it is the quickest.")]})


def test_a_trip_streams_progress_in_node_order_then_one_result():
    events = list(stream_plan("Shivajinagar to Swargate", ports(trip_llm())))
    kinds = [k for k, _ in events]
    assert kinds[-1] == "result" and kinds.count("result") == 1
    nodes = [e["node"] for k, e in events if k == "progress"]
    assert nodes == ["parse", "resolve_places", "fetch_candidates", "enrich", "rank", "explain"]
    first = events[0][1]
    assert first["label"] == "Understanding your trip" and first["ms"] >= 0
    result = events[-1][1]
    assert result["status"] == "ok" and result["ranked"]


def test_a_clarify_stream_ends_after_resolving_places():
    maps = FakeMaps({"Station": [place_result("Pune Station", 18.5289, 73.8742),
                                 place_result("Hadapsar Station", 18.4993, 73.9408)]})
    llm = FakeLLM({"TripRequest": [TripRequest(intent="trip", origin="Station", destination="Swargate")]})
    events = list(stream_plan("Station to Swargate", ports(llm, maps)))
    assert [e["node"] for k, e in events if k == "progress"] == ["parse", "resolve_places"]
    assert events[-1][0] == "result" and events[-1][1]["status"] == "clarify"


def test_a_failure_while_parsing_yields_a_single_error():
    llm = FakeLLM({"TripRequest": [RuntimeError("groq down")]})
    events = list(stream_plan("x", ports(llm)))
    assert events == [("error", {"detail": "Upstream service error: RuntimeError", "type": "RuntimeError"})]


# ── the HTTP endpoint ─────────────────────────────────────────────────────────

def _sse(text: str) -> list[tuple[str, dict]]:
    out = []
    for block in text.strip().split("\n\n"):
        lines = dict(line.split(": ", 1) for line in block.splitlines())
        out.append((lines["event"], json.loads(lines["data"])))
    return out


@pytest.fixture
def signed_in(monkeypatch):
    main.app.dependency_overrides[current_caller] = lambda: None
    monkeypatch.setattr(main, "stream_run", lambda q: stream_plan(q, ports(trip_llm())))
    yield TestClient(main.app)
    main.app.dependency_overrides.clear()


def test_the_stream_endpoint_sends_server_sent_events(signed_in):
    res = signed_in.post("/v2/plan/stream", json={"query": "Shivajinagar to Swargate"})
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("text/event-stream")
    events = _sse(res.text)
    assert [k for k, _ in events].count("progress") == 6
    kind, body = events[-1]
    assert kind == "result"
    PlanResponse.model_validate(body)
    assert body["status"] == "ok" and body["legacy"]["routes"]["transit_options"]


def test_the_stream_endpoint_needs_a_signed_in_caller():
    res = TestClient(main.app).post("/v2/plan/stream", json={"query": "x"})
    assert res.status_code == 401


def test_v2_plan_is_typed_in_the_openapi_schema():
    schema = main.app.openapi()
    ref = schema["paths"]["/v2/plan"]["post"]["responses"]["200"]["content"]["application/json"]["schema"]
    assert ref["$ref"].endswith("/PlanResponse")


def test_a_node_failure_is_logged_and_carries_its_type(caplog):
    llm = FakeLLM({"TripRequest": [KeyError("boom")]})
    events = list(stream_plan("x", ports(llm)))
    assert events == [("error", {"detail": "Upstream service error: KeyError", "type": "KeyError"})]
    assert "Planner stream failed" in caplog.text


def test_a_failure_after_the_stream_started_becomes_one_error_event(signed_in, monkeypatch):
    monkeypatch.setattr(main, "to_plan_response", lambda *a, **k: (_ for _ in ()).throw(ValueError("bad")))
    res = signed_in.post("/v2/plan/stream", json={"query": "Shivajinagar to Swargate"})
    events = _sse(res.text)
    assert events[-1] == ("error", {"detail": "Upstream service error: ValueError"})
    assert [k for k, _ in events].count("error") == 1 and "result" not in [k for k, _ in events]


def test_the_stream_disables_proxy_buffering(signed_in):
    res = signed_in.post("/v2/plan/stream", json={"query": "Shivajinagar to Swargate"})
    assert res.headers["x-accel-buffering"] == "no"
