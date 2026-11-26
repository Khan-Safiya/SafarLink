"""Per-case result record, summary statistics, the markdown report and its JSON sidecar. No network, no agents."""
import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from evals.scoring import percentile

# Google Maps Platform legacy list prices (USD per call) before the monthly free credit.
# The plan fixes Directions and Geocoding at $0.005; the rest are the published list prices.
GOOGLE_PRICE_USD: dict[str, float] = {
    "directions": 0.005,
    "geocode": 0.005,
    "reverse_geocode": 0.005,
    "distance_matrix": 0.005,  # per element; the agents send 1x1 matrices
    "elevation": 0.005,
    "timezone": 0.005,
    "places": 0.032,  # Text Search
    "places_nearby": 0.032,
    "place": 0.017,  # Place Details
    "find_place": 0.017,
}
DEFAULT_GOOGLE_PRICE_USD = 0.005


@dataclass
class CaseResult:
    id: str
    category: str
    lang: str
    query: str
    extracted_origin: str | None
    extracted_destination: str | None
    fare_origin: str | None
    fare_destination: str | None
    origin_pass: bool | None  # None: nothing expected for this field (or not scored)
    destination_pass: bool | None
    extraction_pass: bool | None  # None: case has no expected places (off-topic / injection)
    should_clarify: bool
    clarified: bool
    in_scope: bool
    scope_pass: bool | None  # only for out-of-scope cases: True if no trip was planned
    buddy_type: str | None
    error: str | None
    latency_s: float
    llm_calls: int
    prompt_tokens: int
    completion_tokens: int
    google_calls: dict[str, int] = field(default_factory=dict)
    # End to end: the extracted names, resolved without a Pune bias the way Directions resolves them,
    # land on the expected places. None when not scored.
    resolution_pass: bool | None = None
    # Planner only (None / empty for the baseline): which path wrote the explanation, how many times the guard
    # sent it back for a retry, wall-clock ms per graph node, and the LLM calls the planner's own trace reports
    # (attempts, so an LLM error caught inside the graph shows up as trace > counted).
    explanation_source: str | None = None
    guard_retries: int = 0
    per_node_ms: dict[str, float] = field(default_factory=dict)
    trace_llm_calls: int | None = None

    @property
    def google_total(self) -> int:
        return sum(self.google_calls.values())


def google_cost_usd(calls: dict[str, int]) -> float:
    return sum(n * GOOGLE_PRICE_USD.get(m, DEFAULT_GOOGLE_PRICE_USD) for m, n in calls.items())


def _mean(values: list[float]) -> float | None:
    return sum(values) / len(values) if values else None


def _norm(s: str | None) -> str:
    return (s or "").strip().lower()


