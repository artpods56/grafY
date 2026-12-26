"""Region geometry in native page pixels, delegating core math to ``grafy_core``.

Coordinates use page pixels where x grows right and y grows down. API-specific
bounds (``MAX_POLYGON_VERTICES``, ``MIN_POLYGON_AREA``) and inspection tiling
live here; all polygon operations share ``grafy_core.raster.polygons``.
"""

from collections.abc import Sequence
from typing import Final, Literal

from grafy_core.contracts.ocr import PixelPolygon, PixelPolyline
from grafy_core.raster.polygons import (
    BBox,
    OrientedBox,
    Point,
    PolygonGeometryError,
    adjust_polygon as core_adjust_polygon,
    box_to_polygon as core_box_to_polygon,
    clamp_polygon as core_clamp_polygon,
    convex_hull,
    merge_polygons as core_merge_polygons,
    oriented_box,
    polygon_area,
    polygon_bbox,
    split_polygon as core_split_polygon,
    transform_points_in_frame,
)
from grafy_core.raster.windows import TiffPixelWindow

from grafy_api.features.artifacts.regions.contracts import TiffRegionTile
from grafy_api.features.artifacts.source.contracts import MAX_REGION_PIXELS

MIN_POLYGON_AREA: Final = 1.0
# Far more than a text outline needs. It bounds the work one region can cost.
MAX_POLYGON_VERTICES: Final = 512


class RegionGeometryError(PolygonGeometryError):
    """A region's shape is invalid, collapsed or off the page."""


def _require_vertex_limit(polygon: Sequence[Point]) -> None:
    if len(polygon) > MAX_POLYGON_VERTICES:
        raise RegionGeometryError(
            f"A polygon holds at most {MAX_POLYGON_VERTICES} vertices; "
            f"this one holds {len(polygon)}"
        )


def minimum_rotated_rectangle(points: Sequence[Point]) -> OrientedBox:
    """The smallest rectangle around one polygon. One of its sides lies on the hull."""
    _require_vertex_limit(points)
    try:
        return oriented_box(points)
    except PolygonGeometryError as exc:
        raise RegionGeometryError(str(exc)) from exc


def clamp_polygon(
    polygon: PixelPolygon, *, page_width: int, page_height: int
) -> PixelPolygon:
    """Move every vertex onto the page and reject a shape that does not survive."""
    _require_vertex_limit(polygon)
    try:
        return core_clamp_polygon(
            polygon,
            max_x=float(page_width),
            max_y=float(page_height),
            min_area=MIN_POLYGON_AREA,
        )
    except PolygonGeometryError as exc:
        raise RegionGeometryError(str(exc)) from exc


def adjust_polygon(
    polygon: PixelPolygon,
    *,
    dx: float,
    dy: float,
    expand_left: float,
    expand_right: float,
    expand_top: float,
    expand_bottom: float,
    rotate_deg: float,
    page_width: int,
    page_height: int,
) -> PixelPolygon:
    """Stretch a polygon in its reading frame, then rotate it, then move it."""
    _require_vertex_limit(polygon)
    try:
        return core_adjust_polygon(
            polygon,
            dx=dx,
            dy=dy,
            expand_left=expand_left,
            expand_right=expand_right,
            expand_top=expand_top,
            expand_bottom=expand_bottom,
            rotate_deg=rotate_deg,
            max_x=float(page_width),
            max_y=float(page_height),
            min_area=MIN_POLYGON_AREA,
        )
    except PolygonGeometryError as exc:
        raise RegionGeometryError(str(exc)) from exc


def adjust_centerline(
    polygon: PixelPolygon,
    centerline: PixelPolyline,
    *,
    dx: float,
    dy: float,
    expand_left: float,
    expand_right: float,
    expand_top: float,
    expand_bottom: float,
    rotate_deg: float,
    page_width: int,
    page_height: int,
) -> PixelPolyline | None:
    """Transform a region's centerline through the exact same adjustment frame."""
    box = minimum_rotated_rectangle(polygon)
    try:
        moved = transform_points_in_frame(
            centerline,
            box=box,
            dx=dx,
            dy=dy,
            expand_left=expand_left,
            expand_right=expand_right,
            expand_top=expand_top,
            expand_bottom=expand_bottom,
            rotate_deg=rotate_deg,
        )
    except PolygonGeometryError:
        return None
    if any(x < 0 or y < 0 or x > page_width or y > page_height for x, y in moved):
        return None
    return moved


def merge_polygons(
    polygons: Sequence[PixelPolygon], *, page_width: int, page_height: int
) -> tuple[PixelPolygon, list[int]]:
    """Merge polygons (preserving curves) and return member indices in reading order."""
    for polygon in polygons:
        _require_vertex_limit(polygon)
    try:
        merged, order = core_merge_polygons(
            polygons,
            max_x=float(page_width),
            max_y=float(page_height),
            min_area=MIN_POLYGON_AREA,
        )
    except PolygonGeometryError as exc:
        raise RegionGeometryError(str(exc)) from exc
    _require_vertex_limit(merged)
    return merged, order


