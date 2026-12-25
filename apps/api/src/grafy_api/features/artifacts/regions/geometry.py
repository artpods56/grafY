"""Region geometry in native page pixels, where x grows right and y grows down.

Edits happen in a region's own reading frame, taken from its minimum-area rotated
rectangle. The major axis is the longer side, pointed left to right, or downward for
vertical text. The minor axis is the major axis turned 90 degrees clockwise on
screen, so it points from the top of the text to its bottom.

With y pointing down, the usual ``(x cos - y sin, x sin + y cos)`` rotation turns
clockwise on screen for a positive angle.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from math import cos, dist, hypot, isfinite, radians, sin
from typing import Final, Literal

from grafy_core.contracts.ocr import PixelPolygon
from grafy_core.raster.windows import TiffPixelWindow

from grafy_api.features.artifacts.regions.contracts import TiffRegionTile
from grafy_api.features.artifacts.source.contracts import MAX_REGION_PIXELS

type Point = tuple[float, float]
type BBox = tuple[float, float, float, float]

MIN_POLYGON_AREA: Final = 1.0
# Far more than a text outline needs. It bounds the work one region can cost.
MAX_POLYGON_VERTICES: Final = 512
_EPSILON: Final = 1e-9
_MIN_SPAN: Final = 1e-6


class RegionGeometryError(ValueError):
    """A region's shape is invalid, collapsed or off the page."""


@dataclass(frozen=True, slots=True)
class OrientedBox:
    """A rotated rectangle and the reading frame it defines."""

    center: Point
    major_axis: Point
    minor_axis: Point
    half_major: float
    half_minor: float

    def to_local(self, point: Point) -> Point:
        """Signed distances from the center along the major and minor axes."""
        offset = (point[0] - self.center[0], point[1] - self.center[1])
        return _dot(offset, self.major_axis), _dot(offset, self.minor_axis)

    def to_page(self, u: float, v: float) -> Point:
        return (
            self.center[0] + u * self.major_axis[0] + v * self.minor_axis[0],
            self.center[1] + u * self.major_axis[1] + v * self.minor_axis[1],
        )

    def corners(self) -> list[Point]:
        return self.section(
            left=-self.half_major,
            right=self.half_major,
            top=-self.half_minor,
            bottom=self.half_minor,
        )

    def section(
        self, *, left: float, right: float, top: float, bottom: float
    ) -> list[Point]:
        """Page corners of a local rectangle, clockwise from its top left."""
        return [
            self.to_page(left, top),
            self.to_page(right, top),
            self.to_page(right, bottom),
            self.to_page(left, bottom),
        ]


def _dot(a: Point, b: Point) -> float:
    return a[0] * b[0] + a[1] * b[1]


def _cross(origin: Point, a: Point, b: Point) -> float:
    return (a[0] - origin[0]) * (b[1] - origin[1]) - (a[1] - origin[1]) * (
        b[0] - origin[0]
    )


def _orient_axis(dx: float, dy: float) -> Point:
    """Point a unit vector right, or down when it is vertical.

    The map_toponyms region cleanup uses the same rule. Rounding can leave a vertical
    axis with a tiny negative x, which must not turn it upward.
    """
    if abs(dx) < _EPSILON:
        return 0.0, 1.0
    if dx < 0.0:
        return -dx, -dy
    return dx, dy


def _rotate(point: Point, center: Point, degrees: float) -> Point:
    angle = radians(degrees)
    dx = point[0] - center[0]
    dy = point[1] - center[1]
    return (
        center[0] + dx * cos(angle) - dy * sin(angle),
        center[1] + dx * sin(angle) + dy * cos(angle),
    )


def polygon_bbox(polygon: PixelPolygon) -> BBox:
    """``(min_x, min_y, max_x, max_y)``."""
    xs = [x for x, _ in polygon]
    ys = [y for _, y in polygon]
    return min(xs), min(ys), max(xs), max(ys)


def _signed_area(points: Sequence[Point]) -> float:
    if not points:
        return 0.0
    # Measuring from the first vertex keeps precision on very large pages.
    origin = points[0]
    doubled = 0.0
    for a, b in zip(points[1:], points[2:], strict=False):
        doubled += _cross(origin, a, b)
    return doubled / 2.0


