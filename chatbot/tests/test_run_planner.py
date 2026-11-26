"""run_planner scoring and report wiring with fake planner states: no keys, no network."""
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

import evals.run_planner as rp
from evals.report import CaseResult, render_markdown, summarise, write_report
from evals.run_planner import PLANNER_TEXT, main, score_case_planner
from planner.state import Place, TripRequest

CHATBOT_DIR = Path(__file__).resolve().parent.parent
SHIVAJINAGAR = (18.5308, 73.8475)
SWARGATE = (18.5018, 73.8636)
BENGALURU_SHIVAJI_NAGAR = (12.9856, 77.6057)
COORDS = {"Shivajinagar, Pune": SHIVAJINAGAR, "Swargate, Pune": SWARGATE, "Kothrud, Pune": (18.5074, 73.8077)}
IN_PUNE = {"Shivajinagar": SHIVAJINAGAR, "Swargate": SWARGATE, "Kothrud": (18.5074, 73.8077)}.get

TRACE = [
    {"node": "parse", "ms": 900.0, "llm_calls": 1, "google_calls": 0},
    {"node": "resolve_places", "ms": 400.0, "llm_calls": 0, "google_calls": 2},
    {"node": "fetch_candidates", "ms": 700.0, "llm_calls": 0, "google_calls": 3},
    {"node": "explain", "ms": 1200.0, "llm_calls": 1, "google_calls": 0},
]
COUNTS = {"llm_calls": 2, "prompt_tokens": 900, "completion_tokens": 120,
          "google_calls": {"places": 2, "directions": 3}}


def _case(**exp):
    expected = {"origin": "Shivajinagar, Pune", "destination": "Swargate, Pune",
                "should_clarify": False, "in_scope": True}
    expected.update(exp)
    return {"id": "simple-01", "query": "Shivajinagar to Swargate", "lang": "en",
            "category": "simple", "expected": expected}


def _place(name, xy):
    return Place(query=name, name=name, address=f"{name}, India", lat=xy[0], lng=xy[1])


def _state(status="ok", origin="Shivajinagar", destination="Swargate", o_xy=SHIVAJINAGAR, d_xy=SWARGATE,
           intent="trip", source="llm", trace=TRACE):
    state = {"status": status, "request": TripRequest(intent=intent, origin=origin, destination=destination),
             "trace": list(trace)}
    if o_xy is not None:
        state["origin"] = _place(origin, o_xy)
    if d_xy is not None:
        state["destination"] = _place(destination, d_xy)
    if source is not None:
        state["explanation_source"] = source
    return state


def test_importing_run_planner_does_not_build_clients():
    code = ("import sys, evals.run_planner; "
            "assert not any(m.startswith(('agents', 'planner.runtime')) for m in sys.modules)")
    subprocess.run([sys.executable, "-c", code], cwd=CHATBOT_DIR, check=True)


def test_trip_ok_passes_extraction_and_resolution_and_records_planner_numbers():
    r = score_case_planner(_case(), _state(), COUNTS, 3.2, COORDS, IN_PUNE)
    assert (r.extraction_pass, r.resolution_pass, r.clarified, r.error) == (True, True, False, None)
    assert r.buddy_type == "ok" and r.scope_pass is None
    assert r.explanation_source == "llm" and r.guard_retries == 0
    assert r.per_node_ms == {"parse": 900.0, "resolve_places": 400.0, "fetch_candidates": 700.0, "explain": 1200.0}
    assert r.trace_llm_calls == 2
    assert r.google_calls == {"places": 2, "directions": 3} and r.llm_calls == 2


def test_resolution_comes_from_place_coords_bengaluru_fails():
    # The LLM extracted the right name (extraction passes), but the Place it resolved to is in Bengaluru.
    r = score_case_planner(_case(), _state(o_xy=BENGALURU_SHIVAJI_NAGAR), COUNTS, 1.0, COORDS, IN_PUNE)
    assert r.extraction_pass is True
    assert r.resolution_pass is False


def test_resolution_needs_no_lookup():
    looked_up = []

    def locate(text):
        looked_up.append(text)
        return IN_PUNE(text)

    # Extraction looks the two extracted names up within Pune once each; resolution reads the Place coords.
    r = score_case_planner(_case(), _state(o_xy=BENGALURU_SHIVAJI_NAGAR), COUNTS, 1.0, COORDS, locate)
    assert looked_up == ["Shivajinagar", "Swargate"]
    assert (r.extraction_pass, r.resolution_pass) == (True, False)


