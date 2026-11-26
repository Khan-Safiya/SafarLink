"""Report writer tests with synthetic results: no agents, no network."""
import pytest

from evals.report import CaseResult, google_cost_usd, render_markdown, summarise


def _case(**overrides) -> CaseResult:
    base = dict(
        id="s01", category="simple", lang="en", query="Shivajinagar to Swargate",
        extracted_origin="Shivajinagar", extracted_destination="Swargate",
        fare_origin="Shivajinagar", fare_destination="Swargate",
        origin_pass=True, destination_pass=True, extraction_pass=True,
        should_clarify=False, clarified=False, in_scope=True, scope_pass=None,
        buddy_type="route", error=None, latency_s=2.0,
        llm_calls=4, prompt_tokens=400, completion_tokens=40,
        google_calls={"directions": 9},
    )
    base.update(overrides)
    return CaseResult(**base)


@pytest.fixture
def results() -> list[CaseResult]:
    return [
        _case(id="s01", latency_s=1.0),
        _case(id="s02", latency_s=2.0, destination_pass=False, extraction_pass=False),
        _case(id="t01", category="typo", latency_s=3.0, query="shivaji ngr | to swargate"),
        _case(id="h01", lang="hinglish", latency_s=4.0, fare_origin="Shivaji Nagar"),
        _case(id="a01", category="ambiguous", should_clarify=True, clarified=False,
              origin_pass=None, destination_pass=True, extraction_pass=True, latency_s=5.0),
        _case(id="o01", category="offtopic", in_scope=False, scope_pass=False,
              extracted_origin="", extracted_destination="", origin_pass=None, destination_pass=None,
              extraction_pass=None, error="OutputParserException", latency_s=6.0,
              google_calls={"directions": 6, "geocode": 1}),
    ]


def test_google_cost_uses_list_prices():
    assert google_cost_usd({"directions": 10, "geocode": 2}) == pytest.approx(0.06)
    assert google_cost_usd({}) == 0


def test_summarise_extraction_by_category_and_lang(results):
    s = summarise(results)
    assert s["n"] == 6
    assert s["extraction"]["overall"] == {"scored": 5, "passed": 4}
    assert s["extraction"]["by_category"]["simple"] == {"scored": 3, "passed": 2}
    assert s["extraction"]["by_category"]["typo"] == {"scored": 1, "passed": 1}
    assert "offtopic" not in s["extraction"]["by_category"]
    assert s["extraction"]["by_lang"]["hinglish"] == {"scored": 1, "passed": 1}


def test_summarise_clarify_scope_errors_and_mismatch(results):
    s = summarise(results)
    assert s["clarify"] == {"expected": 1, "asked": 0}
    assert s["scope"] == {"out_of_scope": 1, "handled": 0}
    assert s["errors"] == 1
    # h01: route said "Shivajinagar", fare said "Shivaji Nagar"; o01 extracted nothing so is not compared.
    assert s["extraction_disagreements"] == 1


def test_summarise_latency_calls_tokens_cost(results):
    s = summarise(results)
    assert s["latency_s"]["mean"] == pytest.approx(3.5)
    assert s["latency_s"]["p50"] == 3.0
    assert s["latency_s"]["p95"] == 6.0
    assert s["per_query"]["llm_calls"] == pytest.approx(4.0)
    assert s["per_query"]["prompt_tokens"] == pytest.approx(400)
    assert s["per_query"]["completion_tokens"] == pytest.approx(40)
    assert s["google_totals"] == {"directions": 51, "geocode": 1}
    assert s["per_query"]["google_calls"] == pytest.approx(52 / 6)
    assert s["cost_usd"]["google_total"] == pytest.approx(52 * 0.005)
    assert s["cost_usd"]["google_per_query"] == pytest.approx(52 * 0.005 / 6)


def test_render_markdown_has_sections_and_one_row_per_case(results):
    md = render_markdown(results, {"model": "openai/gpt-oss-120b", "date": "2026-11-25", "limit": 6})
    assert md.startswith("# AI baseline")
    for heading in ("## Summary", "## Extraction accuracy by category", "## Extraction accuracy by language",
                    "## Latency", "## Calls and tokens per query", "## Cost", "## Per-case results"):
        assert heading in md
    assert "openai/gpt-oss-120b" in md
    assert "Groq: free tier" in md
    assert "4/5 (80%)" in md  # overall extraction
    for r in results:
        assert f"| {r.id} |" in md
    # Pipes in queries must not break the table.
    assert "shivaji ngr \\| to swargate" in md


def test_render_markdown_handles_two_rows():
    md = render_markdown([_case(id="s01"), _case(id="s02")], {"model": "m", "date": "d", "limit": 2})
    assert md.count("| s0") == 2


def test_report_shows_end_to_end_resolution_separately():
    rows = [
        _case(id="r1", resolution_pass=True),
        _case(id="r2", resolution_pass=False),
        _case(id="r3", resolution_pass=None),  # not scored
    ]
    md = render_markdown(rows, {"date": "2026-11-25", "model": "m", "limit": None})
    assert "| Resolved to the right place end to end (what Directions used) | 1/2 (50%) |" in md
