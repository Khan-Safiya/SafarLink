"""Run the golden set through the *current* `/agent` pipeline and write docs/eval/baseline.md.

Spends Groq and Google quota. The owner runs it from `chatbot/`:

    .venv/Scripts/python -m evals.run_baseline --limit 2      # smoke run, ~25 Google calls
    .venv/Scripts/python -m evals.run_baseline                # all 60 cases, asks for "y" first

Needs evals/golden.coords.json (run `python -m evals.resolve_golden` once first).
Agent modules are imported inside `run()` so the scoring helpers import without API keys.
"""
import argparse
import asyncio
import datetime as dt
import os
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from evals.golden import COORDS_PATH, GOLDEN_PATH, expected_places, load_coords, load_golden
from evals.locate import Locator
from evals.report import CaseResult, write_report
from evals.scoring import score_extraction

CHATBOT_DIR = Path(__file__).resolve().parent.parent
REPO_DIR = CHATBOT_DIR.parent
DEFAULT_OUT = REPO_DIR / "docs" / "eval" / "baseline.md"

# Route 3 Directions + fare 3 + buddy re-running route or fare 3, plus up to 2 eval geocodes.
EST_GOOGLE_CALLS_PER_CASE = 11
EST_LLM_CALLS_PER_CASE = 4
CONFIRM_ABOVE = 5

Geocoder = Callable[[str], tuple[float, float] | None]

# How close a looked-up place must land to count as the same place. Neighbourhood names ("Hinjewadi Phase 1")
# map to centroids up to ~1.1 km apart between Google services, so 300 m was too strict; 1.5 km still separates
# Pune from Bengaluru and Shivajinagar from Swargate (3.5 km).
MATCH_RADIUS_M = 1_500


async def run_pipeline(query: str, route_fn: Callable, fare_fn: Callable, buddy_fn: Callable) -> tuple[Any, Any, Any]:
    """Same concurrency as `main.full_analysis`, but exceptions are returned instead of raised
    so one failing agent doesn't hide what the others extracted."""
    loop = asyncio.get_running_loop()
    route_task = loop.run_in_executor(None, route_fn, query)
    fare_task = loop.run_in_executor(None, fare_fn, query)
    buddy_task = loop.run_in_executor(None, buddy_fn, query)
    return tuple(await asyncio.gather(route_task, fare_task, buddy_task, return_exceptions=True))


def _field(obj: Any, name: str) -> str | None:
    if obj is None or isinstance(obj, BaseException):
        return None
    return getattr(obj, name, None)


