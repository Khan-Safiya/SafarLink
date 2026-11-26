"""compare.py: two report summaries -> a before/after markdown table. No network."""
import json

from evals.compare import NUMBERS, RATES, main, render_comparison, render_models


def _summary(extr=(51, 52), res=(46, 52), clar=(0, 6), scope=(0, 5), errors=4, n=60, p50=7.74, p95=16.65,
             llm=3.9, google=8.6, cost=0.0427):
    return {
        "n": n,
        "errors": errors,
        "extraction": {"overall": {"scored": extr[1], "passed": extr[0]}},
        "resolution": {"scored": res[1], "passed": res[0]},
        "clarify": {"expected": clar[1], "asked": clar[0]},
        "scope": {"out_of_scope": scope[1], "handled": scope[0]},
        "latency_s": {"mean": None, "p50": p50, "p95": p95},
        "per_query": {"llm_calls": llm, "google_calls": google},
        "cost_usd": {"google_per_query": cost},
    }


BEFORE = {"meta": {"date": "2026-11-25", "label": "baseline"}, "summary": _summary()}
AFTER = {"meta": {"date": "2026-11-26", "label": "planner"},
         "summary": _summary(extr=(52, 52), res=(50, 52), clar=(3, 6), scope=(5, 5), errors=0, p50=3.10,
                             p95=6.00, llm=2.0, google=5.0, cost=0.079)}


def _row(md, metric):
    return next(line for line in md.splitlines() if line.startswith(f"| {metric} |"))


def test_rates_show_percentage_point_deltas_with_arrows():
    md = render_comparison(BEFORE, AFTER)
    assert _row(md, "Extraction accuracy") == "| Extraction accuracy | 51/52 (98%) | 52/52 (100%) | ↑ +2 pp | better |"
    assert _row(md, "Resolved to the right place") == \
        "| Resolved to the right place | 46/52 (88%) | 50/52 (96%) | ↑ +8 pp | better |"
    assert _row(md, "Asked to clarify when it should") == \
        "| Asked to clarify when it should | 0/6 (0%) | 3/6 (50%) | ↑ +50 pp | better |"
    assert _row(md, "Off-topic / injection refused") == \
        "| Off-topic / injection refused | 0/5 (0%) | 5/5 (100%) | ↑ +100 pp | better |"
    # Errors: lower is better.
    assert _row(md, "Errors") == "| Errors | 4/60 (7%) | 0/60 (0%) | ↓ -7 pp | better |"


def test_numbers_show_absolute_and_relative_deltas_and_lower_is_better():
    md = render_comparison(BEFORE, AFTER)
    assert _row(md, "Latency p50") == "| Latency p50 | 7.74 s | 3.10 s | ↓ -4.64 s (-60%) | better |"
    assert _row(md, "Latency p95") == "| Latency p95 | 16.65 s | 6.00 s | ↓ -10.65 s (-64%) | better |"
    assert _row(md, "LLM calls per query") == "| LLM calls per query | 3.9 | 2.0 | ↓ -1.9 (-49%) | better |"
    assert _row(md, "Google calls per query") == "| Google calls per query | 8.6 | 5.0 | ↓ -3.6 (-42%) | better |"
    # Places text search costs more than Directions: an honest "worse".
    assert _row(md, "Google cost per query") == \
        "| Google cost per query | $0.0427 | $0.0790 | ↑ +$0.0363 (+85%) | worse |"


def test_unchanged_and_missing_values():
    same = render_comparison(BEFORE, BEFORE)
    assert _row(same, "Latency p50").endswith("| → 0.00 s (0%) | same |")
    assert _row(same, "Extraction accuracy").endswith("| → 0 pp | same |")
    after = json.loads(json.dumps(AFTER))
    after["summary"]["latency_s"]["p95"] = None
    md = render_comparison(BEFORE, after)
    assert _row(md, "Latency p95") == "| Latency p95 | 16.65 s | n/a | n/a | |"


def test_header_names_both_runs():
    md = render_comparison(BEFORE, AFTER)
    assert md.startswith("# Before / after")
    assert "| Metric | Before (baseline, 2026-11-25) | After (planner, 2026-11-26) | Change | |" in md


def test_main_reads_sidecars_and_writes_markdown(tmp_path, capsys):
    before, after, out = tmp_path / "b.json", tmp_path / "a.json", tmp_path / "compare.md"
    before.write_text(json.dumps(BEFORE), encoding="utf-8")
    after.write_text(json.dumps(AFTER), encoding="utf-8")
    assert main(["--before", str(before), "--after", str(after), "--out", str(out)]) == 0
    assert "| Errors |" in out.read_text(encoding="utf-8")
    assert "| Errors |" in capsys.readouterr().out


def test_main_missing_sidecar(tmp_path, capsys):
    assert main(["--before", str(tmp_path / "nope.json"), "--after", str(tmp_path / "x.json"),
                 "--out", str(tmp_path / "c.md")]) == 2
    assert "nope.json" in capsys.readouterr().err


