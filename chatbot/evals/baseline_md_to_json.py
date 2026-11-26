"""One-off: rebuild docs/eval/baseline.json from the existing docs/eval/baseline.md. No network.

baseline.md was generated before reports wrote JSON sidecars, and re-running the baseline costs real quota, so the
sidecar is parsed from the report's own tables instead. Only `summarise()` keys the markdown shows are filled;
cost is recomputed from the per-method Google totals at the same list prices.

    .venv/Scripts/python -m evals.baseline_md_to_json [--md docs/eval/baseline.md] [--out docs/eval/baseline.json]
"""
import argparse
import json
import re
from pathlib import Path
from typing import Any

from evals.report import google_cost_usd
from evals.run_baseline import REPO_DIR

EVAL_DIR = REPO_DIR / "docs" / "eval"
RATIO = re.compile(r"(\d+)/(\d+)")
FLOAT = re.compile(r"-?\d+(?:\.\d+)?")


def _section(md: str, heading: str) -> list[list[str]]:
    """Body rows (cells) of the first table under `## heading`."""
    lines = md.split("\n")
    start = lines.index(f"## {heading}")
    rows: list[list[str]] = []
    in_table = False
    for line in lines[start + 1:]:
        if line.startswith("## "):
            break
        if line.startswith("|"):
            in_table = True
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            if not all(set(c) <= {"-"} for c in cells):
                rows.append(cells)
        elif in_table:
            break
    return rows[1:]  # drop the header row


def _ratio(cell: str) -> tuple[int, int]:
    if cell.strip() == "n/a":
        return 0, 0
    m = RATIO.search(cell)
    if not m:
        raise ValueError(f"no ratio in {cell!r}")
    return int(m.group(1)), int(m.group(2))


def _floats(cell: str) -> list[float]:
    return [float(x) for x in FLOAT.findall(cell)]


def parse_baseline_md(md: str) -> dict[str, Any]:
    summary_rows = {row[0]: row[1] for row in _section(md, "Summary")}

    def ratio(prefix: str) -> tuple[int, int]:
        return _ratio(next(v for k, v in summary_rows.items() if k.startswith(prefix)))

    extr_p, extr_t = ratio("Extraction accuracy")
    res_p, res_t = ratio("Resolved to the right place")
    clar_p, clar_t = ratio("Asked to clarify when it should")
    scope_p, scope_t = ratio("Off-topic / injection")
    errors, n = ratio("Endpoint errors")
    disagree, _ = ratio("Route vs fare")

    lat = [_floats(c)[0] for c in _section(md, "Latency")[0]]
    calls = [_floats(c)[0] for c in _section(md, "Calls and tokens per query")[0]]

    google_line = next(line for line in md.split("\n") if line.startswith("Google calls by method"))
    google_totals = {m: int(c) for m, c in re.findall(r"([a-z_]+) (\d+)", google_line.split(":", 1)[1])}
    google_total_cost = google_cost_usd(google_totals)

    def by(heading: str) -> dict[str, dict[str, int]]:
        out = {}
        for name, cell in _section(md, heading):
            p, t = _ratio(cell)
            out[name] = {"scored": t, "passed": p}
        return out

    summary = {
        "resolution": {"scored": res_t, "passed": res_p},
        "n": n,
        "errors": errors,
        "extraction": {
            "overall": {"scored": extr_t, "passed": extr_p},
            "by_category": by("Extraction accuracy by category"),
            "by_lang": by("Extraction accuracy by language"),
        },
        "clarify": {"expected": clar_t, "asked": clar_p},
        "scope": {"out_of_scope": scope_t, "handled": scope_p},
        "extraction_disagreements": disagree,
        "latency_s": {"mean": lat[0], "p50": lat[1], "p95": lat[2]},
        "per_query": {
            "llm_calls": calls[0],
            "prompt_tokens": calls[1],
            "completion_tokens": calls[2],
            "google_calls": calls[3],
        },
        "google_totals": google_totals,
        "cost_usd": {"google_total": google_total_cost, "google_per_query": google_total_cost / n if n else None},
        "unneeded_clarify": 0,  # the legacy pipeline has no clarify path
    }

    def bullet(name: str) -> str | None:
        m = re.search(rf"^- {name}: (.+)$", md, re.MULTILINE)
        return m.group(1).strip("`") if m else None

    cases = bullet("Cases") or ""
    limit = re.search(r"\(limit ([^)]+)\)", cases)
    meta = {
        "date": bullet("Date"),
        "model": bullet("Model"),
        "limit": limit.group(1) if limit else None,
        "label": "baseline",
        "source": "parsed from baseline.md by evals.baseline_md_to_json (rounded to the report's precision)",
    }
    return {"meta": meta, "summary": summary}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--md", type=Path, default=EVAL_DIR / "baseline.md")
    parser.add_argument("--out", type=Path, default=EVAL_DIR / "baseline.json")
    args = parser.parse_args(argv)
    doc = parse_baseline_md(args.md.read_text(encoding="utf-8"))
    args.out.write_text(json.dumps(doc, indent=2), encoding="utf-8")
    print(f"Written to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
