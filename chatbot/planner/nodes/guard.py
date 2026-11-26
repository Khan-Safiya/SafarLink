"""Numbers-and-modes guard: an explanation may only use figures and modes present in the ranked options."""
from __future__ import annotations

import re

from planner.state import RankedOption

KM_TOLERANCE = 0.1
METRE_TOLERANCE = 50

_NUM = r"\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?"
# A number with an optional rupee prefix and an optional unit suffix. With a prefix the number may follow it
# directly ("Rs.10", "INR10"); without one it must not be glued to a word or a decimal point ("A1").
_NUMBER_RE = re.compile(
    rf"(?:(?P<pre>₹|\brs\.?|\binr)\s*|(?<![\w.]))(?P<num>{_NUM})(?![\d])\s*"
    r"(?P<unit>%|minutes?\b|mins?\b|kilomet(?:re|er)s?\b|kms?\b|met(?:re|er)s?\b|m\b|rupees?\b|rs\b|inr\b)?",
    re.IGNORECASE,
)
_MODE_RE = re.compile(r"\b(bus(?:es)?|metros?|autos?|cabs?|rickshaws?|taxis?|trains?)\b", re.IGNORECASE)
_MODE_WORDS = {"bus": "bus", "metro": "metro", "auto": "auto", "cab": "auto", "rickshaw": "auto", "taxi": "auto",
               "train": "metro"}


def _allowed(ranked: list[RankedOption]) -> dict[str, list[float]]:
    out: dict[str, list[float]] = {}
    for opt in ranked:
        for reason in opt.reasons:
            key, _, value = reason.partition("=")
            try:
                out.setdefault(key, []).append(float(value))
            except ValueError:
                continue
    return out


def _mode_key(word: str) -> str:
    w = word.lower()
    if w.endswith("es") and w[:-2] in _MODE_WORDS:
        return w[:-2]
    if w.endswith("s") and w[:-1] in _MODE_WORDS:
        return w[:-1]
    return w


def _check_number(pre: str | None, raw: str, unit: str | None, allowed: dict[str, list[float]]) -> str:
    value = float(raw.replace(",", ""))
    u = (unit or "").lower()
    if pre or u.startswith("rupee") or u in {"rs", "inr"}:
        if round(value) not in {round(v) for v in allowed.get("fare_inr", [])}:
            return f"₹{raw} is not a fare of any option"
    elif u.startswith("min"):
        if round(value) not in {round(v) for v in allowed.get("duration_min", [])}:
            return f"{raw} min is not the duration of any option"
    elif u.startswith("k"):
        if not any(abs(value - v) <= KM_TOLERANCE + 1e-9 for v in allowed.get("distance_km", [])):
            return f"{raw} km is not the distance of any option"
    elif u.startswith("m"):
        if not any(abs(value - v) <= METRE_TOLERANCE for v in allowed.get("walk_m", [])):
            return f"{raw} m is not the walking distance of any option"
    else:  # bare numbers and percentages: must match some figure in the reasons exactly
        if not any(value == v for vs in allowed.values() for v in vs):
            return f"{raw}{'%' if u == '%' else ''} does not appear in the options"
    return ""


def guard(text: str, ranked: list[RankedOption]) -> tuple[bool, str]:
    if not text or not text.strip():
        return False, "explanation is empty"

    allowed = _allowed(ranked)
    for m in _NUMBER_RE.finditer(text):
        problem = _check_number(m.group("pre"), m.group("num"), m.group("unit"), allowed)
        if problem:
            return False, problem

    modes = {opt.candidate.mode for opt in ranked}
    for m in _MODE_RE.finditer(text):
        word = m.group(1)
        mode = _MODE_WORDS[_mode_key(word)]
        if mode not in modes:
            return False, f'"{word}" is not one of the options ({", ".join(sorted(modes)) or "none"})'
    return True, ""
