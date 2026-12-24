"""WMS raster underlays for headless map panes.

A WMS map layer stores no raster artifact: its render descriptor carries
``artifact_id=None`` and a tilejson URL that names the map layer artifact.
The geo tile service fetches that artifact's tiles through the egress-checked
WMS port, so the pane reuses that path instead of dialing the remote server
itself. Tiles are planned on the same XYZ grid the WMS adapter requests
(EPSG:3857), fetched within a hard budget, and handed to the drawer as one
raster spec per tile. A tile that fails or comes back empty is skipped, so a
broken upstream never crashes the pane or its feature layers.
"""

import asyncio
import math
import re
from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from grafy_core.spatial.contracts import GeoBounds

from grafy_api.features.artifacts.geo.contracts import GeoRasterRenderSourceResponse

from grafy_api.features.renders.contracts import ArtifactGeoTileService
from grafy_api.features.renders.draw.geo import RasterSpec

WMS_UNDERLAY_TILE_BUDGET = 64
"""Hard cap on the tiles one WMS layer may fetch for a single pane render."""

_MAX_MERCATOR_LAT = 85.05112878
_TILEJSON_ARTIFACT_PATTERN = re.compile(
    r"/artifacts/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/geo/raster/tilejson\.json"
)


def layer_artifact_id(source: GeoRasterRenderSourceResponse) -> UUID | None:
    """The map layer artifact whose tiles back a WMS render source."""
    match = _TILEJSON_ARTIFACT_PATTERN.search(source.tilejson_url)
    if match is None:
        return None
    try:
        return UUID(match.group(1))
    except ValueError:
        return None


def _tile_x(lon: float, z: int) -> int:
    n = 1 << z
    return min(max(math.floor((lon + 180.0) / 360.0 * n), 0), n - 1)


def _tile_y(lat: float, z: int) -> int:
    n = 1 << z
    clamped = max(-_MAX_MERCATOR_LAT, min(_MAX_MERCATOR_LAT, lat))
    radians = math.radians(clamped)
    mercator = math.log(math.tan(radians) + 1.0 / math.cos(radians)) / math.pi
    return min(max(math.floor((1.0 - mercator) / 2.0 * n), 0), n - 1)


def _tile_span(bounds: GeoBounds, z: int) -> tuple[int, int, int, int]:
    west, south, east, north = bounds
    return (
        _tile_x(west, z),
        _tile_y(north, z),
        _tile_x(east, z),
        _tile_y(south, z),
    )


def _tile_count(bounds: GeoBounds, z: int) -> int:
    x0, y0, x1, y1 = _tile_span(bounds, z)
    return (x1 - x0 + 1) * (y1 - y0 + 1)


def plan_tiles(bounds: GeoBounds, z: int) -> list[tuple[int, int]]:
    """The XYZ tiles covering bounds at zoom z, in row-major order."""
    x0, y0, x1, y1 = _tile_span(bounds, z)
    return [(x, y) for y in range(y0, y1 + 1) for x in range(x0, x1 + 1)]


def tile_bounds(z: int, x: int, y: int) -> GeoBounds:
    """The WGS84 bounds of one XYZ tile, the inverse of the planner above."""
    n = 1 << z

    def latitude(row: int) -> float:
        mercator = math.pi * (1.0 - 2.0 * row / n)
        return math.degrees(math.atan(math.sinh(mercator)))

    return (
        x / n * 360.0 - 180.0,
        latitude(y + 1),
        (x + 1) / n * 360.0 - 180.0,
        latitude(y),
    )


def choose_zoom(
    bounds: GeoBounds,
    *,
    min_zoom: int,
    max_zoom: int,
    viewport_zoom: float | None,
) -> int | None:
    """The zoom to fetch at, inside the layer range and the tile budget.

    A viewport asks for its own zoom; without one the layer's max zoom is
    tried first. Either way the zoom drops until the bounds fit the tile
    budget. ``None`` means the bounds cannot fit even at the layer's min
    zoom, so the pane skips the underlay instead of dialing hundreds of
    tiles at a remote server.
    """
    low = max(0, min_zoom)
    high = min(24, max_zoom)
    if low > high:
        return None
    if viewport_zoom is not None:
        zoom = min(max(round(viewport_zoom), low), high)
    else:
        zoom = high
    while zoom > low and _tile_count(bounds, zoom) > WMS_UNDERLAY_TILE_BUDGET:
        zoom -= 1
    if _tile_count(bounds, zoom) > WMS_UNDERLAY_TILE_BUDGET:
        return None
    return zoom


async def fetch_underlay(
    geo_tiles: ArtifactGeoTileService,
    layer_artifact: ArtifactObject,
    *,
    workspace_id: UUID,
    source: GeoRasterRenderSourceResponse,
    min_zoom: int,
    max_zoom: int,
    opacity: float,
    viewport_zoom: float | None,
) -> list[RasterSpec]:
    """Fetch the WMS tiles behind one layer, skipping tiles that fail."""
    zoom = choose_zoom(
        source.bounds,
        min_zoom=min_zoom,
        max_zoom=max_zoom,
        viewport_zoom=viewport_zoom,
    )
    if zoom is None:
        return []
    planned = plan_tiles(source.bounds, zoom)

    async def fetch(x: int, y: int) -> RasterSpec | None:
        try:
            tile = await geo_tiles.load_raster_tile(
                layer_artifact, workspace_id=workspace_id, z=zoom, x=x, y=y
            )
        except Exception:
            return None
        if tile is None or not tile.content:
            return None
        return RasterSpec(
            png=tile.content,
            bounds=tile_bounds(zoom, x, y),
            opacity=opacity,
        )

    fetched = await asyncio.gather(*(fetch(x, y) for x, y in planned))
    return [spec for spec in fetched if spec is not None]


__all__ = [
    "WMS_UNDERLAY_TILE_BUDGET",
    "choose_zoom",
    "fetch_underlay",
    "layer_artifact_id",
    "plan_tiles",
    "tile_bounds",
]
