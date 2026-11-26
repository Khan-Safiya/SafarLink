"""Record Google Maps responses once, replay them later with zero Google calls.

    tape = CassetteMaps(GoogleMaps(client), "evals/cassettes/golden.json", "record")  # calls Google, saves each answer
    tape = CassetteMaps(None, "evals/cassettes/golden.json", "replay")               # never calls Google

`CassetteMaps` is a `planner.ports.MapsClient`. A request is keyed by a sha256 of canonical JSON of
`{method, args}`: floats rounded to 5 decimals (about 1 m), tuples as lists, sorted keys, so float noise in a
coordinate doesn't turn a recorded request into a miss. The file is `{key: {"method", "args", "response"}}`.

A replay miss raises `CassetteMiss` naming the method and arguments, and is also kept in `miss_log`, so a caller
that swallows exceptions (the Maps tools turn every error into "Error: ...") can't hide it from the eval.
No network and no keys in this module.
"""
from __future__ import annotations

import copy
import hashlib
import json
import os
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any, Literal

from planner.ports import LatLng

Mode = Literal["record", "replay"]
DECIMALS = 5


class CassetteError(RuntimeError):
    """The eval can't trust the cassette run (a miss, or a real Google call during replay)."""


class CassetteMiss(CassetteError):
    def __init__(self, method: str, args: dict[str, Any]):
        self.method = method
        self.request = canonical(args)
        super().__init__(
            f"No cassette entry for {method}({json.dumps(self.request, sort_keys=True, ensure_ascii=False)}). "
            "Re-record the cassette (owner-authorised live run), or fix whatever changed the request."
        )


def canonical(value: Any) -> Any:
    """JSON-ready copy with floats rounded to 5 decimals, tuples as lists and string keys."""
    if isinstance(value, bool) or value is None or isinstance(value, (int, str)):
        return value
    if isinstance(value, float):
        r = round(value, DECIMALS)
        return int(r) if r.is_integer() else r
    if isinstance(value, (list, tuple)):
        return [canonical(v) for v in value]
    if isinstance(value, dict):
        return {str(k): canonical(v) for k, v in value.items()}
    return str(value)


def cassette_key(method: str, args: dict[str, Any]) -> str:
    text = json.dumps({"method": method, "args": canonical(args)}, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=False)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


class CassetteMaps:
    """`MapsClient` that records to, or replays from, a JSON cassette. Thread-safe (Directions run in parallel)."""

    def __init__(self, inner: Any | None, path: str | Path, mode: Mode):
        if mode not in ("record", "replay"):
            raise ValueError(f"mode must be 'record' or 'replay', not {mode!r}")
        if mode == "record" and inner is None:
            raise ValueError("record mode needs the real MapsClient to call")
        self.path = Path(path)
        self.mode = mode
        # Replay never touches inner, even when one is passed.
        self._inner = inner if mode == "record" else None
        self._lock = threading.Lock()
        if self.path.exists():
            self._entries: dict[str, dict[str, Any]] = json.loads(self.path.read_text(encoding="utf-8"))
        elif mode == "replay":
            raise FileNotFoundError(f"Cassette {self.path} not found: record it first (docs/eval/README.md).")
        else:
            self._entries = {}  # recording into an existing file adds to (and refreshes) its entries
        self.hits = 0
        self.misses = 0
        self.recorded = 0
        self.served: dict[str, int] = {}  # responses returned, by Google method name
        self.miss_log: list[CassetteMiss] = []

    # -- MapsClient -------------------------------------------------------------------------------------------

    def places(self, query: str, location: LatLng, radius: int) -> dict:
        return self.call("places", {"query": query, "location": location, "radius": radius},
                         lambda: self._inner.places(query, location, radius))

    def directions(self, origin: LatLng, destination: LatLng, *, mode: str, transit_mode: str | None = None,
                   alternatives: bool = True) -> list[dict]:
        args = {"origin": origin, "destination": destination, "mode": mode, "transit_mode": transit_mode,
                "alternatives": alternatives}
        return self.call("directions", args, lambda: self._inner.directions(
            origin, destination, mode=mode, transit_mode=transit_mode, alternatives=alternatives))

    # -- the store --------------------------------------------------------------------------------------------

    def call(self, method: str, args: dict[str, Any], fetch: Callable[[], Any], counted_as: str | None = None) -> Any:
        """Replay `method(args)` from the cassette, or (record) run `fetch` and store its JSON response."""
        key = cassette_key(method, args)
        name = counted_as or method
        if self.mode == "replay":
            with self._lock:
                entry = self._entries.get(key)
                if entry is None:
                    self.misses += 1
                    miss = CassetteMiss(method, args)
                    self.miss_log.append(miss)
                    raise miss
                self.hits += 1
                self.served[name] = self.served.get(name, 0) + 1
                return copy.deepcopy(entry["response"])

        response = fetch()  # outside the lock: parallel Directions calls stay parallel
        stored = json.loads(json.dumps(response))  # what replay will return: plain JSON
        with self._lock:
            self._entries[key] = {"method": method, "args": canonical(args), "response": stored}
            self.recorded += 1
            self.served[name] = self.served.get(name, 0) + 1
            self._save()
        return response

    def _save(self) -> None:
        """Atomic: a crash mid-run leaves the previous complete file, never half a JSON document."""
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_name(self.path.name + ".tmp")
        tmp.write_text(json.dumps(self._entries, indent=1, sort_keys=True, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, self.path)

    def snapshot(self) -> dict[str, int]:
        with self._lock:
            return dict(self.served)

    def served_since(self, mark: dict[str, int]) -> dict[str, int]:
        """Responses served since `snapshot()`, by method: the Google calls a replayed case would have made."""
        now = self.snapshot()
        return {m: n - mark.get(m, 0) for m, n in now.items() if n - mark.get(m, 0) > 0}


class CassetteGoogleClient:
    """A `googlemaps.Client` look-alike over the cassette, for code that calls the SDK directly (the places
    agent's Maps tools). Any method works: `client.geocode("FC Road")` is stored as `gmaps.geocode`."""

    def __init__(self, tape: CassetteMaps, inner: Any | None):
        self._tape = tape
        self._inner = inner

    def __getattr__(self, name: str) -> Callable[..., Any]:
        if name.startswith("_"):
            raise AttributeError(name)

        def method(*args: Any, **kwargs: Any) -> Any:
            return self._tape.call(f"gmaps.{name}", {"args": list(args), "kwargs": kwargs},
                                   lambda: getattr(self._inner, name)(*args, **kwargs), counted_as=name)

        return method


class PlacesOnlyMaps:
    """What `evals.locate.Locator` needs, over the cassette: Places text search, and a Geocoding that answers
    REQUEST_DENIED without calling Google (the owner's key has no Geocoding, so the locator uses Places anyway)."""

    def __init__(self, maps: Any):
        self._maps = maps

    def geocode(self, text: str, **kwargs: Any) -> list[dict]:
        import googlemaps.exceptions

        raise googlemaps.exceptions.ApiError("REQUEST_DENIED", "Geocoding is not used with cassettes")

    def places(self, query: str, location: LatLng, radius: int) -> dict:
        return self._maps.places(query, location, radius)
