"""The map camera: which part of the world a geo pane shows, and where.

Resolution asks the camera what is visible before it fetches map tiles, and the
drawer projects through the same camera, so the tiles fetched are exactly the
ones the picture needs.
"""

import math
from dataclasses import dataclass

from grafy_core.spatial.contracts import GeoBounds

MAX_MERCATOR_LAT = 85.05112878
_FIT_PADDING = 28.0
_MAX_FIT_ZOOM = 15.0
"""The Workbench's fit limit, counted in 256-pixel instead of 512-pixel tiles."""

_EMPTY_MAP_BOUNDS: GeoBounds = (-1.0, -1.0, 1.0, 1.0)


@dataclass(frozen=True, slots=True)
class MapViewportSpec:
    center_lon: float
    center_lat: float
    zoom: float
    bearing: float


def planar_bounds(bounds: GeoBounds) -> GeoBounds:
    """Bounds with west <= east; ones crossing 180° widen to every longitude."""
    west, south, east, north = bounds
    if west > east:
        return (-180.0, south, 180.0, north)
    return bounds


def _mercator(lon: float, lat: float, world_size: float) -> tuple[float, float]:
    clamped = max(-MAX_MERCATOR_LAT, min(MAX_MERCATOR_LAT, lat))
    s = math.sin(math.radians(clamped))
    x = (lon + 180.0) / 360.0 * world_size
    y = (0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * world_size
    return x, y


@dataclass(frozen=True, slots=True)
class MapCamera:
    """A Web Mercator camera over a ``width`` x ``height`` pixel map."""

    width: int
    height: int
    world_size: float
    center: tuple[float, float]
    bearing: float = 0.0

    @classmethod
    def at(cls, viewport: MapViewportSpec, width: int, height: int) -> "MapCamera":
        world_size = 256.0 * 2.0**viewport.zoom
        return cls(
            width=width,
            height=height,
            world_size=world_size,
            center=_mercator(viewport.center_lon, viewport.center_lat, world_size),
            bearing=math.radians(viewport.bearing),
        )

    @classmethod
    def fitting(cls, bounds: GeoBounds | None, width: int, height: int) -> "MapCamera":
        """Fit the bounds inside the padding, measured in Mercator space."""
        west, south, east, north = planar_bounds(bounds or _EMPTY_MAP_BOUNDS)
        # Fractions of the world: Mercator y is not linear in latitude.
        left, top = _mercator(west, north, 1.0)
        right, bottom = _mercator(east, south, 1.0)
        world_size = min(
            max(1.0, width - 2 * _FIT_PADDING) / max(1e-12, right - left),
            max(1.0, height - 2 * _FIT_PADDING) / max(1e-12, bottom - top),
            256.0 * 2.0**_MAX_FIT_ZOOM,
        )
        return cls(
            width=width,
            height=height,
            world_size=world_size,
            center=((left + right) / 2 * world_size, (top + bottom) / 2 * world_size),
        )

    @property
    def zoom(self) -> float:
        """The XYZ zoom whose 256-pixel tiles draw at native size."""
        return math.log2(self.world_size / 256.0)

    def offset(self, lon: float, lat: float) -> tuple[float, float]:
        """Pixels from the map center before the bearing is applied."""
        x, y = _mercator(lon, lat, self.world_size)
        return x - self.center[0], y - self.center[1]

    def project(self, lon: float, lat: float) -> tuple[float, float]:
        dx, dy = self.offset(lon, lat)
        cos_b, sin_b = math.cos(self.bearing), math.sin(self.bearing)
        return (
            self.width / 2 + dx * cos_b - dy * sin_b,
            self.height / 2 + dx * sin_b + dy * cos_b,
        )

    def north_up_half_size(self) -> tuple[float, float]:
        """Half the size of the north-up box that holds the rotated map."""
        cos_b, sin_b = abs(math.cos(self.bearing)), abs(math.sin(self.bearing))
        half_w, half_h = self.width / 2, self.height / 2
        return half_w * cos_b + half_h * sin_b, half_w * sin_b + half_h * cos_b

    def visible_bounds(self) -> GeoBounds:
        """The WGS84 box around everything the map shows."""
        half_w, half_h = self.north_up_half_size()

        def longitude(x: float) -> float:
            return max(-180.0, min(180.0, x / self.world_size * 360.0 - 180.0))

        def latitude(y: float) -> float:
            row = max(0.0, min(1.0, y / self.world_size))
            return math.degrees(math.atan(math.sinh(math.pi * (1.0 - 2.0 * row))))

        return (
            longitude(self.center[0] - half_w),
            latitude(self.center[1] + half_h),
            longitude(self.center[0] + half_w),
            latitude(self.center[1] - half_h),
        )


__all__ = ["MAX_MERCATOR_LAT", "MapCamera", "MapViewportSpec", "planar_bounds"]
