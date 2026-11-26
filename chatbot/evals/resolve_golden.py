"""Geocode every expected origin/destination in golden.jsonl once, biased to Pune.

Spends Google Geocoding quota (one call per unique place, ~45). The owner runs it:

    cd chatbot
    .venv/Scripts/python -m evals.resolve_golden            # only places not yet resolved
    .venv/Scripts/python -m evals.resolve_golden --force    # re-geocode everything

Writes evals/golden.coords.json and prints each result for eyeballing; places outside the Pune
bounds or flagged as partial matches are marked with "CHECK".
"""
import argparse
import json
import os
import sys
from pathlib import Path

from evals.golden import COORDS_PATH, GOLDEN_PATH, expected_places, load_golden
from evals.locate import Locator

# Pune + Pimpri-Chinchwad, generous enough to include the airport, Hinjewadi and Nigdi.
PUNE_BOUNDS = {"southwest": (18.40, 73.65), "northeast": (18.72, 74.05)}


def in_bounds(lat: float, lng: float) -> bool:
    (s, w), (n, e) = PUNE_BOUNDS["southwest"], PUNE_BOUNDS["northeast"]
    return s <= lat <= n and w <= lng <= e


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--golden", type=Path, default=GOLDEN_PATH)
    parser.add_argument("--out", type=Path, default=COORDS_PATH)
    parser.add_argument("--force", action="store_true", help="re-geocode places already in the output file")
    args = parser.parse_args(argv)

    from dotenv import load_dotenv

    load_dotenv(Path(__file__).resolve().parent.parent / ".env")
    key = os.getenv("GOOGLE_MAPS_API_KEY")
    if not key:
        print("GOOGLE_MAPS_API_KEY is not set (chatbot/.env).", file=sys.stderr)
        return 2

    import googlemaps

    gmaps = googlemaps.Client(key=key)
    # Pune centre, 30 km: the bias Places text search uses if Geocoding isn't enabled on the key.
    locator = Locator(gmaps, bias=((18.5204, 73.8567), 30_000), geocode_kwargs={"bounds": PUNE_BOUNDS, "region": "in"})
    places = expected_places(load_golden(args.golden))
    existing: dict = {}
    if args.out.exists() and not args.force:
        existing = json.loads(args.out.read_text(encoding="utf-8")).get("places", {})

    resolved: dict = {}
    calls = 0
    for place in places:
        if place in existing and existing[place] and not args.force:
            resolved[place] = existing[place]
            continue
        calls += 1
        results = locator.find(place)
        if not results:
            resolved[place] = None
            print(f"CHECK  {place!r}: no result")
            continue
        top = results[0]
        loc = top["geometry"]["location"]
        resolved[place] = {
            "lat": loc["lat"],
            "lng": loc["lng"],
            "formatted_address": top.get("formatted_address", ""),
            "place_id": top.get("place_id", ""),
            "partial_match": bool(top.get("partial_match", False)),
            "result_count": len(results),
        }
        flag = "CHECK " if top.get("partial_match") or not in_bounds(loc["lat"], loc["lng"]) else "ok    "
        print(f"{flag} {place!r} -> {loc['lat']:.5f},{loc['lng']:.5f}  {top.get('formatted_address', '')}")

    args.out.write_text(
        json.dumps({"bounds": PUNE_BOUNDS, "places": resolved}, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8",
    )
    print(f"\n{len(resolved)} places, {calls} geocode calls, written to {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
