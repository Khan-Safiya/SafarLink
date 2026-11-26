"""Load the golden set and its resolved coordinates. No network."""
import json
from pathlib import Path
from typing import Any

EVALS_DIR = Path(__file__).resolve().parent
GOLDEN_PATH = EVALS_DIR / "golden.jsonl"
COORDS_PATH = EVALS_DIR / "golden.coords.json"


def load_golden(path: Path = GOLDEN_PATH) -> list[dict[str, Any]]:
    with Path(path).open(encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def expected_places(cases: list[dict[str, Any]]) -> list[str]:
    """Unique non-null expected origin/destination strings, in first-seen order."""
    seen: dict[str, None] = {}
    for c in cases:
        for key in ("origin", "destination"):
            place = c["expected"][key]
            if place:
                seen.setdefault(place, None)
    return list(seen)


def load_coords(path: Path = COORDS_PATH) -> dict[str, tuple[float, float] | None]:
    """{place string: (lat, lng) or None if the resolver found nothing}."""
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    out: dict[str, tuple[float, float] | None] = {}
    for place, info in data["places"].items():
        out[place] = (info["lat"], info["lng"]) if info else None
    return out
