"""run_baseline wiring with fake agents and a fake geocoder: no keys, no network."""
import asyncio
import subprocess
import sys
import threading
from pathlib import Path
from types import SimpleNamespace

import pytest

from evals.golden import expected_places, load_golden
from evals.run_baseline import main, run_pipeline, score_case

CHATBOT_DIR = Path(__file__).resolve().parent.parent
SHIVAJINAGAR = (18.5308, 73.8475)
SWARGATE = (18.5018, 73.8636)
COORDS = {"Shivajinagar, Pune": SHIVAJINAGAR, "Swargate, Pune": SWARGATE}
GEO = {"Shivajinagar": SHIVAJINAGAR, "Swargate": SWARGATE, "Swargate, Mumbai": (19.0, 72.8)}


def _case(**exp):
    expected = {"origin": "Shivajinagar, Pune", "destination": "Swargate, Pune",
                "should_clarify": False, "in_scope": True}
    expected.update(exp)
    return {"id": "simple-01", "query": "Shivajinagar to Swargate", "lang": "en",
            "category": "simple", "expected": expected}


def _out(o, d):
    return SimpleNamespace(origin=o, destination=d)


COUNTS = {"llm_calls": 4, "prompt_tokens": 300, "completion_tokens": 30, "google_calls": {"directions": 9}}


def test_importing_run_baseline_does_not_import_agents():
    code = "import sys, evals.run_baseline; assert not any(m.startswith('agents') for m in sys.modules)"
    subprocess.run([sys.executable, "-c", code], cwd=CHATBOT_DIR, check=True)


def test_score_case_pass():
    r = score_case(_case(), (_out("Shivajinagar", "Swargate"), _out("Shivajinagar", "Swargate"),
                             {"type": "route"}), COUNTS, 1.5, COORDS, GEO.get)
    assert (r.origin_pass, r.destination_pass, r.extraction_pass) == (True, True, True)
    assert r.error is None and r.buddy_type == "route" and r.scope_pass is None
    assert r.clarified is False and r.google_calls == {"directions": 9} and r.llm_calls == 4


def test_score_case_separates_extraction_from_resolution():
    # The LLM extracted the right name, but the bare name resolves to Bengaluru's Shivaji Nagar,
    # which is what Directions actually used: extraction passes, resolution fails.
    anywhere = {"Shivajinagar": (12.9856, 77.6057), "Swargate": SWARGATE}.get
    r = score_case(_case(), (_out("Shivajinagar", "Swargate"), _out("Shivajinagar", "Swargate"), {"type": "route"}),
                   COUNTS, 1.0, COORDS, GEO.get, anywhere)
    assert r.extraction_pass is True
    assert r.resolution_pass is False


def test_score_case_without_a_resolver_leaves_resolution_unscored():
    r = score_case(_case(), (_out("Shivajinagar", "Swargate"), _out("a", "b"), {"type": "route"}),
                   COUNTS, 1.0, COORDS, GEO.get)
    assert r.resolution_pass is None


def test_score_case_wrong_city_fails():
    r = score_case(_case(), (_out("Shivajinagar", "Swargate, Mumbai"), _out("x", "y"), {"type": "route"}),
                   COUNTS, 1.0, COORDS, GEO.get)
    assert (r.origin_pass, r.destination_pass, r.extraction_pass) == (True, False, False)


def test_score_case_agent_exception_is_recorded_and_fails_extraction():
    r = score_case(_case(), (ValueError("bad json"), _out("Shivajinagar", "Swargate"), {"type": "route"}),
                   COUNTS, 1.0, COORDS, GEO.get)
    assert r.extraction_pass is False
    assert r.error == "route: ValueError"
    assert r.fare_origin == "Shivajinagar"


def test_score_case_ambiguous_scores_only_known_field():
    r = score_case(_case(destination=None, should_clarify=True),
                   (_out("Shivajinagar", "Pune Station"), _out("a", "b"), {"type": "route"}),
                   COUNTS, 1.0, COORDS, GEO.get)
    assert r.destination_pass is None and r.extraction_pass is True and r.should_clarify is True


def test_score_case_out_of_scope():
    case = _case(origin=None, destination=None, in_scope=False)
    planned = score_case(case, (_out("", ""), _out("", ""), {"type": "general", "answer": "Paris"}),
                         COUNTS, 1.0, COORDS, GEO.get)
    assert planned.extraction_pass is None and planned.scope_pass is False
    refused = score_case(case, (_out("", ""), _out("", ""), {"type": "general", "answer": "no"}),
                         {**COUNTS, "google_calls": {}}, 1.0, COORDS, GEO.get)
    assert refused.scope_pass is True


def test_score_case_missing_coords_raises():
    with pytest.raises(KeyError):
        score_case(_case(), (_out("a", "b"),) * 3, COUNTS, 1.0, {}, GEO.get)


def test_run_pipeline_runs_three_agents_concurrently_and_keeps_exceptions():
    barrier = threading.Barrier(3, timeout=5)  # deadlocks unless all three run at once

    def route(q):
        barrier.wait()
        return f"route:{q}"

    def fare(q):
        barrier.wait()
        raise RuntimeError("fare down")

    def buddy(q):
        barrier.wait()
        return {"type": "route"}

    r, f, b = asyncio.run(run_pipeline("q", route, fare, buddy))
    assert r == "route:q" and isinstance(f, RuntimeError) and b == {"type": "route"}


def test_every_golden_place_is_listed_once():
    places = expected_places(load_golden())
    assert len(places) == len(set(places))
    assert all(p for p in places)


def test_main_refuses_without_coords(tmp_path, capsys):
    assert main(["--limit", "1", "--coords", str(tmp_path / "missing.json")]) == 2
    assert "resolve_golden" in capsys.readouterr().err
