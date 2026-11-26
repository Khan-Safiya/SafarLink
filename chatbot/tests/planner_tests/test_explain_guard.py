import pytest

from planner.nodes.explain import make_explain
from planner.nodes.guard import guard
from planner.state import Candidate, RankedOption
from tests.planner_tests.fakes import FakeLLM


def option(mode, fare, minutes, labels, km="3.2", walk=650, score=0.0):
    c = Candidate(mode=mode, alternative=0, distance_m=int(float(km) * 1000), duration_s=minutes * 60,
                  start_address="A", end_address="B", walking_m=walk, fare_inr=fare)
    reasons = [f"mode={mode}", f"fare_inr={fare}", f"duration_min={minutes}", f"distance_km={km}",
               f"walk_m={walk}"] + [f"label={x}" for x in labels]
    return RankedOption(candidate=c, score=score, labels=labels, reasons=reasons)


METRO = option("metro", 28, 41, ["recommended", "cheapest", "best_value"])
AUTO = option("auto", 120, 18, ["fastest"], km="5.0", walk=0, score=0.6)
BUS = option("bus", 15, 55, [], km="6.1", walk=300, score=0.9)
RANKED = [METRO, AUTO]


# ── guard ─────────────────────────────────────────────────────────────────────

def test_guard_accepts_faithful_text():
    assert guard("Take the metro: ₹28 and 41 minutes, with a 650 m walk.", RANKED) == (True, "")


def test_guard_rejects_made_up_fare():
    ok, why = guard("The metro costs ₹10.", RANKED)
    assert not ok and "10" in why


@pytest.mark.parametrize("text", ["The metro costs Rs.10.", "The metro costs Rs10.", "The metro costs INR10.",
                                  "The metro costs inr 10.", "The metro costs 10 rupees."])
def test_guard_catches_made_up_fares_in_every_rupee_spelling(text):
    ok, why = guard(text, RANKED)
    assert not ok, text


def test_guard_still_accepts_real_fares_in_those_spellings():
    fare = next(r for r in RANKED[0].reasons if r.startswith("fare_inr=")).split("=")[1]
    for text in (f"Take the metro for Rs.{fare}.", f"Take the metro for INR{fare}."):
        assert guard(text, RANKED)[0], text


def test_guard_rejects_wrong_minutes():
    ok, why = guard("The metro takes 15 min.", RANKED)
    assert not ok and "15" in why


def test_guard_rejects_train_without_metro():
    ok, why = guard("Take the train.", [AUTO, BUS])
    assert not ok and "train" in why


def test_guard_rejects_mode_not_offered():
    ok, why = guard("Take the bus, it's only ₹28.", RANKED)
    assert not ok and "bus" in why


def test_guard_accepts_metro_when_offered_and_train_as_metro():
    assert guard("Take the metro.", RANKED) == (True, "")
    assert guard("Take the train.", RANKED) == (True, "")


def test_guard_cab_and_rickshaw_count_as_auto():
    assert guard("A cab or auto-rickshaw takes 18 min for ₹120.", RANKED) == (True, "")


def test_guard_decimal_km_within_tolerance():
    assert guard("It's 3.2 km.", RANKED) == (True, "")
    assert guard("It's 3.25 km.", RANKED)[0] is True
    assert guard("It's 3.5 km.", RANKED)[0] is False


def test_guard_metres_within_fifty():
    assert guard("Walk 680 m.", RANKED)[0] is True
    assert guard("Walk 800 metres.", RANKED)[0] is False


def test_guard_rupee_spellings_percent_and_bare_numbers():
    assert guard("It's 28 rupees.", RANKED)[0] is True
    assert guard("It's Rs 120.", RANKED)[0] is True
    assert guard("It's 40% cheaper.", RANKED)[0] is False
    assert guard("Option 7 is best.", RANKED)[0] is False


def test_guard_rounds_minutes():
    assert guard("About 41.4 minutes.", RANKED)[0] is True


def test_guard_rejects_empty_text():
    assert guard("   ", RANKED)[0] is False


# ── explain ───────────────────────────────────────────────────────────────────

GOOD = {"text": "Take the metro: about 41 min for ₹28. The auto is faster at 18 min but costs ₹120."}
BAD_FARE = {"text": "Take the metro for ₹10."}
BAD_TIME = {"text": "Take the metro, it takes 15 min."}


def test_explain_uses_llm_when_guard_accepts():
    llm = FakeLLM({"Explanation": [GOOD]})
    out = make_explain(llm)({"ranked": [METRO, AUTO, BUS]})
    assert out["explanation"] == GOOD["text"]
    assert out["explanation_source"] == "llm"
    assert out["trace"][0]["node"] == "explain" and out["trace"][0]["llm_calls"] == 1


def test_explain_prompt_lists_only_recommended_cheapest_fastest_reasons():
    llm = FakeLLM({"Explanation": [GOOD]})
    make_explain(llm)({"ranked": [METRO, AUTO, BUS]})
    prompt = llm.calls[0][1]
    assert "fare_inr=28" in prompt and "fare_inr=120" in prompt
    assert "mode=bus" not in prompt and "fare_inr=15" not in prompt
    assert "only these numbers" in prompt.lower()


def test_explain_retries_once_with_the_rejection_reason():
    llm = FakeLLM({"Explanation": [BAD_FARE, GOOD]})
    out = make_explain(llm)({"ranked": RANKED})
    assert out["explanation_source"] == "llm_retry"
    assert out["explanation"] == GOOD["text"]
    assert len(llm.calls) == 2
    first, second = llm.calls[0][1], llm.calls[1][1]
    assert second.startswith(first) and "10" in second[len(first):]


def test_explain_falls_back_to_template_after_two_bad_texts():
    llm = FakeLLM({"Explanation": [BAD_FARE, BAD_TIME, GOOD]})
    out = make_explain(llm)({"ranked": RANKED})
    assert len(llm.calls) == 2  # never more than 2 LLM calls
    assert out["explanation_source"] == "template"
    assert out["explanation"] == "Take the metro: about 41 min for ₹28. It's the cheapest option."
    assert out["trace"][0]["llm_calls"] == 2
    assert guard(out["explanation"], RANKED) == (True, "")


@pytest.mark.parametrize("queue", [[RuntimeError("groq down")], [BAD_FARE, RuntimeError("groq down")]])
def test_explain_llm_exception_falls_back_to_template(queue):
    llm = FakeLLM({"Explanation": queue})
    out = make_explain(llm)({"ranked": RANKED})
    assert out["explanation_source"] == "template"
    assert len(llm.calls) == len(queue)


def test_template_label_defaults_to_recommended():
    solo = option("bus", 22.5, 35, ["recommended"])
    out = make_explain(FakeLLM({"Explanation": [RuntimeError("x")]}))({"ranked": [solo]})
    assert out["explanation"] == "Take the bus: about 35 min for ₹22.5. It's the recommended option."


def test_explain_with_no_options_uses_fixed_sentence_without_llm():
    llm = FakeLLM()
    out = make_explain(llm)({"ranked": []})
    assert out["explanation_source"] == "template"
    assert out["explanation"]
    assert llm.calls == []
    assert out["trace"][0]["llm_calls"] == 0