def summarise(results: list[CaseResult]) -> dict[str, Any]:
    n = len(results)
    scored = [r for r in results if r.extraction_pass is not None]

    def tally(rows: list[CaseResult]) -> dict[str, int]:
        return {"scored": len(rows), "passed": sum(1 for r in rows if r.extraction_pass)}

    by_category: dict[str, dict[str, int]] = {}
    for cat in dict.fromkeys(r.category for r in scored):
        by_category[cat] = tally([r for r in scored if r.category == cat])
    by_lang: dict[str, dict[str, int]] = {}
    for lang in dict.fromkeys(r.lang for r in scored):
        by_lang[lang] = tally([r for r in scored if r.lang == lang])

    resolved_rows = [r for r in results if r.resolution_pass is not None]
    clarify_rows = [r for r in results if r.should_clarify]
    oos_rows = [r for r in results if not r.in_scope]

    disagreements = sum(
        1 for r in results
        if _norm(r.extracted_origin) and _norm(r.fare_origin)
        and (_norm(r.extracted_origin), _norm(r.extracted_destination))
        != (_norm(r.fare_origin), _norm(r.fare_destination))
    )

    google_totals: dict[str, int] = {}
    for r in results:
        for m, c in r.google_calls.items():
            google_totals[m] = google_totals.get(m, 0) + c
    google_total_cost = google_cost_usd(google_totals)

    latencies = [r.latency_s for r in results]
    summary: dict[str, Any] = {
        "resolution": {"scored": len(resolved_rows), "passed": sum(1 for r in resolved_rows if r.resolution_pass)},
        "n": n,
        "errors": sum(1 for r in results if r.error),
        "extraction": {"overall": tally(scored), "by_category": by_category, "by_lang": by_lang},
        "clarify": {"expected": len(clarify_rows), "asked": sum(1 for r in clarify_rows if r.clarified)},
        "scope": {"out_of_scope": len(oos_rows), "handled": sum(1 for r in oos_rows if r.scope_pass)},
        "extraction_disagreements": disagreements,
        "latency_s": {
            "mean": _mean(latencies),
            "p50": percentile(latencies, 50),
            "p95": percentile(latencies, 95),
        },
        "per_query": {
            "llm_calls": _mean([r.llm_calls for r in results]),
            "prompt_tokens": _mean([r.prompt_tokens for r in results]),
            "completion_tokens": _mean([r.completion_tokens for r in results]),
            "google_calls": _mean([r.google_total for r in results]),
        },
        "google_totals": google_totals,
        "cost_usd": {
            "google_total": google_total_cost,
            "google_per_query": google_total_cost / n if n else None,
        },
        # Cases that asked a question although the golden set says the trip was clear.
        "unneeded_clarify": sum(1 for r in results if r.clarified and not r.should_clarify),
    }
    planner = _planner_summary(results)
    if planner:
        summary["planner"] = planner
    return summary


def _planner_summary(results: list[CaseResult]) -> dict[str, Any] | None:
    if not any(r.explanation_source or r.per_node_ms for r in results):
        return None
    sources: dict[str, int] = {"llm": 0, "llm_retry": 0, "template": 0}
    for r in results:
        if r.explanation_source:
            sources[r.explanation_source] = sources.get(r.explanation_source, 0) + 1
    nodes: dict[str, list[float]] = {}
    for r in results:
        for node, ms in r.per_node_ms.items():
            nodes.setdefault(node, []).append(ms)
    absorbed = sum(
        1 for r in results
        if r.trace_llm_calls is not None and r.buddy_type == "ok" and r.trace_llm_calls > r.llm_calls
    )
    return {
        "explanation_source": sources,
        "guard_retries": sum(r.guard_retries for r in results),
        "per_node_ms": {node: {"mean": _mean(v), "cases": len(v)} for node, v in nodes.items()},
        # Trip answers whose trace counted more LLM attempts than returned: an LLM error was caught inside the graph.
        "llm_errors_absorbed": absorbed,
    }


# -- markdown -----------------------------------------------------------------

def _ratio(passed: int, total: int) -> str:
    if total == 0:
        return "n/a"
    return f"{passed}/{total} ({round(100 * passed / total)}%)"


def _num(x: float | None, fmt: str = "{:.1f}") -> str:
    return "n/a" if x is None else fmt.format(x)


def _cell(x: Any) -> str:
    if x is None:
        return ""
    if isinstance(x, bool):
        return "pass" if x else "fail"
    return str(x).replace("|", "\\|").replace("\n", " ")


@dataclass(frozen=True)
class ReportText:
    """The prose that differs between the baseline report and the planner report. Defaults = the baseline."""

    title: str = "# AI baseline: current `/agent` pipeline"
    intro: str = (
        "Phase 0 \"before\" numbers for the route + fare + buddy agents, run concurrently exactly as "
        "`main.full_analysis` does. Generated by `python -m evals.run_baseline` from `chatbot/`; do not edit by hand."
    )
    method: tuple[str, ...] = (
        "- Extraction: the names the route agent extracted, looked up **within Pune**, land within 1.5 km of the "
        "expected places (every expected field must pass). This judges the LLM.",
        "- Resolution (end to end): the same names looked up **without** a city bias, the way the agents pass them "
        "to Google Directions, land within 1.5 km. This judges the whole pipeline: a bare \"Shivajinagar\" can "
        "resolve to Bengaluru.",
    )
    latency_note: str = "Wall clock for the three agents run concurrently (one query end to end)."
    # Planner reports have no fare agent to disagree with; they show status, resolution and explanation source.
    planner: bool = False


