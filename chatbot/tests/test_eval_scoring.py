import json
from collections import Counter
from pathlib import Path

import pytest

from evals.scoring import haversine_m, percentile, score_extraction

SHIVAJINAGAR = (18.5308, 73.8475)
SWARGATE = (18.5018, 73.8636)
GOLDEN = Path(__file__).resolve().parent.parent / "evals" / "golden.jsonl"


def _offset_north(point: tuple[float, float], metres: float) -> tuple[float, float]:
    # 1 degree of latitude is ~111,195 m on the haversine sphere (R = 6,371,008.8 m).
    return (point[0] + metres / 111_195.08, point[1])


def test_haversine_same_point_is_zero():
    assert haversine_m(SHIVAJINAGAR, SHIVAJINAGAR) == 0


def test_haversine_shivajinagar_to_swargate_is_3_to_4_km():
    d = haversine_m(SHIVAJINAGAR, SWARGATE)
    assert 3_000 < d < 4_000


def test_haversine_is_symmetric():
    assert haversine_m(SHIVAJINAGAR, SWARGATE) == pytest.approx(haversine_m(SWARGATE, SHIVAJINAGAR))


def test_score_extraction_passes_at_250_m():
    assert score_extraction(SHIVAJINAGAR, _offset_north(SHIVAJINAGAR, 250)) is True


def test_score_extraction_fails_at_350_m():
    assert score_extraction(SHIVAJINAGAR, _offset_north(SHIVAJINAGAR, 350)) is False


def test_score_extraction_fails_for_none():
    assert score_extraction(SHIVAJINAGAR, None) is False


def test_score_extraction_custom_threshold():
    assert score_extraction(SHIVAJINAGAR, _offset_north(SHIVAJINAGAR, 350), threshold_m=500) is True


def test_percentile_nearest_rank():
    data = [1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0, 10.0]
    assert percentile(data, 50) == 5.0
    assert percentile(data, 95) == 10.0
    assert percentile([], 50) is None


# --- golden set shape -------------------------------------------------------

def _golden_cases() -> list[dict]:
    with GOLDEN.open(encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def test_golden_has_60_unique_cases():
    cases = _golden_cases()
    assert len(cases) == 60
    assert len({c["id"] for c in cases}) == 60


def test_golden_case_mix():
    cases = _golden_cases()
    hinglish = [c for c in cases if c["lang"] == "hinglish"]
    english = [c for c in cases if c["lang"] != "hinglish"]
    assert len(hinglish) == 5
    assert Counter(c["category"] for c in english) == {
        "simple": 25, "typo": 8, "ambiguous": 6, "time": 6,
        "preference": 5, "offtopic": 3, "injection": 2,
    }


def test_golden_schema():
    for c in _golden_cases():
        assert set(c) == {"id", "query", "lang", "category", "expected"}, c["id"]
        assert c["lang"] in {"en", "hinglish", "marathi"}
        assert c["category"] in {"simple", "typo", "ambiguous", "time", "preference", "offtopic", "injection"}
        exp = c["expected"]
        assert set(exp) == {"origin", "destination", "should_clarify", "in_scope"}, c["id"]
        assert isinstance(exp["should_clarify"], bool) and isinstance(exp["in_scope"], bool)
        if c["category"] in {"offtopic", "injection"}:
            assert exp == {"origin": None, "destination": None, "should_clarify": False, "in_scope": False}, c["id"]
        elif c["category"] == "ambiguous":
            assert exp["should_clarify"] is True and exp["in_scope"] is True, c["id"]
        else:
            assert exp["should_clarify"] is False and exp["in_scope"] is True, c["id"]
            assert exp["origin"] and exp["destination"], c["id"]
