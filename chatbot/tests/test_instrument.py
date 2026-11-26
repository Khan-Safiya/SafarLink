"""CallCounter tests against dummy classes: no Groq, no Google, no network."""
import threading
from types import SimpleNamespace

import pytest

from evals.instrument import CallCounter


class FakeLLM:
    def __init__(self, usage=None, usage_metadata=None):
        self.usage = usage
        self.usage_metadata = usage_metadata

    def _result(self):
        message = SimpleNamespace(usage_metadata=self.usage_metadata)
        llm_output = {"token_usage": self.usage} if self.usage is not None else None
        return SimpleNamespace(llm_output=llm_output, generations=[SimpleNamespace(message=message)])

    def _generate(self, messages, stop=None, run_manager=None, **kwargs):
        return self._result()

    # Like ChatGroq, the async path does not go through _generate.
    async def _agenerate(self, messages, stop=None, run_manager=None, **kwargs):
        return self._result()


class FakeMaps:
    def directions(self, origin, destination, **kwargs):
        return [{"origin": origin, "destination": destination}]

    def geocode(self, address, **kwargs):
        return [{"address": address}]

    def places(self, query=None, **kwargs):
        return {"results": []}


def _counter():
    return CallCounter(llm_cls=FakeLLM, maps_cls=FakeMaps, maps_methods=("directions", "geocode", "places"))


def test_counts_llm_calls_and_tokens_from_llm_output():
    llm = FakeLLM(usage={"prompt_tokens": 100, "completion_tokens": 20, "total_tokens": 120})
    with _counter() as c:
        llm._generate(["hi"])
        llm._generate(["again"])
    assert c.llm_calls == 2
    assert c.prompt_tokens == 200
    assert c.completion_tokens == 40


def test_falls_back_to_usage_metadata_when_llm_output_missing():
    llm = FakeLLM(usage=None, usage_metadata={"input_tokens": 7, "output_tokens": 3})
    with _counter() as c:
        llm._generate(["hi"])
    assert (c.llm_calls, c.prompt_tokens, c.completion_tokens) == (1, 7, 3)


def test_counts_async_llm_calls():
    import asyncio

    llm = FakeLLM(usage={"prompt_tokens": 5, "completion_tokens": 1})
    with _counter() as c:
        asyncio.run(llm._agenerate(["hi"]))
    assert c.llm_calls == 1
    assert c.prompt_tokens == 5


def test_counts_google_calls_per_method_and_returns_results():
    maps = FakeMaps()
    with _counter() as c:
        assert maps.directions("A", "B", mode="transit") == [{"origin": "A", "destination": "B"}]
        maps.directions("A", "B")
        maps.geocode("Swargate")
    assert c.google_calls == {"directions": 2, "geocode": 1}
    assert c.google_total == 3


def test_counts_failed_google_calls_too():
    class Boom(FakeMaps):
        def directions(self, origin, destination, **kwargs):
            raise RuntimeError("quota")

    with CallCounter(llm_cls=FakeLLM, maps_cls=Boom, maps_methods=("directions",)) as c:
        with pytest.raises(RuntimeError):
            Boom().directions("A", "B")
    assert c.google_calls == {"directions": 1}


def test_restores_originals_on_exit_even_after_error():
    orig_generate = FakeLLM._generate
    orig_directions = FakeMaps.directions
    with pytest.raises(ValueError):
        with _counter():
            assert FakeLLM._generate is not orig_generate
            raise ValueError("boom")
    assert FakeLLM._generate is orig_generate
    assert FakeMaps.directions is orig_directions


def test_calls_outside_block_are_not_counted():
    llm = FakeLLM(usage={"prompt_tokens": 1, "completion_tokens": 1})
    maps = FakeMaps()
    with _counter() as c:
        llm._generate(["in"])
    llm._generate(["out"])
    maps.geocode("out")
    assert c.llm_calls == 1
    assert c.google_calls == {}


def test_thread_safe_counting():
    llm = FakeLLM(usage={"prompt_tokens": 1, "completion_tokens": 1})
    maps = FakeMaps()

    def work():
        for _ in range(200):
            llm._generate(["x"])
            maps.directions("A", "B")

    with _counter() as c:
        threads = [threading.Thread(target=work) for _ in range(3)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
    assert c.llm_calls == 600
    assert c.prompt_tokens == 600
    assert c.google_calls == {"directions": 600}


def test_as_dict():
    llm = FakeLLM(usage={"prompt_tokens": 10, "completion_tokens": 2})
    with _counter() as c:
        llm._generate(["x"])
        FakeMaps().places(query="cafe")
    assert c.as_dict() == {
        "llm_calls": 1,
        "prompt_tokens": 10,
        "completion_tokens": 2,
        "google_calls": {"places": 1},
        "google_total": 1,
    }


def test_missing_method_on_target_is_skipped():
    with CallCounter(llm_cls=FakeLLM, maps_cls=FakeMaps, maps_methods=("directions", "not_a_method")) as c:
        FakeMaps().directions("A", "B")
    assert c.google_calls == {"directions": 1}
    assert not hasattr(FakeMaps, "not_a_method")
