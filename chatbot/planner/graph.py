"""The trip planner as one LangGraph workflow.

    parse ─▶ resolve_places ─▶ fetch_candidates ─▶ enrich ─▶ rank ─▶ explain (+ guard) ─▶ END
      │            └─(clarify)─▶ END
      ├─(places)─▶ places_answer ─▶ END
      └─(off_topic)─▶ refuse ─▶ END
"""
from __future__ import annotations

import logging
import time
from typing import Any, Iterator

from langgraph.graph import END, START, StateGraph

from planner.nodes.enrich import make_enrich
from planner.nodes.explain import make_explain
from planner.nodes.fetch import make_fetch
from planner.nodes.parse import make_parse
from planner.nodes.rank import rank
from planner.nodes.resolve import make_resolve
from planner.runtime import Ports
from planner.state import PlannerState

logger = logging.getLogger("safarlink.planner")

REFUSAL = (
    "I can help with travel in Pune: routes, fares, shared autos and car pools. "
    "Try something like 'Kothrud to Hinjewadi, cheapest'."
)


def _after_parse(state: PlannerState) -> str:
    return {"trip": "resolve_places", "places": "places_answer"}.get(state["request"].intent, "refuse")


def _after_resolve(state: PlannerState) -> str:
    return END if state.get("clarify") else "fetch_candidates"


def build_graph(ports: Ports) -> Any:
    def places_answer(state: PlannerState) -> dict:
        start = time.perf_counter()
        answer = ports.places_agent(state["query"])
        # The ReAct agent's own LLM/tool calls aren't counted per call here; it is reported as one step.
        return {"answer": answer, "trace": [_entry("places_answer", start, llm=1)]}

    def refuse(state: PlannerState) -> dict:
        return {"answer": REFUSAL, "trace": [_entry("refuse", time.perf_counter())]}

    g = StateGraph(PlannerState)
    g.add_node("parse", make_parse(ports.llm))
    g.add_node("resolve_places", make_resolve(ports.maps))
    g.add_node("fetch_candidates", make_fetch(ports.maps, ports.cache))
    g.add_node("enrich", make_enrich(ports.weather))
    g.add_node("rank", rank)
    g.add_node("explain", make_explain(ports.llm))
    g.add_node("places_answer", places_answer)
    g.add_node("refuse", refuse)

    g.add_edge(START, "parse")
    g.add_conditional_edges("parse", _after_parse, ["resolve_places", "places_answer", "refuse"])
    g.add_conditional_edges("resolve_places", _after_resolve, ["fetch_candidates", END])
    g.add_edge("fetch_candidates", "enrich")
    g.add_edge("enrich", "rank")
    g.add_edge("rank", "explain")
    g.add_edge("explain", END)
    g.add_edge("places_answer", END)
    g.add_edge("refuse", END)
    return g.compile()


def _entry(node: str, start: float, llm: int = 0, google: int = 0) -> dict:
    ms = round((time.perf_counter() - start) * 1000, 1)
    return {"node": node, "ms": ms, "llm_calls": llm, "google_calls": google}


def status_of(state: PlannerState) -> str:
    intent = state["request"].intent
    if intent == "off_topic":
        return "refused"
    if intent == "places":
        return "places"
    return "clarify" if state.get("clarify") else "ok"


_compiled: dict[int, Any] = {}

PROGRESS_LABELS = {
    "parse": "Understanding your trip",
    "resolve_places": "Finding the places",
    "fetch_candidates": "Fetching routes",
    "enrich": "Checking fares and weather",
    "rank": "Comparing options",
    "explain": "Writing a recommendation",
    "places_answer": "Answering",
    "refuse": "Answering",
}


def _graph(ports: Ports) -> Any:
    graph = _compiled.get(id(ports))
    if graph is None:
        graph = _compiled[id(ports)] = build_graph(ports)
    return graph


def _finish(state: PlannerState) -> PlannerState:
    state["status"] = status_of(state)
    state.setdefault("modes_unavailable", [])
    return state


def plan(query: str, ports: Ports) -> PlannerState:
    """Runs the planner for one query. Exceptions from `parse` propagate (the API turns them into a 502)."""
    return _finish(_graph(ports).invoke({"query": query, "trace": []}))


def stream_plan(query: str, ports: Ports) -> Iterator[tuple[str, dict]]:
    """The same run as `plan`, yielding ("progress", {node, label, ms}) as each node finishes, then exactly one
    ("result", state) or, if a node raised, one ("error", {detail}) and nothing after it."""
    final: PlannerState | None = None
    try:
        for mode, chunk in _graph(ports).stream({"query": query, "trace": []}, stream_mode=["updates", "values"]):
            if mode == "values":
                final = chunk
                continue
            for node, update in chunk.items():
                for entry in (update or {}).get("trace", []):
                    yield "progress", {"node": node, "label": PROGRESS_LABELS.get(node, node), "ms": entry["ms"]}
    except Exception as exc:  # the stream must end cleanly; the detail mirrors the API's 502 body
        logger.exception("Planner stream failed")
        name = type(exc).__name__
        yield "error", {"detail": f"Upstream service error: {name}", "type": name}
        return
    yield "result", _finish(dict(final or {}))
