"""Explain the recommendation in plain English: one LLM call, guarded, one retry, then a template."""
from __future__ import annotations

import time
from typing import Callable

from planner.nodes.guard import guard
from planner.nodes.rank import duration_min, format_fare
from planner.ports import LLM
from planner.state import Explanation, PlannerState, RankedOption

NO_OPTIONS = "Sorry, I couldn't find a bus, metro or auto route between these places."

RULES = (
    "Rules:\n"
    "- Use only these numbers. Do not compute, round differently or invent any other figure.\n"
    "- At most 2 sentences.\n"
    "- Plain English, no emoji.\n"
    "- Recommend the RECOMMENDED option.\n"
)


def _pick(ranked: list[RankedOption], label: str) -> RankedOption | None:
    return next((r for r in ranked if label in r.labels), None)


def _shown(ranked: list[RankedOption]) -> list[tuple[str, RankedOption]]:
    recommended = _pick(ranked, "recommended") or ranked[0]
    shown = [("RECOMMENDED", recommended)]
    for title, label in (("CHEAPEST", "cheapest"), ("FASTEST", "fastest")):
        opt = _pick(ranked, label)
        if opt is not None and all(opt is not o for _, o in shown):
            shown.append((title, opt))
    return shown


def build_prompt(ranked: list[RankedOption]) -> str:
    lines = ["Explain this trip recommendation to a rider in Pune.", ""]
    for title, opt in _shown(ranked):
        lines.append(f"{title}: " + ", ".join(opt.reasons))
    return "\n".join(lines) + "\n\n" + RULES


def template(ranked: list[RankedOption]) -> str:
    rec = _pick(ranked, "recommended") or ranked[0]
    c = rec.candidate
    label = next((x for x in ("cheapest", "fastest", "best_value") if x in rec.labels), "recommended")
    fare = c.fare_inr if c.fare_inr is not None else (c.api_fare_inr or 0.0)
    return f"Take the {c.mode}: about {duration_min(c)} min for ₹{format_fare(fare)}. It's the {label} option."


def make_explain(llm: LLM) -> Callable[[PlannerState], dict]:
    def explain(state: PlannerState) -> dict:
        start = time.perf_counter()
        ranked = state.get("ranked") or []
        calls = 0
        text, source = "", "template"

        if not ranked:
            text = NO_OPTIONS
        else:
            prompt = build_prompt(ranked)
            for attempt, src in enumerate(("llm", "llm_retry")):
                calls += 1
                try:
                    candidate = llm.structured(Explanation, prompt).text.strip()
                except Exception:
                    break
                ok, why = guard(candidate, ranked)
                if ok:
                    text, source = candidate, src
                    break
                if attempt == 0:
                    prompt += f"\nYour previous answer was rejected: {why}. Fix it and follow the rules exactly.\n"
            if source == "template":
                text = template(ranked)

        ms = round((time.perf_counter() - start) * 1000, 3)
        return {
            "explanation": text,
            "explanation_source": source,
            "trace": [{"node": "explain", "ms": ms, "llm_calls": calls, "google_calls": 0}],
        }

    return explain
