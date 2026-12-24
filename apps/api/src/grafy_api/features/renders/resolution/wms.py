"""Tiled raster underlays for headless map panes.

WMS layers, raster mosaics and virtual rasters are drawn from the XYZ tiles the
geo tile service renders for a browser, so remote fetches stay behind its
egress-checked WMS port and masks, steps and pages are applied once, there. A
WMS layer stores no raster artifact: its descriptor carries ``artifact_id=None``
and a tilejson URL that names the map layer artifact.

Only the tiles the pane shows are planned, on the EPSG:3857 grid the tile
service uses. All tiled layers of a pane share one deadline, one tile budget and
one byte budget. Whatever those limits or a failing server leave out is reported
as an incomplete result, never raised.
"""

import asyncio
import math
import re
from collections.abc import Sequence
from dataclasses import dataclass
from io import BytesIO
from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from grafy_core.spatial.contracts import GeoBounds
from PIL import Image

from grafy_api.features.artifacts.geo.contracts import GeoRasterRenderSourceResponse

from grafy_api.features.renders.contracts import ArtifactGeoTileService
from grafy_api.features.renders.draw.camera import (
    MAX_MERCATOR_LAT,
    MapCamera,
    planar_bounds,
)
from grafy_api.features.renders.draw.geo import RasterLayerSpec, RasterSpec

WMS_UNDERLAY_TILE_BUDGET = 64
"""Hard cap on the tiles all tiled layers of one pane may fetch together."""

_TILE_EDGE_EPSILON = 1e-6
"""Tile fraction by which an edge may miss a tile boundary and still be on it."""


@dataclass(frozen=True, slots=True)
class UnderlayLimits:
    """What the tiled layers of one pane may spend together."""

    timeout_seconds: float = 4.5
    view_timeout_seconds: float = 9.0
    """The deadline all panes of one View share, inside the render timeout."""
    concurrent_tiles: int = 8
    tiles: int = WMS_UNDERLAY_TILE_BUDGET
    response_bytes: int = 32 * 1_024 * 1_024
    tile_edge: int = 1_024


@dataclass(frozen=True, slots=True)
class TiledLayer:
    """One raster layer the geo tile service can render tile by tile."""

    artifact: ArtifactObject
    bounds: GeoBounds
    min_zoom: int
    max_zoom: int
    opacity: float


@dataclass(frozen=True, slots=True)
class Underlays:
    """The fetched layers in request order, and whether nothing is missing."""

    layers: tuple[RasterLayerSpec, ...]
    complete: bool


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


def _tile_span(bounds: GeoBounds, z: int) -> tuple[int, int, int, int]:
    """First and last column and row; the east and south edges are exclusive."""
    n = 1 << z

    def column(lon: float) -> float:
        return (lon + 180.0) / 360.0 * n

    def row(lat: float) -> float:
        clamped = max(-MAX_MERCATOR_LAT, min(MAX_MERCATOR_LAT, lat))
        mercator = math.asinh(math.tan(math.radians(clamped))) / math.pi
        return (1.0 - mercator) / 2.0 * n

    def span(start: float, end: float) -> tuple[int, int]:
        first = min(max(math.floor(start + _TILE_EDGE_EPSILON), 0), n - 1)
        last = min(math.ceil(end - _TILE_EDGE_EPSILON) - 1, n - 1)
        return first, max(first, last)

    west, south, east, north = bounds
    x0, x1 = span(column(west), column(east))
    y0, y1 = span(row(north), row(south))
    return x0, y0, x1, y1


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
    tile_budget: int = WMS_UNDERLAY_TILE_BUDGET,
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
    while zoom > low and _tile_count(bounds, zoom) > tile_budget:
        zoom -= 1
    if _tile_count(bounds, zoom) > tile_budget:
        return None
    return zoom


def visible_part(bounds: GeoBounds, view: GeoBounds) -> GeoBounds | None:
    """The part of a layer's bounds inside the view, or ``None``."""
    west, south, east, north = planar_bounds(bounds)
    west, south = max(west, view[0]), max(south, view[1])
    east, north = min(east, view[2]), min(north, view[3])
    if west >= east or south >= north:
        return None
    return (west, south, east, north)


@dataclass(slots=True)
class _LayerPlan:
    index: int
    layer: TiledLayer
    bounds: GeoBounds
    zoom: int

    @property
    def tile_count(self) -> int:
        return _tile_count(self.bounds, self.zoom)


def _plan_layers(
    layers: Sequence[TiledLayer], camera: MapCamera, tile_budget: int
) -> tuple[list[_LayerPlan], bool]:
    """Choose each layer's zoom so that all of them fit one tile budget.

    The hungriest layer gives up detail first. A layer is left out only when no
    layer can go lower, and then the plan is incomplete.
    """
    view = camera.visible_bounds()
    complete = True
    plans: list[_LayerPlan] = []
    for index, layer in enumerate(layers):
        bounds = visible_part(layer.bounds, view)
        if bounds is None:
            continue
        zoom = choose_zoom(
            bounds,
            min_zoom=layer.min_zoom,
            max_zoom=layer.max_zoom,
            viewport_zoom=camera.zoom,
            tile_budget=tile_budget,
        )
        if zoom is None:
            complete = False
            continue
        plans.append(_LayerPlan(index, layer, bounds, zoom))
    while sum(plan.tile_count for plan in plans) > tile_budget:
        reducible = [plan for plan in plans if plan.zoom > plan.layer.min_zoom]
        if reducible:
            max(reducible, key=lambda plan: plan.tile_count).zoom -= 1
        else:
            plans.remove(max(plans, key=lambda plan: plan.tile_count))
            complete = False
    return plans, complete


