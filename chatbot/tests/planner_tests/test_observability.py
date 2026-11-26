"""Prometheus metrics for every planner run, and optional Langfuse tracing."""
import sys
import types

import pytest
from fastapi.testclient import TestClient

import main
from planner import observability as obs


@pytest.fixture(autouse=True)
def fresh_metrics(monkeypatch):
    monkeypatch.setattr(obs, "metrics", obs.PlannerMetrics())
    yield


def state(status="ok"):
    return {"status": status, "trace": [
        {"node": "parse", "ms": 900.0, "llm_calls": 1, "google_calls": 0},
        {"node": "resolve_places", "ms": 400.0, "llm_calls": 0, "google_calls": 2},
    ]}


def sample(name, **labels):
    return obs.metrics.registry.get_sample_value(name, labels)


def test_a_run_counts_by_status_and_records_each_node():
    obs.record(state())
    assert sample("planner_runs_total", status="ok") == 1.0
    assert sample("planner_node_seconds_count", node="parse") == 1.0
    assert sample("planner_node_seconds_sum", node="parse") == pytest.approx(0.9)
    assert sample("planner_llm_calls_total", node="parse") == 1.0
    assert sample("planner_google_calls_total", node="resolve_places") == 2.0


def test_a_failed_run_counts_the_error_type():
    obs.record(RuntimeError("groq down"))
    assert sample("planner_errors_total", type="RuntimeError") == 1.0
    assert sample("planner_runs_total", status="error") == 1.0


def test_the_metrics_endpoint_is_public_and_text_format(monkeypatch):
    obs.record(state("clarify"))
    res = TestClient(main.app).get("/metrics")
    assert res.status_code == 200
    assert 'planner_runs_total{status="clarify"} 1.0' in res.text


def test_plans_served_by_the_api_are_recorded(monkeypatch):
    from auth import current_caller
    from planner.state import TripRequest

    main.app.dependency_overrides[current_caller] = lambda: None
    monkeypatch.setattr(main, "run_plan", lambda q: {**state(), "request": TripRequest(intent="trip")})
    try:
        TestClient(main.app).post("/v2/plan", json={"query": "Kothrud to Baner"})
    finally:
        main.app.dependency_overrides.clear()
    assert sample("planner_runs_total", status="ok") == 1.0


def test_no_langfuse_callbacks_without_keys(monkeypatch):
    monkeypatch.delenv("LANGFUSE_PUBLIC_KEY", raising=False)
    monkeypatch.delenv("LANGFUSE_SECRET_KEY", raising=False)
    monkeypatch.setitem(sys.modules, "langfuse.langchain", None)  # importing it would fail loudly
    assert obs.langfuse_callbacks() == []


def test_langfuse_callbacks_with_keys(monkeypatch):
    _fake_langfuse(monkeypatch)
    assert obs.langfuse_callbacks() == ["handler"]


# ── Final-review fixes ────────────────────────────────────────────────────────

def test_langfuse_keys_without_the_package_disable_tracing_instead_of_breaking_calls(monkeypatch, caplog):
    monkeypatch.setenv("LANGFUSE_PUBLIC_KEY", "pk")
    monkeypatch.setenv("LANGFUSE_SECRET_KEY", "sk")
    monkeypatch.setitem(sys.modules, "langfuse.langchain", None)  # "not installed": import raises ImportError
    monkeypatch.setattr(obs, "_handler", None)
    assert obs.langfuse_callbacks() == []
    assert obs.langfuse_callbacks() == []  # cached: no repeated import attempts
    assert "Langfuse" in caplog.text


def _fake_langfuse(monkeypatch):
    made = {}
    root = types.ModuleType("langfuse")
    root.Langfuse = lambda **kw: made.setdefault("client_kwargs", kw)
    lc = types.ModuleType("langfuse.langchain")
    lc.CallbackHandler = lambda: "handler"
    monkeypatch.setitem(sys.modules, "langfuse", root)
    monkeypatch.setitem(sys.modules, "langfuse.langchain", lc)
    monkeypatch.setenv("LANGFUSE_PUBLIC_KEY", "pk")
    monkeypatch.setenv("LANGFUSE_SECRET_KEY", "sk")
    monkeypatch.setattr(obs, "_handler", None)
    return made


def test_traces_redact_inputs_and_outputs_unless_capture_is_enabled(monkeypatch):
    made = _fake_langfuse(monkeypatch)
    monkeypatch.delenv("LANGFUSE_CAPTURE_INPUT", raising=False)
    assert obs.langfuse_callbacks() == ["handler"]
    mask = made["client_kwargs"]["mask"]
    assert mask(data="Kothrud to my flat at 12 Lane 4") == "[redacted]"


def test_capture_input_true_sends_prompts_unmasked(monkeypatch):
    made = _fake_langfuse(monkeypatch)
    monkeypatch.setenv("LANGFUSE_CAPTURE_INPUT", "true")
    assert obs.langfuse_callbacks() == ["handler"]
    assert "mask" not in made["client_kwargs"]


def test_streamed_failures_are_counted_by_their_real_type(monkeypatch):
    from auth import current_caller

    def failing(q):
        yield "progress", {"node": "parse", "label": "Understanding your trip", "ms": 1.0}
        yield "error", {"detail": "Upstream service error: KeyError", "type": "KeyError"}

    main.app.dependency_overrides[current_caller] = lambda: None
    monkeypatch.setattr(main, "stream_run", failing)
    try:
        res = TestClient(main.app).post("/v2/plan/stream", json={"query": "x"})
    finally:
        main.app.dependency_overrides.clear()
    assert sample("planner_errors_total", type="KeyError") == 1.0
    assert '"type"' not in res.text  # the internal type isn't sent to the browser
