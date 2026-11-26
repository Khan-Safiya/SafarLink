"""Planner observability: Prometheus metrics for every run, and optional Langfuse traces of the LLM calls.

Metrics carry no PII: labels are only status, node name and error type. Langfuse is off unless
LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are set (plus LANGFUSE_HOST for self-hosting), and is
imported lazily so the package isn't needed otherwise.
"""
from __future__ import annotations

import logging
import os
from typing import Any

from prometheus_client import CollectorRegistry, Counter, Histogram, generate_latest

NODE_BUCKETS = (0.05, 0.1, 0.25, 0.5, 1, 2, 4, 8, 16)


class PlannerMetrics:
    def __init__(self) -> None:
        self.registry = CollectorRegistry()
        self.runs = Counter("planner_runs", "Planner runs by outcome", ["status"], registry=self.registry)
        self.node_seconds = Histogram("planner_node_seconds", "Wall clock per graph node", ["node"],
                                      buckets=NODE_BUCKETS, registry=self.registry)
        self.llm_calls = Counter("planner_llm_calls", "LLM calls by node", ["node"], registry=self.registry)
        self.google_calls = Counter("planner_google_calls", "Google Maps calls by node", ["node"],
                                    registry=self.registry)
        self.errors = Counter("planner_errors", "Planner runs that raised, by exception type", ["type"],
                              registry=self.registry)

    def exposition(self) -> bytes:
        return generate_latest(self.registry)


metrics = PlannerMetrics()
logger = logging.getLogger("safarlink.planner")


def record_error(type_name: str) -> None:
    """A failed run known only by its exception type (e.g. reported through the stream)."""
    metrics.runs.labels(status="error").inc()
    metrics.errors.labels(type=type_name).inc()


def record(outcome: Any) -> None:
    """Record one finished run: the final planner state, or the exception it raised."""
    if isinstance(outcome, BaseException):
        record_error(type(outcome).__name__)
        return
    metrics.runs.labels(status=outcome.get("status") or "unknown").inc()
    for entry in outcome.get("trace") or []:
        node = entry.get("node", "unknown")
        metrics.node_seconds.labels(node=node).observe(float(entry.get("ms", 0)) / 1000)
        if entry.get("llm_calls"):
            metrics.llm_calls.labels(node=node).inc(entry["llm_calls"])
        if entry.get("google_calls"):
            metrics.google_calls.labels(node=node).inc(entry["google_calls"])


_handler: Any = None
_DISABLED = object()  # Langfuse was configured but couldn't start: don't retry on every call


def _redact(*, data: Any, **_: Any) -> str:
    return "[redacted]"


def langfuse_callbacks() -> list[Any]:
    """LangChain callbacks that send LLM calls to Langfuse, or [] when it isn't configured or can't start.

    Prompts contain the rider's own words (sometimes an address), so inputs and outputs are masked unless
    LANGFUSE_CAPTURE_INPUT=true; timings, token counts and model names are still traced. A missing package
    or a broken config disables tracing with one warning instead of failing the LLM call.
    """
    global _handler
    if not (os.getenv("LANGFUSE_PUBLIC_KEY") and os.getenv("LANGFUSE_SECRET_KEY")):
        return []
    if _handler is _DISABLED:
        return []
    if _handler is None:
        try:
            from langfuse import Langfuse  # optional dependency
            from langfuse.langchain import CallbackHandler

            capture = os.getenv("LANGFUSE_CAPTURE_INPUT", "").lower() == "true"
            Langfuse(**({} if capture else {"mask": _redact}))  # configures the client the handler uses
            _handler = CallbackHandler()
        except Exception as exc:
            logger.warning("Langfuse tracing disabled: %s", exc)
            _handler = _DISABLED
            return []
    return [_handler]
