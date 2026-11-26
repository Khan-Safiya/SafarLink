"""Pure scoring helpers. No network, no agent imports, safe to import without API keys."""
import math

EARTH_RADIUS_M = 6_371_008.8  # mean Earth radius (IUGG)


def haversine_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Great-circle distance in metres between two (lat, lng) points."""
    lat1, lng1 = map(math.radians, a)
    lat2, lng2 = map(math.radians, b)
    dlat = lat2 - lat1
    dlng = lng2 - lng1
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlng / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(h)))


def score_extraction(
    expected_xy: tuple[float, float],
    actual_xy: tuple[float, float] | None,
    threshold_m: float = 300,
) -> bool:
    """True when the extracted place geocodes within `threshold_m` of the expected one."""
    if actual_xy is None:
        return False
    return haversine_m(expected_xy, actual_xy) <= threshold_m


def percentile(values: list[float], p: float) -> float | None:
    """Nearest-rank percentile (no interpolation), so p95 of a small run is an observed value."""
    if not values:
        return None
    ordered = sorted(values)
    rank = max(1, math.ceil(p / 100 * len(ordered)))
    return ordered[rank - 1]