def polygon_area(points: Sequence[Point]) -> float:
    return abs(_signed_area(points))


def _centroid(points: Sequence[Point]) -> Point:
    origin = points[0]
    doubled = 0.0
    x_sum = 0.0
    y_sum = 0.0
    for a, b in zip(points[1:], points[2:], strict=False):
        weight = _cross(origin, a, b)
        doubled += weight
        x_sum += weight * (origin[0] + a[0] + b[0])
        y_sum += weight * (origin[1] + a[1] + b[1])
    if abs(doubled) < _MIN_SPAN:
        count = len(points)
        return sum(x for x, _ in points) / count, sum(y for _, y in points) / count
    return x_sum / (3.0 * doubled), y_sum / (3.0 * doubled)


def _half_hull(ordered: Sequence[Point]) -> list[Point]:
    chain: list[Point] = []
    for point in ordered:
        while len(chain) >= 2 and _cross(chain[-2], chain[-1], point) <= 0.0:
            chain.pop()
        chain.append(point)
    return chain


def convex_hull(points: Sequence[Point]) -> list[Point]:
    """Andrew's monotone chain, without collinear or repeated vertices."""
    ordered = sorted(set(points))
    if len(ordered) <= 2:
        return ordered
    lower = _half_hull(ordered)
    upper = _half_hull(ordered[::-1])
    return lower[:-1] + upper[:-1]


def _box_along(hull: Sequence[Point], axis: Point) -> OrientedBox:
    """The rectangle around ``hull`` that has one side parallel to ``axis``."""
    first = _orient_axis(*axis)
    second = _orient_axis(-axis[1], axis[0])
    along_first = [_dot(point, first) for point in hull]
    along_second = [_dot(point, second) for point in hull]
    first_span = max(along_first) - min(along_first)
    second_span = max(along_second) - min(along_second)

    # A square has no longer side, so its more horizontal side becomes the major one.
    if abs(first_span - second_span) <= _EPSILON * max(first_span, second_span):
        major = first if first[0] >= second[0] else second
    else:
        major = first if first_span > second_span else second
    minor = (-major[1], major[0])

    along_major = [_dot(point, major) for point in hull]
    along_minor = [_dot(point, minor) for point in hull]
    u = (max(along_major) + min(along_major)) / 2.0
    v = (max(along_minor) + min(along_minor)) / 2.0
    return OrientedBox(
        center=(u * major[0] + v * minor[0], u * major[1] + v * minor[1]),
        major_axis=major,
        minor_axis=minor,
        half_major=(max(along_major) - min(along_major)) / 2.0,
        half_minor=(max(along_minor) - min(along_minor)) / 2.0,
    )


def _require_vertex_limit(polygon: Sequence[Point]) -> None:
    if len(polygon) > MAX_POLYGON_VERTICES:
        raise RegionGeometryError(
            f"A polygon holds at most {MAX_POLYGON_VERTICES} vertices; "
            f"this one holds {len(polygon)}"
        )


def _smallest_side(hull: Sequence[Point]) -> Point:
    """The direction of the hull edge whose enclosing rectangle is smallest.

    Rotating calipers: the vertex farthest ahead, farthest behind and farthest from
    an edge only ever move forward as the edge turns, so this is linear in the hull.
    ``hull`` is convex and counterclockwise in ``x, y``, as ``convex_hull`` returns it.
    """
    count = len(hull)

    def farthest(index: int, axis: Point) -> int:
        following = (index + 1) % count
        while _dot(hull[following], axis) > _dot(hull[index], axis):
            index, following = following, (following + 1) % count
        return index

    ahead = behind = opposite = 0
    best_axis: Point = (1.0, 0.0)
    best_area: float | None = None
    for position, start in enumerate(hull):
        end = hull[(position + 1) % count]
        length = hypot(end[0] - start[0], end[1] - start[1])
        axis = ((end[0] - start[0]) / length, (end[1] - start[1]) / length)
        back = (-axis[0], -axis[1])
        inward = (-axis[1], axis[0])
        if position == 0:
            ahead = max(range(count), key=lambda index: _dot(hull[index], axis))
            behind = max(range(count), key=lambda index: _dot(hull[index], back))
            opposite = max(range(count), key=lambda index: _dot(hull[index], inward))
        else:
            ahead = farthest(ahead, axis)
            behind = farthest(behind, back)
            opposite = farthest(opposite, inward)
        width = _dot(hull[ahead], axis) - _dot(hull[behind], axis)
        height = _dot(hull[opposite], inward) - _dot(start, inward)
        area = width * height
        # Equal rectangles differ only by rounding. Keep the first one found.
        if best_area is None or area < best_area * (1.0 - _EPSILON):
            best_axis = axis
            best_area = area
    return best_axis