def _is_drawable_tile(content: bytes, max_edge: int) -> bool:
    """Whether a tile decodes, checking its size before its pixels are read."""
    try:
        with Image.open(BytesIO(content)) as picture:
            if max(picture.size) > max_edge:
                return False
            picture.load()  # pyright: ignore[reportUnknownMemberType]
    except Exception:
        return False
    return True


class _TileFetch:
    """Fetches planned tiles and records whether anything went missing."""

    def __init__(
        self,
        geo_tiles: ArtifactGeoTileService,
        *,
        workspace_id: UUID,
        limits: UnderlayLimits,
        layer_count: int,
    ) -> None:
        self._geo_tiles = geo_tiles
        self._workspace_id = workspace_id
        self._limits = limits
        self._slots = asyncio.Semaphore(limits.concurrent_tiles)
        # A hanging server may hold only its own layer's share of the slots.
        self._layer_share = max(1, limits.concurrent_tiles // max(1, layer_count))
        self._bytes = 0
        self._bytes_exhausted = False
        self.complete = True

    async def run(
        self, plans: Sequence[_LayerPlan], *, deadline: float
    ) -> dict[int, tuple[RasterSpec, ...]]:
        """The tiles that arrived before the deadline, by layer index."""
        fetched: dict[int, dict[tuple[int, int], RasterSpec]] = {}
        loop = asyncio.get_running_loop()
        if deadline - loop.time() <= 0:
            # The shared View deadline already expired: schedule nothing at all.
            self.complete = False
            return {}
        try:
            async with asyncio.timeout_at(deadline), asyncio.TaskGroup() as group:
                for plan in plans:
                    if deadline - loop.time() <= 0:
                        # Time ran out while earlier layers were being scheduled.
                        self.complete = False
                        break
                    layer_slots = asyncio.Semaphore(self._layer_share)
                    tiles = fetched.setdefault(plan.index, {})
                    for x, y in plan_tiles(plan.bounds, plan.zoom):
                        group.create_task(
                            self._fetch(plan, x, y, slots=layer_slots, into=tiles)
                        )
        except TimeoutError:
            self.complete = False
        return {index: tuple(tiles.values()) for index, tiles in fetched.items()}

    async def _fetch(
        self,
        plan: _LayerPlan,
        x: int,
        y: int,
        *,
        slots: asyncio.Semaphore,
        into: dict[tuple[int, int], RasterSpec],
    ) -> None:
        async with slots, self._slots:
            if self._bytes_exhausted:
                return
            try:
                tile = await self._geo_tiles.load_raster_tile(
                    plan.layer.artifact,
                    workspace_id=self._workspace_id,
                    z=plan.zoom,
                    x=x,
                    y=y,
                )
            except Exception:
                self.complete = False
                return
            if tile is None:
                # The source holds no pixels here, so nothing is missing.
                return
            if self._bytes + len(tile.content) > self._limits.response_bytes:
                self._bytes_exhausted = True
                self.complete = False
                return
            self._bytes += len(tile.content)
            if not await asyncio.to_thread(
                _is_drawable_tile, tile.content, self._limits.tile_edge
            ):
                self.complete = False
                return
            into[x, y] = RasterSpec(
                png=tile.content, bounds=tile_bounds(plan.zoom, x, y)
            )


async def fetch_underlays(
    geo_tiles: ArtifactGeoTileService,
    layers: Sequence[TiledLayer],
    *,
    workspace_id: UUID,
    camera: MapCamera,
    limits: UnderlayLimits,
    deadline: float | None = None,
) -> Underlays:
    """Fetch what the camera shows of every tiled layer in one pane.

    ``deadline`` is an event-loop time that can only shorten the pane's own.
    """
    pane_deadline = asyncio.get_running_loop().time() + limits.timeout_seconds
    if deadline is not None:
        pane_deadline = min(pane_deadline, deadline)
    plans, planned_all = _plan_layers(layers, camera, limits.tiles)
    fetch = _TileFetch(
        geo_tiles, workspace_id=workspace_id, limits=limits, layer_count=len(plans)
    )
    pictures = await fetch.run(plans, deadline=pane_deadline)
    return Underlays(
        layers=tuple(
            RasterLayerSpec(pictures=pictures.get(index, ()), opacity=layer.opacity)
            for index, layer in enumerate(layers)
        ),
        complete=planned_all and fetch.complete,
    )


__all__ = [
    "WMS_UNDERLAY_TILE_BUDGET",
    "TiledLayer",
    "UnderlayLimits",
    "Underlays",
    "choose_zoom",
    "fetch_underlays",
    "layer_artifact_id",
    "plan_tiles",
    "tile_bounds",
    "visible_part",
]