def test_baseline_markdown_parses_back_into_the_summary():
    from evals.baseline_md_to_json import parse_baseline_md
    from evals.report import CaseResult, render_markdown, summarise

    def row(i, **kw):
        base = dict(id=f"s{i}", category="simple", lang="en", query="q", extracted_origin="a",
                    extracted_destination="b", fare_origin="a", fare_destination="b", origin_pass=True,
                    destination_pass=True, extraction_pass=True, should_clarify=False, clarified=False,
                    in_scope=True, scope_pass=None, buddy_type="route", error=None, latency_s=1.0 + i,
                    llm_calls=4, prompt_tokens=800, completion_tokens=500, google_calls={"directions": 9},
                    resolution_pass=True)
        base.update(kw)
        return CaseResult(**base)

    rows = [row(1), row(2, resolution_pass=False), row(3, error="route: RateLimitError", extraction_pass=False),
            row(4, category="offtopic", in_scope=False, scope_pass=False, extraction_pass=None,
                resolution_pass=None, google_calls={"directions": 6})]
    doc = parse_baseline_md(render_markdown(rows, {"date": "2026-11-25", "model": "m", "limit": "none"}))
    want = summarise(rows)
    got = doc["summary"]
    for key in ("n", "errors", "resolution", "clarify", "scope", "google_totals", "extraction"):
        assert got[key] == want[key], key
    assert got["latency_s"] == {"mean": 3.5, "p50": 3.0, "p95": 5.0}
    assert got["cost_usd"]["google_per_query"] == want["cost_usd"]["google_per_query"]
    assert doc["meta"] == {**doc["meta"], "date": "2026-11-25", "model": "m", "limit": "none", "label": "baseline"}


# -- model comparison ---------------------------------------------------------------------------------------------

def _model_doc(model, **kw):
    return {"meta": {"date": "2026-11-27", "label": "planner", "model": model,
                     "cassette": {"mode": "replay", "path": "evals/cassettes/golden.json"}},
            "summary": _summary(**kw)}


MODELS = [
    _model_doc("openai/gpt-oss-120b", extr=(52, 52), errors=0, p50=3.1, llm=2.0, google=5.0, cost=0.079),
    _model_doc("llama-3.3-70b-versatile", extr=(49, 52), errors=1, p50=1.9, llm=2.1, google=5.2, cost=0.081),
    _model_doc("qwen/qwen3-32b", extr=(50, 52), errors=0, p50=2.4, llm=2.0, google=5.0, cost=0.079),
]


def test_render_models_has_one_column_per_model():
    md = render_models(MODELS)
    assert md.startswith("# Model comparison")
    assert "| Metric | openai/gpt-oss-120b | llama-3.3-70b-versatile | qwen/qwen3-32b |" in md
    assert "|---|---|---|---|" in md
    assert _row(md, "Extraction accuracy") == "| Extraction accuracy | 52/52 (100%) | 49/52 (94%) | 50/52 (96%) |"
    assert _row(md, "Errors") == "| Errors | 0/60 (0%) | 1/60 (2%) | 0/60 (0%) |"
    assert _row(md, "Latency p50") == "| Latency p50 | 3.10 s | 1.90 s | 2.40 s |"
    assert _row(md, "Google cost per query") == "| Google cost per query | $0.0790 | $0.0810 | $0.0790 |"
    # Same metrics as the before/after table.
    for label in [r[0] for r in RATES] + [n[0] for n in NUMBERS]:
        assert _row(md, label)


def test_render_models_missing_values_and_model():
    docs = json.loads(json.dumps(MODELS[:2]))
    docs[1]["summary"]["latency_s"]["p50"] = None
    del docs[1]["meta"]["model"]
    md = render_models(docs)
    assert "| Metric | openai/gpt-oss-120b | run 2 |" in md
    assert _row(md, "Latency p50") == "| Latency p50 | 3.10 s | n/a |"


def test_main_models_writes_the_table(tmp_path, capsys):
    paths = []
    for i, doc in enumerate(MODELS):
        p = tmp_path / f"m{i}.json"
        p.write_text(json.dumps(doc), encoding="utf-8")
        paths.append(str(p))
    out = tmp_path / "models.md"
    assert main(["--models", *paths, "--out", str(out)]) == 0
    assert "| Metric | openai/gpt-oss-120b |" in out.read_text(encoding="utf-8")
    assert "qwen/qwen3-32b" in capsys.readouterr().out


def test_main_models_default_out_is_models_md(monkeypatch, tmp_path):
    import evals.compare as compare

    monkeypatch.setattr(compare, "EVAL_DIR", tmp_path)
    p = tmp_path / "a.json"
    p.write_text(json.dumps(MODELS[0]), encoding="utf-8")
    assert main(["--models", str(p)]) == 0
    assert (tmp_path / "models.md").exists()


def test_main_models_missing_sidecar(tmp_path, capsys):
    assert main(["--models", str(tmp_path / "nope.json"), "--out", str(tmp_path / "m.md")]) == 2
    assert "nope.json" in capsys.readouterr().err