def _dedupe_near_vertices(hull: Sequence[Point]) -> list[Point]:
    kept: list[Point] = []
    for point in hull:
        if not kept or dist(point, kept[-1]) > _MIN_SPAN:
            kept.append(point)
    if len(kept) > 1 and dist(kept[0], kept[-1]) <= _MIN_SPAN:
        kept.pop()
    return kept


def _enclosing_box(points: Sequence[Point]) -> OrientedBox:
    _require_finite(points)
    hull = convex_hull(points)
    clean_hull = _dedupe_near_vertices(hull)
    if len(clean_hull) < 3:
        raise RegionGeometryError("Region has no area")
    box = _box_along(hull, _smallest_side(clean_hull))
    if min(box.half_major, box.half_minor) * 2.0 <= _MIN_SPAN:
        raise RegionGeometryError("Region has no area")
    return box


def minimum_rotated_rectangle(points: Sequence[Point]) -> OrientedBox:
    """The smallest rectangle around one polygon. One of its sides lies on the hull."""
    _require_vertex_limit(points)
    return _enclosing_box(points)


def _require_finite(points: Sequence[Point]) -> None:
    for x, y in points:
        if not (isfinite(x) and isfinite(y)):
            raise RegionGeometryError("Region coordinates must be finite numbers")


def _keep_side(
    points: Sequence[Point], axis: Literal[0, 1], limit: float, sign: float
) -> list[Point]:
    """Clip away the part of a polygon where ``sign * (coordinate - limit) < 0``."""
    kept: list[Point] = []
    for start, end in zip(points, [*points[1:], *points[:1]], strict=True):
        start_side = sign * (start[axis] - limit)
        end_side = sign * (end[axis] - limit)
        if start_side >= 0.0:
            kept.append(start)
        if (start_side >= 0.0) != (end_side >= 0.0):
            share = start_side / (start_side - end_side)
            kept.append(
                (
                    start[0] + share * (end[0] - start[0]),
                    start[1] + share * (end[1] - start[1]),
                )
            )
    return kept


def _area_on_page(points: Sequence[Point], page_width: int, page_height: int) -> float:
    clipped = _keep_side(points, 0, 0.0, 1.0)
    clipped = _keep_side(clipped, 0, page_width, -1.0)
    clipped = _keep_side(clipped, 1, 0.0, 1.0)
    clipped = _keep_side(clipped, 1, page_height, -1.0)
    return polygon_area(clipped)