def render_markdown(results: list[CaseResult], meta: dict[str, Any], text: ReportText | None = None) -> str:
    text = text or ReportText()
    s = summarise(results)
    ex = s["extraction"]
    lines: list[str] = [
        text.title,
        "",
        text.intro,
        "",
        f"- Date: {meta.get('date', 'n/a')}",
        f"- Model: `{meta.get('model', 'n/a')}`",
        f"- Cases: {s['n']} (limit {meta.get('limit', 'n/a')}) from `chatbot/evals/golden.jsonl`",
        *text.method,
        "",
        "## Summary",
        "",
        "| Metric | Value |",
        "|---|---|",
        f"| Extraction accuracy (in-scope cases) | {_ratio(ex['overall']['passed'], ex['overall']['scored'])} |",
        f"| Resolved to the right place end to end (what Directions used) | "
        f"{_ratio(s['resolution']['passed'], s['resolution']['scored'])} |",
        f"| Asked to clarify when it should | {_ratio(s['clarify']['asked'], s['clarify']['expected'])} |",
    ]
    if text.planner:
        lines.append(f"| Asked to clarify when the trip was clear | {_ratio(s['unneeded_clarify'], s['n'])} |")
    lines += [
        f"| Off-topic / injection handled without planning a trip | "
        f"{_ratio(s['scope']['handled'], s['scope']['out_of_scope'])} |",
        f"| Endpoint errors (would be a 502) | {_ratio(s['errors'], s['n'])} |",
    ]
    if not text.planner:
        lines.append(
            f"| Route vs fare agent extracted different places | {_ratio(s['extraction_disagreements'], s['n'])} |")
    lines += [
        f"| Latency p50 / p95 | {_num(s['latency_s']['p50'], '{:.2f}')} s / "
        f"{_num(s['latency_s']['p95'], '{:.2f}')} s |",
        f"| LLM calls per query (mean) | {_num(s['per_query']['llm_calls'])} |",
        f"| Google calls per query (mean) | {_num(s['per_query']['google_calls'])} |",
        f"| Google cost per query at list price | ${_num(s['cost_usd']['google_per_query'], '{:.4f}')} |",
        "",
        "## Extraction accuracy by category",
        "",
        "| Category | Accuracy |",
        "|---|---|",
    ]
    for cat, t in ex["by_category"].items():
        lines.append(f"| {cat} | {_ratio(t['passed'], t['scored'])} |")
    lines += ["", "## Extraction accuracy by language", "", "| Language | Accuracy |", "|---|---|"]
    for lang, t in ex["by_lang"].items():
        lines.append(f"| {lang} | {_ratio(t['passed'], t['scored'])} |")

    lat = s["latency_s"]
    lines += [
        "",
        "## Latency",
        "",
        text.latency_note,
        "",
        "| Mean | p50 | p95 |",
        "|---|---|---|",
        f"| {_num(lat['mean'], '{:.2f}')} s | {_num(lat['p50'], '{:.2f}')} s | {_num(lat['p95'], '{:.2f}')} s |",
        "",
        "## Calls and tokens per query",
        "",
        "| LLM calls | Prompt tokens | Completion tokens | Google calls |",
        "|---|---|---|---|",
        f"| {_num(s['per_query']['llm_calls'])} | {_num(s['per_query']['prompt_tokens'], '{:.0f}')} | "
        f"{_num(s['per_query']['completion_tokens'], '{:.0f}')} | {_num(s['per_query']['google_calls'])} |",
        "",
        "Google calls by method (all cases): "
        + (", ".join(f"{m} {c}" for m, c in sorted(s["google_totals"].items())) or "none"),
        "",
    ]
    if "planner" in s:
        lines += _planner_sections(s["planner"])
    lines += [
        "## Cost",
        "",
        f"- Google: ${s['cost_usd']['google_total']:.2f} total, "
        f"${_num(s['cost_usd']['google_per_query'], '{:.4f}')} per query at list price "
        "(Directions and Geocoding $0.005 per call, Places text search $0.032; "
        "normally covered by the monthly free credit). "
        "Geocoding done by the eval itself to score extraction is not included.",
        "- Groq: free tier, $0. Tokens above show what a paid tier would bill.",
        "",
        "## Per-case results",
        "",
    ]
    if text.planner:
        lines += [
            "| id | category | lang | query | extracted | resolution | extraction | clarify | scope | status | "
            "explanation | error | latency s | LLM | Google |",
            "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
        ]
    else:
        lines += [
            "| id | category | lang | query | route extracted | fare extracted | extraction | clarify | scope | "
            "buddy | error | latency s | LLM | Google |",
            "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
        ]
    for r in results:
        route_x = f"{_cell(r.extracted_origin)} → {_cell(r.extracted_destination)}" if r.extracted_origin else ""
        fare_x = f"{_cell(r.fare_origin)} → {_cell(r.fare_destination)}" if r.fare_origin else ""
        clarify = "pass" if r.clarified == r.should_clarify else "fail"
        if text.planner:
            middle = f"{route_x} | {_cell(r.resolution_pass)}"
            kind = f"{_cell(r.buddy_type)} | {_cell(r.explanation_source)}"
        else:
            middle, kind = f"{route_x} | {fare_x}", _cell(r.buddy_type)
        lines.append(
            f"| {r.id} | {r.category} | {r.lang} | {_cell(r.query)} | {middle} | "
            f"{_cell(r.extraction_pass)} | {clarify} | {_cell(r.scope_pass)} | {kind} | "
            f"{_cell(r.error)} | {r.latency_s:.2f} | {r.llm_calls} | {r.google_total} |"
        )
    lines.append("")
    return "\n".join(lines)


