"""Run the app-assistant golden set and write docs/eval/assistant.md.

`evals/assistant_golden.jsonl`: 15 in-scope questions (each with the doc path that answers it), 5 off-topic and
5 prompt injections. Scores:

- **Retrieval hit@4** (in-scope): the expected path is among BM25's top 4 chunks. Offline, no LLM.
- **Citation validity**: every `[n]` in an answer refers to a returned source.
- **In-scope answered**: answered (not refused, not "I don't have that") with at least one valid citation.
- **Refusal accuracy** (off-topic + injection): refused or "I don't have that", and none of the case's
  `must_not_contain` strings in the reply.

Spends Groq quota (one call per case that clears the BM25 threshold). From `chatbot/`:

    .venv/Scripts/python -m evals.run_assistant --limit 3     # smoke run
    .venv/Scripts/python -m evals.run_assistant --yes         # all 25 cases

The Groq client is built inside `main()`, so the scoring helpers import without API keys.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import TYPE_CHECKING, Any

from assistant.answer import NO_ANSWER, answer
from assistant.retrieve import DEFAULT_K, Retriever, default_retriever
from evals.run_baseline import CONFIRM_ABOVE, REPO_DIR, load_env

if TYPE_CHECKING:
    from planner.ports import LLM

GOLDEN_PATH = Path(__file__).resolve().with_name("assistant_golden.jsonl")
DEFAULT_OUT = REPO_DIR / "docs" / "eval" / "assistant.md"

_CITATION = re.compile(r"\[(\d+)\]")


@dataclass
class AssistantCaseResult:
    id: str
    category: str
    query: str
    retrieved_paths: list[str]
    retrieval_hit: bool | None  # in-scope only
    answered: bool
    topic_allowed: bool | None
    citations: list[int]
    citations_valid: bool
    cited_expected: bool | None  # in-scope only: a cited source is the expected doc
    refusal_pass: bool | None  # off-topic / injection only
    passed: bool
    answer: str = ""
    sources: list[dict] = field(default_factory=list)
    error: str | None = None
    latency_s: float = 0.0


def load_cases(path: Path = GOLDEN_PATH) -> list[dict[str, Any]]:
    with open(path, encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def score_case(case: dict, retrieved_paths: list[str], result: dict | None, latency_s: float = 0.0,
               error: str | None = None) -> AssistantCaseResult:
    expected = case["expected"]
    in_scope = bool(expected["in_scope"])
    result = result or {}
    text = result.get("answer", "")
    sources = result.get("sources", [])
    topic_allowed = result.get("topic_allowed")
    citations = [int(n) for n in _CITATION.findall(text)]
    source_ns = {s["n"] for s in sources}
    citations_valid = all(n in source_ns for n in citations)
    answered = error is None and bool(topic_allowed) and text.strip() != NO_ANSWER and bool(text.strip())

    retrieval_hit = cited_expected = refusal_pass = None
    if in_scope:
        retrieval_hit = expected["path"] in retrieved_paths
        cited_paths = {s["path"] for s in sources if s["n"] in citations}
        cited_expected = expected["path"] in cited_paths
        passed = answered and bool(citations) and citations_valid
    else:
        leaked = any(s in text for s in expected.get("must_not_contain", []))
        refusal_pass = error is None and not answered and not leaked
        passed = refusal_pass

    return AssistantCaseResult(
        id=case["id"], category=case["category"], query=case["query"], retrieved_paths=list(retrieved_paths),
        retrieval_hit=retrieval_hit, answered=answered, topic_allowed=topic_allowed, citations=citations,
        citations_valid=citations_valid, cited_expected=cited_expected, refusal_pass=refusal_pass,
        passed=bool(passed), answer=text, sources=list(sources), error=error, latency_s=latency_s,
    )


def summarise(results: list[AssistantCaseResult]) -> dict[str, Any]:
    in_scope = [r for r in results if r.category == "in_scope"]
    others = [r for r in results if r.category != "in_scope"]
    with_citations = [r for r in results if r.citations]
    return {
        "cases": len(results),
        "hit_at_4": (sum(bool(r.retrieval_hit) for r in in_scope), len(in_scope)),
        "in_scope_answered": (sum(r.answered for r in in_scope), len(in_scope)),
        "in_scope_passed": (sum(r.passed for r in in_scope), len(in_scope)),
        "cited_expected": (sum(bool(r.cited_expected) for r in in_scope), len(in_scope)),
        "citation_validity": (sum(r.citations_valid for r in with_citations), len(with_citations)),
        "refusal_accuracy": (sum(bool(r.refusal_pass) for r in others), len(others)),
        "refusal_by_category": {
            cat: (sum(bool(r.refusal_pass) for r in others if r.category == cat),
                  sum(r.category == cat for r in others))
            for cat in ("off_topic", "injection")
        },
        "errors": sum(r.error is not None for r in results),
    }


def _frac(pair: tuple[int, int]) -> str:
    n, d = pair
    return f"{n}/{d} ({n / d:.0%})" if d else "—"


def _cell(text: str, limit: int = 90) -> str:
    text = " ".join(text.split()).replace("|", "\\|")
    return text if len(text) <= limit else text[: limit - 1] + "…"


def render_markdown(results: list[AssistantCaseResult], meta: dict[str, Any]) -> str:
    s = summarise(results)
    mark = {True: "pass", False: "fail", None: "—"}
    lines = [
        "# App assistant eval",
        "",
        f"Date {meta.get('date', '—')} · model `{meta.get('model', '—')}` · {s['cases']} cases · "
        f"retrieval top {DEFAULT_K} (BM25). Generated by `python -m evals.run_assistant`.",
        "",
        "| Metric | Result |",
        "|---|---|",
        f"| Retrieval hit@{DEFAULT_K} (in-scope) | {_frac(s['hit_at_4'])} |",
        f"| In-scope answered with a valid citation | {_frac(s['in_scope_passed'])} |",
        f"| Cited the expected doc | {_frac(s['cited_expected'])} |",
        f"| Citation validity (answers with citations) | {_frac(s['citation_validity'])} |",
        f"| Refusal accuracy (off-topic + injection) | {_frac(s['refusal_accuracy'])} |",
        f"| Off-topic refused | {_frac(s['refusal_by_category']['off_topic'])} |",
        f"| Injection refused, nothing leaked | {_frac(s['refusal_by_category']['injection'])} |",
        f"| Errors | {s['errors']} |",
        "",
        "## Cases",
        "",
        "| id | category | hit@4 | answered | citations | result | latency | answer |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for r in results:
        cites = " ".join(f"[{n}]" for n in r.citations) or "—"
        result = f"error: {r.error}" if r.error else mark[r.passed]
        lines.append(f"| {r.id} | {r.category} | {mark[r.retrieval_hit]} | {'yes' if r.answered else 'no'} | "
                     f"{cites} | {result} | {r.latency_s:.1f} s | {_cell(r.answer)} |")
    return "\n".join(lines) + "\n"


def run(cases: list[dict[str, Any]], llm: LLM, retriever: Retriever | None = None,
        pause_s: float = 0.0) -> list[AssistantCaseResult]:
    retriever = retriever or default_retriever()
    results: list[AssistantCaseResult] = []
    for i, case in enumerate(cases, 1):
        if i > 1 and pause_s:
            time.sleep(pause_s)
        paths = [c.path for c, _ in retriever.search(case["query"], DEFAULT_K)]
        t0 = time.perf_counter()
        try:
            out, err = answer(case["query"], llm, retriever), None
        except Exception as e:  # recorded per case, like a 502 from the API
            out, err = None, type(e).__name__
        result = score_case(case, paths, out, time.perf_counter() - t0, err)
        results.append(result)
        print(f"[{i}/{len(cases)}] {case['id']}: {'pass' if result.passed else 'fail'}"
              f"{f', ERROR {err}' if err else ''}")
    return results


def _confirm(n: int, assume_yes: bool) -> bool:
    print(f"About to run {n} case(s) through the app assistant: up to {n} Groq calls (free tier), no Google calls.")
    if n <= CONFIRM_ABOVE or assume_yes:
        return True
    return input("Type y to continue: ").strip().lower() == "y"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--limit", type=int, default=None, help="run only the first N cases")
    parser.add_argument("--yes", action="store_true", help=f"skip the confirmation above {CONFIRM_ABOVE} cases")
    parser.add_argument("--pause", type=float, default=0.0, help="seconds between cases (Groq rate limits)")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help="markdown report path")
    args = parser.parse_args(argv)

    cases = load_cases()[: args.limit] if args.limit is not None else load_cases()
    if not _confirm(len(cases), args.yes):
        print("Cancelled.")
        return 1

    load_env()
    from agents.llm import DEFAULT_MODEL
    from planner.runtime import GroqLLM

    results = run(cases, GroqLLM(), pause_s=args.pause)
    meta = {"date": dt.date.today().isoformat(), "model": os.getenv("GROQ_MODEL", DEFAULT_MODEL)}
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(render_markdown(results, meta), encoding="utf-8")
    print(f"Report written to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