def clamp_polygon(
    polygon: PixelPolygon, *, page_width: int, page_height: int
) -> PixelPolygon:
    """Move every vertex onto the page and reject a shape that does not survive.

    ``polygon`` may still hold negative coordinates. The result never does.
    """
    _require_vertex_limit(polygon)
    _require_finite(polygon)
    # Clamping can turn a shape past a page corner into a real triangle on the page,
    # so measure the overlap before moving any vertex.
    if _area_on_page(polygon, page_width, page_height) < MIN_POLYGON_AREA:
        raise RegionGeometryError("Region has no area on the page")
    clamped = [
        (min(max(0.0, x), float(page_width)), min(max(0.0, y), float(page_height)))
        for x, y in polygon
    ]
    # Vertices pushed against the same edge or corner can land on each other.
    distinct = [
        point
        for index, point in enumerate(clamped)
        if index == 0 or point != clamped[index - 1]
    ]
    if len(distinct) > 1 and distinct[0] == distinct[-1]:
        _ = distinct.pop()
    if len(distinct) < 3 or polygon_area(distinct) < MIN_POLYGON_AREA:
        raise RegionGeometryError("Region collapses at the page edge")
    return distinct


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
    """Stretch a polygon in its reading frame, then rotate it, then move it.

    Every vertex keeps its relative place in the frame, so a rectangle stays a
    rectangle at the same angle and any other outline keeps its shape. The rotation is
    clockwise on screen about the center of the stretched frame.
    """
    box = minimum_rotated_rectangle(polygon)
    left = -box.half_major - expand_left
    right = box.half_major + expand_right
    top = -box.half_minor - expand_top
    bottom = box.half_minor + expand_bottom
    if right - left <= _MIN_SPAN or bottom - top <= _MIN_SPAN:
        raise RegionGeometryError("Adjustment shrinks the region to nothing")

    center = box.to_page((left + right) / 2.0, (top + bottom) / 2.0)
    u_scale = (right - left) / (2.0 * box.half_major)
    v_scale = (bottom - top) / (2.0 * box.half_minor)
    adjusted: list[Point] = []
    for point in polygon:
        u, v = box.to_local(point)
        stretched = box.to_page(
            left + (u + box.half_major) * u_scale,
            top + (v + box.half_minor) * v_scale,
        )
        x, y = _rotate(stretched, center, rotate_deg)
        adjusted.append((x + dx, y + dy))
    return clamp_polygon(adjusted, page_width=page_width, page_height=page_height)


def merge_polygons(
    polygons: Sequence[PixelPolygon], *, page_width: int, page_height: int
) -> tuple[PixelPolygon, list[int]]:
    """The rectangle around all polygons, and their positions in reading order."""
    for polygon in polygons:
        _require_vertex_limit(polygon)
    # The limit is per polygon, and together the members may hold more.
    box = _enclosing_box([point for polygon in polygons for point in polygon])

    def reading_position(index: int) -> tuple[float, float, int]:
        u, v = box.to_local(_centroid(polygons[index]))
        # Rounding noise must not decide between centroids at the same position.
        return round(u, 6), round(v, 6), index

    order = sorted(range(len(polygons)), key=reading_position)
    merged = clamp_polygon(
        box.corners(), page_width=page_width, page_height=page_height
    )
    return merged, order


def split_polygon(
    polygon: PixelPolygon,
    *,
    axis: Literal["major", "minor"],
    ratio: float,
    page_width: int,
    page_height: int,
) -> tuple[PixelPolygon, PixelPolygon]:
    """Cut a region's rectangle across ``axis``, ``ratio`` of the way along it."""
    if not 0.1 < ratio < 0.9:
        raise RegionGeometryError("Split ratio must be between 0.1 and 0.9")
    box = minimum_rotated_rectangle(polygon)
    left, right = -box.half_major, box.half_major
    top, bottom = -box.half_minor, box.half_minor
    if axis == "major":
        cut = left + ratio * (right - left)
        first = box.section(left=left, right=cut, top=top, bottom=bottom)
        second = box.section(left=cut, right=right, top=top, bottom=bottom)
    else:
        cut = top + ratio * (bottom - top)
        first = box.section(left=left, right=right, top=top, bottom=cut)
        second = box.section(left=left, right=right, top=cut, bottom=bottom)
    return (
        clamp_polygon(first, page_width=page_width, page_height=page_height),
        clamp_polygon(second, page_width=page_width, page_height=page_height),
    )


def box_to_polygon(
    box: BBox, *, angle_deg: float, page_width: int, page_height: int
) -> PixelPolygon:
    """An ``(x1, y1, x2, y2)`` box turned clockwise on screen about its center."""
    x1, y1, x2, y2 = box
    _require_finite([(x1, y1), (x2, y2)])
    if x2 <= x1 or y2 <= y1:
        raise RegionGeometryError("Box must have x2 > x1 and y2 > y1")
    center = ((x1 + x2) / 2.0, (y1 + y2) / 2.0)
    corners = [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]
    rotated = [_rotate(corner, center, angle_deg) for corner in corners]
    return clamp_polygon(rotated, page_width=page_width, page_height=page_height)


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
    """Tiles of the window that hold regions, and whether ``max_tiles`` cut the list.

    A region in an overlap counts in every tile that shows it.
    """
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
