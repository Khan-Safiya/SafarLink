"""Count Groq LLM calls/tokens and Google Maps calls without touching product code.

    with CallCounter() as c:
        run_route_agent("Shivajinagar to Swargate")
    c.as_dict()  # {"llm_calls": 1, "prompt_tokens": ..., "google_calls": {"directions": 3}, ...}

The patch is applied to the *classes* (`langchain_groq.ChatGroq`, `googlemaps.Client`), so it
covers instances the agents created at import time. It is process-global while the block is
open: run one counted case at a time. Counting is thread-safe because `/agent` runs its three
agents in a thread pool.
"""
import functools
import threading
from collections.abc import Iterable
from typing import Any

_MISSING = object()
# Every googlemaps.Client method the agents or tools.py can reach. Missing names are skipped.
DEFAULT_MAPS_METHODS: tuple[str, ...] = (
    "directions",
    "geocode",
    "reverse_geocode",
    "places",
    "places_nearby",
    "place",
    "find_place",
    "distance_matrix",
    "elevation",
    "timezone",
)


def _usage_from_result(result: Any) -> tuple[int, int]:
    """(prompt_tokens, completion_tokens) from a ChatResult; Groq puts them in llm_output.token_usage."""
    llm_output = getattr(result, "llm_output", None) or {}
    usage = llm_output.get("token_usage") or {}
    if usage:
        return int(usage.get("prompt_tokens") or 0), int(usage.get("completion_tokens") or 0)
    prompt = completion = 0
    for gen in getattr(result, "generations", None) or []:
        meta = getattr(getattr(gen, "message", None), "usage_metadata", None) or {}
        prompt += int(meta.get("input_tokens") or 0)
        completion += int(meta.get("output_tokens") or 0)
    return prompt, completion


class CallCounter:
    def __init__(
        self,
        llm_cls: type | None = None,
        maps_cls: type | None = None,
        maps_methods: Iterable[str] = DEFAULT_MAPS_METHODS,
    ) -> None:
        self._llm_cls = llm_cls
        self._maps_cls = maps_cls
        self._maps_methods = tuple(maps_methods)
        self._lock = threading.Lock()
        self._originals: list[tuple[type, str, Any]] = []
        self.llm_calls = 0
        self.prompt_tokens = 0
        self.completion_tokens = 0
        self.google_calls: dict[str, int] = {}

    @property
    def google_total(self) -> int:
        return sum(self.google_calls.values())

    def as_dict(self) -> dict[str, Any]:
        return {
            "llm_calls": self.llm_calls,
            "prompt_tokens": self.prompt_tokens,
            "completion_tokens": self.completion_tokens,
            "google_calls": dict(self.google_calls),
            "google_total": self.google_total,
        }

    # -- recording -----------------------------------------------------------

    def _record_llm(self, result: Any) -> None:
        prompt, completion = _usage_from_result(result)
        with self._lock:
            self.llm_calls += 1
            self.prompt_tokens += prompt
            self.completion_tokens += completion

    def _record_google(self, method: str) -> None:
        with self._lock:
            self.google_calls[method] = self.google_calls.get(method, 0) + 1

    # -- patching ------------------------------------------------------------

    def _patch(self, cls: type, name: str, replacement: Any) -> None:
        # _MISSING means the attribute was inherited: restore by deleting our override.
        self._originals.append((cls, name, cls.__dict__.get(name, _MISSING)))
        setattr(cls, name, replacement)

    def _patch_llm(self, cls: type) -> None:
        counter = self
        orig_generate = cls._generate

        @functools.wraps(orig_generate)
        def _generate(self_llm, *args, **kwargs):
            result = orig_generate(self_llm, *args, **kwargs)
            counter._record_llm(result)
            return result

        self._patch(cls, "_generate", _generate)

        orig_agenerate = getattr(cls, "_agenerate", None)
        if orig_agenerate is not None:
            @functools.wraps(orig_agenerate)
            async def _agenerate(self_llm, *args, **kwargs):
                result = await orig_agenerate(self_llm, *args, **kwargs)
                counter._record_llm(result)
                return result

            self._patch(cls, "_agenerate", _agenerate)

    def _patch_maps(self, cls: type) -> None:
        counter = self
        for name in self._maps_methods:
            orig = getattr(cls, name, None)
            if orig is None:
                continue

            def make(method_name: str, original: Any):
                @functools.wraps(original)
                def wrapper(self_client, *args, **kwargs):
                    # Count before calling: a failed request still spent quota (or tried to).
                    counter._record_google(method_name)
                    return original(self_client, *args, **kwargs)

                return wrapper

            self._patch(cls, name, make(name, orig))

    def __enter__(self) -> "CallCounter":
        llm_cls = self._llm_cls
        if llm_cls is None:
            from langchain_groq import ChatGroq

            llm_cls = ChatGroq
        maps_cls = self._maps_cls
        if maps_cls is None:
            import googlemaps

            maps_cls = googlemaps.Client
        try:
            self._patch_llm(llm_cls)
            self._patch_maps(maps_cls)
        except Exception:
            self._restore()
            raise
        return self

    def _restore(self) -> None:
        while self._originals:
            cls, name, original = self._originals.pop()
            if original is _MISSING:
                delattr(cls, name)
            else:
                setattr(cls, name, original)

    def __exit__(self, exc_type, exc, tb) -> None:
        self._restore()