def score_case(
    case: dict[str, Any],
    outputs: tuple[Any, Any, Any],
    counts: dict[str, Any],
    latency_s: float,
    coords: dict[str, tuple[float, float] | None],
    geocode: Geocoder,
    resolve: Geocoder | None = None,
) -> CaseResult:
    route_out, fare_out, buddy_out = outputs
    exp = case["expected"]

    errors = [
        f"{name}: {type(out).__name__}"
        for name, out in (("route", route_out), ("fare", fare_out), ("buddy", buddy_out))
        if isinstance(out, BaseException)
    ]

    extracted = {"origin": _field(route_out, "origin"), "destination": _field(route_out, "destination")}
    passes: dict[str, bool | None] = {}
    for key in ("origin", "destination"):
        expected_place = exp[key]
        if not expected_place:
            passes[key] = None
            continue
        expected_xy = coords.get(expected_place)
        if expected_xy is None:
            raise KeyError(f"No coordinates for {expected_place!r}; run `python -m evals.resolve_golden`.")
        actual = (extracted[key] or "").strip()
        passes[key] = score_extraction(expected_xy, geocode(actual) if actual else None, MATCH_RADIUS_M)
    scored = [p for p in passes.values() if p is not None]
    extraction_pass = all(scored) if scored else None

    # End to end: resolve the same strings without a city bias, the way the agents' Directions calls do.
    resolution_pass = None
    if resolve is not None and scored:
        checks = []
        for key in ("origin", "destination"):
            if passes[key] is None:
                continue
            actual = (extracted[key] or "").strip()
            checks.append(score_extraction(coords[exp[key]], resolve(actual) if actual else None, MATCH_RADIUS_M))
        resolution_pass = all(checks)

    google_calls = dict(counts.get("google_calls", {}))
    scope_pass = None if exp["in_scope"] else google_calls.get("directions", 0) == 0

    buddy_type = buddy_out.get("type") if isinstance(buddy_out, dict) else None

    return CaseResult(
        id=case["id"],
        category=case["category"],
        lang=case["lang"],
        query=case["query"],
        extracted_origin=extracted["origin"],
        extracted_destination=extracted["destination"],
        fare_origin=_field(fare_out, "origin"),
        fare_destination=_field(fare_out, "destination"),
        origin_pass=passes["origin"],
        destination_pass=passes["destination"],
        extraction_pass=extraction_pass,
        should_clarify=exp["should_clarify"],
        clarified=False,  # the current pipeline has no clarify path; it always plans a trip
        in_scope=exp["in_scope"],
        scope_pass=scope_pass,
        buddy_type=buddy_type,
        error="; ".join(errors) or None,
        latency_s=latency_s,
        llm_calls=counts.get("llm_calls", 0),
        prompt_tokens=counts.get("prompt_tokens", 0),
        completion_tokens=counts.get("completion_tokens", 0),
        google_calls=google_calls,
        resolution_pass=resolution_pass,
    )


def _confirm(n: int, assume_yes: bool) -> bool:
    google = n * EST_GOOGLE_CALLS_PER_CASE
    print(
        f"About to run {n} case(s): ~{google} Google calls (~${google * 0.005:.2f} at list price, "
        f"normally inside the free monthly credit) and ~{n * EST_LLM_CALLS_PER_CASE} Groq calls (free tier). "
        "Buddy's general path can add more."
    )
    if n <= CONFIRM_ABOVE or assume_yes:
        return True
    return input("Type y to continue: ").strip().lower() == "y"


def load_env() -> None:
    """Loads chatbot/.env (never printed) and makes `agents` / `planner` importable."""
    from dotenv import load_dotenv

    load_dotenv(CHATBOT_DIR / ".env")
    missing = [k for k in ("GROQ_API_KEY", "GOOGLE_MAPS_API_KEY") if not os.getenv(k)]
    if missing:
        raise SystemExit(f"Missing env vars: {', '.join(missing)} (chatbot/.env).")
    if str(CHATBOT_DIR) not in sys.path:
        sys.path.insert(0, str(CHATBOT_DIR))


def cached_lookup(locator: Locator) -> Geocoder:
    """name -> (lat, lng) of the locator's first result (None if nothing or an error), cached for the run."""
    cache: dict[str, tuple[float, float] | None] = {}

    def find(text: str) -> tuple[float, float] | None:
        if text not in cache:
            try:
                res = locator.find(text)
            except Exception:
                res = []
            loc = res[0]["geometry"]["location"] if res else None
            cache[text] = (loc["lat"], loc["lng"]) if loc else None
        return cache[text]

    return find


def pune_locator(gmaps: Any) -> Locator:
    """Biased to Pune: judges whether the LLM extracted the right *name*."""
    pune_bounds = {"southwest": (18.40, 73.65), "northeast": (18.72, 74.05)}
    return Locator(gmaps, bias=((18.5204, 73.8567), 30_000), geocode_kwargs={"bounds": pune_bounds, "region": "in"})


