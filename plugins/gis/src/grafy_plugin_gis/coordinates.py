"""Shared WGS84 coordinate helpers for the GIS family.

The Haversine sphere distance here deduplicates the identical formula that
``lookup/geonames.py`` and ``lookup/sgkp.py`` each carried. The geodesic
``pyproj.Geod`` inverse used by ``evaluation/`` is a different, more accurate
model and is intentionally not replaced by this sphere helper.
"""

from math import asin, cos, isfinite, radians, sin, sqrt
from typing import Final

from grafy_core.nodes import UserFacingNodeError

EARTH_RADIUS_KM: Final = 6371.0088


def haversine_distance_km(lon1: float, lat1: float, lon2: float, lat2: float) -> float:
    """Great-circle distance between two WGS84 points on a sphere."""

    lat_start, lat_end = radians(lat1), radians(lat2)
    haversine = (
        sin((lat_end - lat_start) / 2) ** 2
        + cos(lat_start) * cos(lat_end) * sin(radians(lon2 - lon1) / 2) ** 2
    )
    return 2 * EARTH_RADIUS_KM * asin(min(1.0, sqrt(haversine)))


def finite_coordinate(value: object) -> float:
    """Parse a numeric cell without imposing a range in the source CRS."""

    if isinstance(value, bool) or not isinstance(value, str | int | float):
        raise ValueError("Expected a numeric coordinate.")
    try:
        number = float(value)
    except OverflowError as exc:
        raise ValueError("Coordinate is too large.") from exc
    if not isfinite(number):
        raise ValueError("Expected a finite coordinate.")
    return number


def require_wgs84(lon: float, lat: float, *, where: str) -> None:
    """Raise a user-facing error when a point falls outside WGS84 ranges."""

    if -180.0 <= lon <= 180.0 and -90.0 <= lat <= 90.0:
        return
    raise UserFacingNodeError(
        f"{where} coordinates ({lon:g}, {lat:g}) are outside WGS84."
    )
