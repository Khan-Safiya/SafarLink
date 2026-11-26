"""Runtime wiring that can be checked without network calls."""
from planner.runtime import GroqLLM


def test_the_planner_llm_uses_low_reasoning_effort_by_default(monkeypatch):
    # Parse took ~6 s at the default effort; low effort is the cheap latency fix (measured by the eval).
    monkeypatch.delenv("PLANNER_REASONING_EFFORT", raising=False)
    assert GroqLLM()._llm.reasoning_effort == "low"


def test_reasoning_effort_can_be_overridden(monkeypatch):
    monkeypatch.setenv("PLANNER_REASONING_EFFORT", "medium")
    assert GroqLLM()._llm.reasoning_effort == "medium"