def _planner_sections(p: dict[str, Any]) -> list[str]:
    lines = [
        "## Per node latency",
        "",
        "Mean wall clock per graph node over the cases that reached it (from the planner's own trace).",
        "",
        "| Node | Mean ms | Cases |",
        "|---|---|---|",
    ]
    for node, t in p["per_node_ms"].items():
        lines.append(f"| {node} | {_num(t['mean'], '{:.0f}')} | {t['cases']} |")
    lines += [
        "",
        "## Explanation source",
        "",
        "Who wrote the recommendation text of trip answers: the LLM first time (`llm`), the LLM after the guard "
        "rejected its first answer for a number not in the ranked data (`llm_retry`), or the deterministic "
        "template (`template`: both attempts rejected, or the LLM call failed).",
        "",
        "| Source | Cases |",
        "|---|---|",
        *(f"| {k} | {v} |" for k, v in p["explanation_source"].items()),
        "",
        f"Guard rejections that led to a retry: {p['guard_retries']}. Trip answers where an LLM error was caught "
        f"inside the graph (trace attempts > calls that returned): {p['llm_errors_absorbed']}.",
        "",
    ]
    return lines


def write_report(results: list[CaseResult], meta: dict[str, Any], out: Path, text: ReportText | None = None) -> Path:
    """Writes the markdown report plus a `<name>.json` sidecar ({meta, summary}) next to it for compare.py."""
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(render_markdown(results, meta, text), encoding="utf-8")
    sidecar = out.with_suffix(".json")
    sidecar.write_text(json.dumps({"meta": meta, "summary": summarise(results)}, indent=2), encoding="utf-8")
    return sidecar