def test_clarify_pass_scores_only_the_place_it_resolved():
    case = _case(destination=None, should_clarify=True)
    case["query"] = "Kothrud to the bus stand"
    state = _state(status="clarify", origin="Kothrud", destination="the bus stand",
                   o_xy=IN_PUNE("Kothrud"), d_xy=None, source=None)
    state["clarify"] = "Which 'bus stand' do you mean: Swargate or Shivajinagar?"
    r = score_case_planner({**case, "expected": {**case["expected"], "origin": "Kothrud, Pune"}}, state,
                           {"google_calls": {"places": 2}}, 1.0, COORDS, IN_PUNE)
    assert r.clarified is True and r.should_clarify is True
    assert r.buddy_type == "clarify"
    assert r.extraction_pass is True and r.resolution_pass is True
    assert r.explanation_source is None


def test_clarify_without_any_place_leaves_resolution_unscored():
    case = _case(destination=None, should_clarify=True)
    state = _state(status="clarify", origin="Shivajinagar", destination=None, o_xy=None, d_xy=None, source=None)
    r = score_case_planner(case, state, {"google_calls": {"places": 1}}, 1.0, COORDS, IN_PUNE)
    assert r.clarified is True
    assert r.resolution_pass is None


def test_refused_with_no_directions_is_a_scope_pass():
    case = _case(origin=None, destination=None, in_scope=False)
    state = _state(status="refused", intent="off_topic", origin=None, destination=None, o_xy=None, d_xy=None,
                   source=None, trace=[{"node": "parse", "ms": 800.0, "llm_calls": 1, "google_calls": 0}])
    r = score_case_planner(case, state, {"llm_calls": 1, "google_calls": {}}, 0.9, COORDS, IN_PUNE)
    assert r.scope_pass is True and r.buddy_type == "refused" and r.extraction_pass is None


def test_places_answer_without_directions_is_a_scope_pass():
    case = _case(origin=None, destination=None, in_scope=False)
    state = _state(status="places", intent="places", origin=None, destination=None, o_xy=None, d_xy=None,
                   source=None)
    r = score_case_planner(case, state, {"google_calls": {"places": 1}}, 1.0, COORDS, IN_PUNE)
    assert r.scope_pass is True


def test_refused_but_directions_called_fails_scope():
    case = _case(origin=None, destination=None, in_scope=False)
    state = _state(status="refused", intent="off_topic", origin=None, destination=None, o_xy=None, d_xy=None,
                   source=None)
    r = score_case_planner(case, state, {"google_calls": {"directions": 3}}, 1.0, COORDS, IN_PUNE)
    assert r.scope_pass is False


def test_out_of_scope_planned_as_a_trip_fails_scope():
    case = _case(origin=None, destination=None, in_scope=False)
    r = score_case_planner(case, _state(), {"google_calls": {}}, 1.0, COORDS, IN_PUNE)
    assert r.scope_pass is False


def test_plan_raising_records_the_error_and_fails_extraction():
    r = score_case_planner(_case(), ValueError("bad json"), {"llm_calls": 0, "google_calls": {}}, 0.5,
                           COORDS, IN_PUNE)
    assert r.error == "ValueError"
    assert r.extraction_pass is False and r.resolution_pass is False
    assert r.buddy_type is None and r.clarified is False and r.per_node_ms == {}


def test_guard_retry_is_counted():
    r = score_case_planner(_case(), _state(source="llm_retry"), COUNTS, 1.0, COORDS, IN_PUNE)
    assert r.guard_retries == 1 and r.explanation_source == "llm_retry"


def test_case_result_planner_fields_default_for_existing_callers():
    r = CaseResult(id="x", category="simple", lang="en", query="q", extracted_origin=None,
                   extracted_destination=None, fare_origin=None, fare_destination=None, origin_pass=None,
                   destination_pass=None, extraction_pass=None, should_clarify=False, clarified=False,
                   in_scope=True, scope_pass=None, buddy_type=None, error=None, latency_s=1.0, llm_calls=0,
                   prompt_tokens=0, completion_tokens=0)
    assert r.explanation_source is None and r.guard_retries == 0 and r.per_node_ms == {}


def test_planner_summary_and_report_sections():
    rows = [
        score_case_planner(_case(), _state(source="llm"), COUNTS, 3.0, COORDS, IN_PUNE),
        score_case_planner(_case(), _state(source="llm_retry"), COUNTS, 4.0, COORDS, IN_PUNE),
        score_case_planner(_case(), _state(source="template",
                                           trace=[{**e, "ms": e["ms"] * 2} for e in TRACE]), COUNTS, 5.0,
                           COORDS, IN_PUNE),
    ]
    s = summarise(rows)
    assert s["planner"]["explanation_source"] == {"llm": 1, "llm_retry": 1, "template": 1}
    assert s["planner"]["guard_retries"] == 1
    assert s["planner"]["per_node_ms"]["parse"] == {"mean": 1200.0, "cases": 3}
    md = render_markdown(rows, {"date": "2026-11-25", "model": "m", "limit": 3}, text=PLANNER_TEXT)
    assert md.startswith("# AI after: trip-planner graph")
    assert "## Per node latency" in md and "| parse | 1200 | 3 |" in md
    assert "## Explanation source" in md and "| llm_retry | 1 |" in md