def split_polygon(
    polygon: PixelPolygon,
    *,
    axis: Literal["major", "minor"],
    ratio: float,
    centerline: PixelPolyline | None = None,
    page_width: int,
    page_height: int,
) -> tuple[PixelPolygon, PixelPolygon]:
    """Cut a region across ``axis``, ``ratio`` of the way along it, preserving curves."""
    _require_vertex_limit(polygon)
    try:
        first, second = core_split_polygon(
            polygon,
            axis=axis,
            ratio=ratio,
            centerline=centerline,
            max_x=float(page_width),
            max_y=float(page_height),
            min_area=MIN_POLYGON_AREA,
        )
    except PolygonGeometryError as exc:
        raise RegionGeometryError(str(exc)) from exc
    _require_vertex_limit(first)
    _require_vertex_limit(second)
    return first, second


def box_to_polygon(
    box: BBox, *, angle_deg: float, page_width: int, page_height: int
) -> PixelPolygon:
    """An ``(x1, y1, x2, y2)`` box turned clockwise on screen about its center."""
    try:
        return core_box_to_polygon(
            box,
            angle_deg=angle_deg,
            max_x=float(page_width),
            max_y=float(page_height),
            min_area=MIN_POLYGON_AREA,
        )
    except PolygonGeometryError as exc:
        raise RegionGeometryError(str(exc)) from exc


def _spans_overlap(low: float, high: float, start: int, size: int) -> bool:
    return low < start + size and high > start


def region_intersects_crop(
    bbox: BBox, crop_x: int, crop_y: int, crop_w: int, crop_h: int
) -> tuple[bool, bool]:
    """Whether a region shows in the crop, and whether the crop cuts it off."""
    min_x, min_y, max_x, max_y = bbox
    intersects = _spans_overlap(min_x, max_x, crop_x, crop_w) and _spans_overlap(
        min_y, max_y, crop_y, crop_h
    )
    if not intersects:
        return False, False
    clipped = (
        min_x < crop_x
        or min_y < crop_y
        or max_x > crop_x + crop_w
        or max_y > crop_y + crop_h
    )
    return True, clipped


def _tile_spans(
    origin: int, length: int, tile_size: int, overlap: int
) -> list[tuple[int, int]]:
    """``(start, size)`` of overlapping tiles that cover a length."""
    spans: list[tuple[int, int]] = []
    offset = 0
    while True:
        spans.append((origin + offset, min(tile_size, length - offset)))
        if offset + tile_size >= length:
            return spans
        offset += tile_size - overlap


def suggest_tiles(
    window: TiffPixelWindow,
    region_bboxes: Sequence[BBox],
    *,
    tile_size: int = 1000,
    overlap: int = 125,
    max_tiles: int = 64,
) -> tuple[list[TiffRegionTile], bool]:
    """Tiles of the window that hold regions, and whether ``max_tiles`` cut the list."""
    if not 0 <= overlap < tile_size:
        raise ValueError("Tile overlap must be smaller than the tile")
    if tile_size * tile_size > MAX_REGION_PIXELS:
        raise ValueError(f"A tile must not exceed {MAX_REGION_PIXELS} pixels")
    columns = _tile_spans(window.col, window.width, tile_size, overlap)
    rows = _tile_spans(window.row, window.height, tile_size, overlap)

    counts: dict[tuple[int, int], int] = {}
    for min_x, min_y, max_x, max_y in region_bboxes:
        hit_columns = [
            index
            for index, (start, size) in enumerate(columns)
            if _spans_overlap(min_x, max_x, start, size)
        ]
        for row, (start, size) in enumerate(rows):
            if not _spans_overlap(min_y, max_y, start, size):
                continue
            for column in hit_columns:
                counts[row, column] = counts.get((row, column), 0) + 1

    tiles: list[TiffRegionTile] = []
    for row, column in sorted(counts)[:max_tiles]:
        x, width = columns[column]
        y, height = rows[row]
        tiles.append(
            TiffRegionTile(
                x=x,
                y=y,
                width=width,
                height=height,
                region_count=counts[row, column],
            )
        )
    return tiles, len(counts) > max_tiles


__all__ = [
    "BBox",
    "MAX_POLYGON_VERTICES",
    "MIN_POLYGON_AREA",
    "OrientedBox",
    "Point",
    "RegionGeometryError",
    "adjust_centerline",
    "adjust_polygon",
    "box_to_polygon",
    "clamp_polygon",
    "convex_hull",
    "merge_polygons",
    "minimum_rotated_rectangle",
    "polygon_area",
    "polygon_bbox",
    "region_intersects_crop",
    "split_polygon",
    "suggest_tiles",
]