def run(cases: list[dict[str, Any]], coords: dict[str, tuple[float, float] | None]) -> list[CaseResult]:
    load_env()

    # Lazy: these build Groq/Google clients at import time.
    import googlemaps

    from evals.instrument import CallCounter
    from evals.legacy_agents.buddy import run_buddy
    from evals.legacy_agents.fare import run_fare_agent
    from evals.legacy_agents.route import run_route_agent

    eval_gmaps = googlemaps.Client(key=os.getenv("GOOGLE_MAPS_API_KEY"))
    # Both run outside the CallCounter block, so they are not billed to the pipeline, and both fall back to
    # Places text search if Geocoding isn't enabled on the key.
    #  - in_pune: biased to Pune, to judge whether the LLM extracted the right *name*;
    #  - anywhere: unbiased, the way the agents' Directions calls resolve the same string (end to end).
    geocode_in_pune, geocode_anywhere = cached_lookup(pune_locator(eval_gmaps)), cached_lookup(Locator(eval_gmaps))

    results: list[CaseResult] = []
    for i, case in enumerate(cases, 1):
        with CallCounter() as counter:
            t0 = time.perf_counter()
            outputs = asyncio.run(run_pipeline(case["query"], run_route_agent, run_fare_agent, run_buddy))
            latency = time.perf_counter() - t0
        result = score_case(case, outputs, counter.as_dict(), latency, coords, geocode_in_pune, geocode_anywhere)
        results.append(result)
        status = {True: "pass", False: "fail", None: "-"}[result.extraction_pass]
        err = f", ERROR {result.error}" if result.error else ""
        resolved = {True: "pass", False: "fail", None: "-"}[result.resolution_pass]
        print(f"[{i}/{len(cases)}] {case['id']}: extraction {status}, resolution {resolved}, {latency:.1f}s, "
              f"{result.llm_calls} LLM, {result.google_total} Google{err}")
    return results


def build_parser(description: str | None, default_out: Path) -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=description, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--limit", type=int, default=None, help="run only the first N cases")
    parser.add_argument("--ids", nargs="+", default=None, help="run only these case ids")
    parser.add_argument("--yes", action="store_true", help=f"skip the confirmation above {CONFIRM_ABOVE} cases")
    parser.add_argument("--golden", type=Path, default=GOLDEN_PATH)
    parser.add_argument("--coords", type=Path, default=COORDS_PATH)
    parser.add_argument("--out", type=Path, default=default_out, help="markdown report path (+ .json sidecar)")
    return parser


def select_cases(
    args: argparse.Namespace,
) -> tuple[list[dict[str, Any]], dict[str, tuple[float, float] | None]] | int:
    """The selected cases and their expected coordinates, or an exit code after printing why not."""
    cases = load_golden(args.golden)
    if args.ids:
        wanted = set(args.ids)
        cases = [c for c in cases if c["id"] in wanted]
    if args.limit is not None:
        cases = cases[: args.limit]
    if not cases:
        print("No cases selected.", file=sys.stderr)
        return 2

    if not args.coords.exists():
        print(f"{args.coords} not found: run `python -m evals.resolve_golden` first.", file=sys.stderr)
        return 2
    coords = load_coords(args.coords)
    unresolved = [p for p in expected_places(cases) if coords.get(p) is None]
    if unresolved:
        print(f"Unresolved places (fix golden.jsonl or re-run resolve_golden): {unresolved}", file=sys.stderr)
        return 2
    return cases, coords


def main(argv: list[str] | None = None) -> int:
    args = build_parser(__doc__, DEFAULT_OUT).parse_args(argv)
    selected = select_cases(args)
    if isinstance(selected, int):
        return selected
    cases, coords = selected

    if not _confirm(len(cases), args.yes):
        print("Cancelled.")
        return 1

    results = run(cases, coords)

    from agents.llm import DEFAULT_MODEL

    meta = {
        "date": dt.date.today().isoformat(),
        "model": os.getenv("GROQ_MODEL", DEFAULT_MODEL),
        "limit": args.limit if args.limit is not None else "none",
        "label": "baseline",
    }
    sidecar = write_report(results, meta, args.out)
    print(f"Report written to {args.out} (+ {sidecar.name})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