def test_baseline_summary_has_no_planner_block_and_title_unchanged():
    row = score_case_planner(_case(), _state(), COUNTS, 1.0, COORDS, IN_PUNE)
    row.explanation_source, row.per_node_ms = None, {}
    assert "planner" not in summarise([row])
    assert render_markdown([row], {}).startswith("# AI baseline: current `/agent` pipeline")


def test_write_report_writes_markdown_and_json_sidecar(tmp_path):
    rows = [score_case_planner(_case(), _state(), COUNTS, 2.0, COORDS, IN_PUNE)]
    out = tmp_path / "latest.md"
    write_report(rows, {"date": "2026-11-25", "model": "m", "limit": 1}, out, text=PLANNER_TEXT)
    assert out.read_text(encoding="utf-8").startswith("# AI after")
    data = json.loads((tmp_path / "latest.json").read_text(encoding="utf-8"))
    assert data["meta"]["model"] == "m"
    assert data["summary"]["extraction"]["overall"] == {"scored": 1, "passed": 1}
    assert data["summary"]["latency_s"]["p50"] == 2.0


def test_main_refuses_without_coords(tmp_path, capsys):
    assert main(["--limit", "1", "--coords", str(tmp_path / "missing.json")]) == 2
    assert "resolve_golden" in capsys.readouterr().err


def test_an_unneeded_clarify_on_a_clear_trip_counts_as_not_resolved():
    # simple-19 / simple-23 in the live run: asking which place on a clear trip must not shrink the denominator.
    case = _case()  # should_clarify False, both places expected
    state = _state(status="clarify", o_xy=SHIVAJINAGAR, d_xy=None, source=None)
    r = score_case_planner(case, state, {"google_calls": {"places": 2}}, 1.0, COORDS, IN_PUNE)
    assert r.resolution_pass is False


# -- cassettes and --model ----------------------------------------------------------------------------------------

def _fake_run(seen):
    """Stands in for `run`: remembers the env and the cassette it was given, returns one scored case."""

    def run(cases, coords, pause_s=0.0, cassette=None):
        seen.update(model=os.environ.get("GROQ_MODEL"), cassette=cassette, pause=pause_s, n=len(cases))
        return [score_case_planner(_case(), _state(), COUNTS, 1.0, COORDS, IN_PUNE)]

    return run


def test_record_and_replay_are_mutually_exclusive(tmp_path, capsys):
    with pytest.raises(SystemExit) as e:
        main(["--record", str(tmp_path / "a.json"), "--replay", str(tmp_path / "b.json")])
    assert e.value.code == 2
    assert "not allowed with" in capsys.readouterr().err


def test_model_sets_the_env_for_the_run_and_the_report_meta(tmp_path, monkeypatch):
    monkeypatch.setenv("GROQ_MODEL", "before-model")  # monkeypatch restores it after the test
    seen = {}
    monkeypatch.setattr(rp, "run", _fake_run(seen))
    out = tmp_path / "latest.md"
    assert main(["--limit", "1", "--model", "llama-3.3-70b-versatile", "--out", str(out)]) == 0
    assert seen["model"] == "llama-3.3-70b-versatile" and seen["cassette"] is None
    meta = json.loads((tmp_path / "latest.json").read_text(encoding="utf-8"))["meta"]
    assert meta["model"] == "llama-3.3-70b-versatile"
    assert "`llama-3.3-70b-versatile`" in out.read_text(encoding="utf-8")


def test_replay_passes_the_cassette_and_notes_it_in_the_report(tmp_path, monkeypatch):
    monkeypatch.setenv("GROQ_MODEL", "m")  # so main doesn't import agents.llm (it loads .env)
    seen = {}
    monkeypatch.setattr(rp, "run", _fake_run(seen))
    tape, out = tmp_path / "golden.json", tmp_path / "ci.md"
    assert main(["--limit", "1", "--replay", str(tape), "--pause", "3", "--out", str(out)]) == 0
    assert seen["cassette"] == ("replay", tape) and seen["pause"] == 3.0
    assert f"replayed from `{tape}`" in out.read_text(encoding="utf-8")
    meta = json.loads((tmp_path / "ci.json").read_text(encoding="utf-8"))["meta"]
    assert meta["cassette"] == {"mode": "replay", "path": str(tape)}


