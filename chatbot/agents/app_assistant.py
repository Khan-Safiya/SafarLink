"""SafarLink app assistant (`POST /app-assistant`).

Answers from SafarLink's own docs with `[n]` citations; the retrieval, prompt and guard live in `assistant/`
(see `assistant/answer.py` for the rules). This wrapper keeps the endpoint's original keys `answer` and
`topic_allowed`, and adds `sources: [{n, title, path, heading}]`.

The Groq client is built on first use, not at import, so importing this module needs no network or keys.
"""
from __future__ import annotations

from typing import TYPE_CHECKING

from assistant.answer import answer

if TYPE_CHECKING:
    from planner.ports import LLM

_default_llm: LLM | None = None


def _llm() -> LLM:
    global _default_llm
    if _default_llm is None:
        from planner.runtime import GroqLLM

        _default_llm = GroqLLM()
    return _default_llm


def run_app_assistant(query: str, llm: LLM | None = None) -> dict:
    """Returns `{answer: str, topic_allowed: bool, sources: [{n, title, path, heading}]}`."""
    return answer(query, llm or _llm())