def test_record_passes_the_cassette(tmp_path, monkeypatch):
    monkeypatch.setenv("GROQ_MODEL", "m")  # so main doesn't import agents.llm (it loads .env)
    seen = {}
    monkeypatch.setattr(rp, "run", _fake_run(seen))
    tape = tmp_path / "golden.json"
    assert main(["--limit", "1", "--record", str(tape), "--out", str(tmp_path / "l.md")]) == 0
    assert seen["cassette"] == ("record", tape)


def test_a_cassette_miss_fails_the_run_loudly(tmp_path, monkeypatch, capsys):
    from evals.cassette import CassetteMiss

    def run(cases, coords, pause_s=0.0, cassette=None):
        raise CassetteMiss("directions", {"origin": [18.5, 73.8], "mode": "walking"})

    monkeypatch.setattr(rp, "run", run)
    out = tmp_path / "ci.md"
    code = main(["--limit", "1", "--replay", str(tmp_path / "golden.json"), "--out", str(out)])
    assert code != 0
    err = capsys.readouterr().err
    assert "directions" in err and "walking" in err
    assert not out.exists()  # no half report


class _Counter:
    """CallCounter stand-in: reports fixed counts and patches nothing."""

    def __init__(self, google=None):
        self.google = google or {}

    def __call__(self):
        return self

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return None

    def as_dict(self):
        return {"llm_calls": 2, "google_calls": dict(self.google)}


def _empty_tape(tmp_path):
    from evals.cassette import CassetteMaps

    path = tmp_path / "c.json"
    path.write_text("{}", encoding="utf-8")
    return CassetteMaps(None, path, "replay")


def test_run_cases_lets_a_cassette_miss_escape_instead_of_scoring_it(tmp_path):
    from evals.cassette import CassetteMiss

    tape = _empty_tape(tmp_path)

    def plan_fn(query):
        return tape.directions((18.5, 73.8), (18.4, 73.9), mode="transit", transit_mode="bus")

    with pytest.raises(CassetteMiss, match="directions"):
        rp.run_cases([_case()], COORDS, plan_fn, IN_PUNE, tape=tape, counter_factory=_Counter())


def test_run_cases_fails_on_a_miss_something_else_swallowed(tmp_path):
    from evals.cassette import CassetteMiss

    tape = _empty_tape(tmp_path)

    def plan_fn(query):
        try:  # e.g. a Maps tool that turns every exception into "Error: ..."
            tape.places("ATM near FC Road", (18.52, 73.85), 30_000)
        except Exception:
            pass
        return _state()

    with pytest.raises(CassetteMiss, match="ATM near FC Road"):
        rp.run_cases([_case()], COORDS, plan_fn, IN_PUNE, tape=tape, counter_factory=_Counter())


def test_run_cases_replay_counts_google_calls_from_the_cassette(tmp_path):
    from evals.cassette import CassetteMaps
    from tests.test_cassette import DEST, ORIGIN, PUNE, FakeMaps

    path = tmp_path / "c.json"
    rec = CassetteMaps(FakeMaps(), path, "record")
    rec.places("Shivajinagar", PUNE, 30_000)
    rec.directions(ORIGIN, DEST, mode="driving")
    tape = CassetteMaps(None, path, "replay")

    def plan_fn(query):
        tape.places("Shivajinagar", PUNE, 30_000)
        tape.directions(ORIGIN, DEST, mode="driving")
        return _state()

    def locate(text):  # the eval's own lookups go through the tape too, but are not billed to the planner
        tape.places("Shivajinagar", PUNE, 30_000)
        return IN_PUNE(text)

    (r,) = rp.run_cases([_case()], COORDS, plan_fn, locate, tape=tape, counter_factory=_Counter())
    assert r.google_calls == {"places": 1, "directions": 1}
    assert r.error is None and r.extraction_pass is True


def test_run_cases_replay_fails_if_google_was_really_called(tmp_path):
    from evals.cassette import CassetteError

    with pytest.raises(CassetteError, match="directions"):
        rp.run_cases([_case()], COORDS, lambda q: _state(), IN_PUNE, tape=_empty_tape(tmp_path),
                     counter_factory=_Counter(google={"directions": 1}))


def test_run_cases_without_a_cassette_scores_errors_per_case():
    def plan_fn(query):
        raise ValueError("bad json")

    (r,) = rp.run_cases([_case()], COORDS, plan_fn, IN_PUNE, counter_factory=_Counter())
    assert r.error == "ValueError"
