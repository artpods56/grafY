"""Shared 2D polygon geometry in native page pixel space (x right, y down).

This module is the single geometry foundation for OCR detection, postprocessing,
recognition cropping, georeferencing, evaluation, and region inspection/patching.
Both straight text boxes and curved multi-vertex text ribbons share these
primitives.

Reading frame convention (page pixels, y growing downward):
- ``major_axis`` points left-to-right (``dx > 0``), or downward ``(0, 1)`` when
  vertical.
- ``minor_axis`` is ``major_axis`` rotated 90 degrees clockwise on screen
  ``(-major_y, major_x)``, pointing from text top to text bottom.
- Positive rotation turns clockwise on screen:
  ``(x cos a - y sin a, x sin a + y cos a)``.
"""

from __future__ import annotations

import heapq
import warnings
from collections.abc import Sequence
from dataclasses import dataclass
from math import atan2, cos, degrees, dist, hypot, isfinite, radians, sin, sqrt
from typing import Final, Literal, cast

import shapely
from shapely import (
    LineString,
    MultiPoint,
    Point as ShapelyPoint,
    Polygon,
    make_valid,  # pyright: ignore[reportUnknownVariableType]
    unary_union,  # pyright: ignore[reportUnknownVariableType]
    voronoi_polygons,  # pyright: ignore[reportUnknownVariableType]
)
from shapely.geometry import box as shapely_box
from shapely.geometry.base import BaseGeometry
from shapely.ops import nearest_points, split as shapely_split

type Point = tuple[float, float]
type BBox = tuple[float, float, float, float]
type RectCorners = tuple[Point, Point, Point, Point]

_EPSILON: Final = 1e-9
_MIN_SPAN: Final = 1e-6
_CURVED_SOLIDITY_THRESHOLD: Final = 0.85
_STRAIGHT_SOLIDITY_THRESHOLD: Final = 0.90


class PolygonGeometryError(ValueError):
    """A polygon is invalid, degenerate, or falls outside the page."""


@dataclass(frozen=True, slots=True)
class OrientedBox:
    """A minimum-area rotated rectangle and the reading frame it defines."""

    center: Point
    major_axis: Point
    minor_axis: Point
    half_major: float
    half_minor: float

    @property
    def width(self) -> float:
        return 2.0 * self.half_major

    @property
    def height(self) -> float:
        return 2.0 * self.half_minor

    @property
    def angle_deg(self) -> float:
        return degrees(atan2(self.major_axis[1], self.major_axis[0]))

    @property
    def aspect(self) -> float:
        if self.half_minor <= 0.0:
            return float("inf")
        return self.half_major / self.half_minor

    def to_local(self, point: Point) -> Point:
        """Signed distances from ``center`` along major and minor axes."""
        dx = point[0] - self.center[0]
        dy = point[1] - self.center[1]
        return _dot((dx, dy), self.major_axis), _dot((dx, dy), self.minor_axis)

    def to_page(self, u: float, v: float) -> Point:
        return (
            self.center[0] + u * self.major_axis[0] + v * self.minor_axis[0],
            self.center[1] + u * self.major_axis[1] + v * self.minor_axis[1],
        )

    def corners(self) -> RectCorners:
        """Four corners clockwise from local top-left."""
        pts = self.section(
            left=-self.half_major,
            right=self.half_major,
            top=-self.half_minor,
            bottom=self.half_minor,
        )
        return (pts[0], pts[1], pts[2], pts[3])

    def section(
        self, *, left: float, right: float, top: float, bottom: float
    ) -> list[Point]:
        """Page corners of a local rectangle, clockwise from its top-left."""
        return [
            self.to_page(left, top),
            self.to_page(right, top),
            self.to_page(right, bottom),
            self.to_page(left, bottom),
        ]


@dataclass(frozen=True, slots=True)
class PolygonMetrics:
    """Shape-aware measurements of a sanitized text polygon."""

    shape: Polygon
    box: OrientedBox
    area: float
    perimeter: float
    solidity: float
    arc_length: float
    ribbon_thickness: float
    interior_point: Point
    is_curved: bool


@dataclass(frozen=True, slots=True)
class RibbonRails:
    """Ordered centerline and paired top/bottom rails across a text ribbon."""

    centerline: list[Point]
    top_rail: list[Point]
    bottom_rail: list[Point]
    arc_length: float
    thickness: float


def _dot(a: Point, b: Point) -> float:
    return a[0] * b[0] + a[1] * b[1]


def _cross(origin: Point, a: Point, b: Point) -> float:
    return (a[0] - origin[0]) * (b[1] - origin[1]) - (a[1] - origin[1]) * (
        b[0] - origin[0]
    )


def orient_axis(dx: float, dy: float) -> Point:
    """Return a unit vector pointed right, or downward when vertical."""
    length = hypot(dx, dy)
    if length <= _EPSILON:
        return (1.0, 0.0)
    ux = dx / length
    uy = dy / length
    if abs(ux) < _EPSILON:
        return (0.0, 1.0)
    if ux < 0.0:
        return (-ux, -uy)
    return (ux, uy)


def axis_vector(angle_deg: float) -> Point:
    """Unit vector for an angle in degrees (0 = right, +90 = down)."""
    rad = radians(angle_deg)
    return (cos(rad), sin(rad))


def angle_difference(first_deg: float, second_deg: float) -> float:
    """Smallest undirected angle between two line directions, in [0, 90]."""
    diff = abs(first_deg - second_deg) % 180.0
    if diff > 90.0:
        return 180.0 - diff
    return diff


def rotate_point(point: Point, center: Point, degrees_cw: float) -> Point:
    """Rotate ``point`` clockwise on screen (y down) about ``center``."""
    angle = radians(degrees_cw)
    cos_a = cos(angle)
    sin_a = sin(angle)
    dx = point[0] - center[0]
    dy = point[1] - center[1]
    return (
        center[0] + dx * cos_a - dy * sin_a,
        center[1] + dx * sin_a + dy * cos_a,
    )


def require_finite(points: Sequence[Point]) -> None:
    for x, y in points:
        if not (isfinite(x) and isfinite(y)):
            raise PolygonGeometryError("Region coordinates must be finite numbers")


def polygon_bbox(points: Sequence[Point]) -> BBox:
    """Axis-aligned ``(min_x, min_y, max_x, max_y)``."""
    if not points:
        raise PolygonGeometryError("Polygon has no vertices")
    xs = [float(x) for x, _ in points]
    ys = [float(y) for _, y in points]
    return (min(xs), min(ys), max(xs), max(ys))


def _signed_area(points: Sequence[Point]) -> float:
    if len(points) < 3:
        return 0.0
    origin = points[0]
    doubled = 0.0
    for a, b in zip(points[1:], points[2:], strict=False):
        doubled += _cross(origin, a, b)
    return doubled / 2.0


def polygon_area(points: Sequence[Point]) -> float:
    """Unsigned area of a simple polygon ring."""
    return abs(_signed_area(points))


def polygon_exterior(shape: Polygon) -> list[Point]:
    """Exterior ring vertices without the closing duplicate vertex."""
    coords = list(shape.exterior.coords)
    if len(coords) >= 2 and coords[0] == coords[-1]:
        coords = coords[:-1]
    return [(float(x), float(y)) for x, y in coords]


def _geometry_parts(shape: BaseGeometry) -> list[BaseGeometry]:
    raw = getattr(shape, "geoms", None)
    if raw is None:
        return []
    parts: list[BaseGeometry] = []
    for part in cast(Sequence[object], raw):
        if isinstance(part, BaseGeometry):
            parts.append(part)
    return parts


def positive_polygons(shape: BaseGeometry) -> list[Polygon]:
    """Extract every positive-area finite ``Polygon`` inside ``shape``."""
    found: list[Polygon] = []
    pending: list[BaseGeometry] = [shape]
    while pending:
        current = pending.pop()
        if isinstance(current, Polygon):
            area = float(current.area)
            if area > 0.0 and isfinite(area):
                found.append(current)
            continue
        pending.extend(_geometry_parts(current))
    return found


def largest_polygon(shape: BaseGeometry) -> Polygon | None:
    """Return the largest positive-area finite ``Polygon`` inside ``shape``."""
    polygons = positive_polygons(shape)
    if not polygons:
        return None
    return max(polygons, key=lambda poly: float(poly.area))


def sanitize_polygon(
    points: Sequence[Point], *, min_area: float = 0.0
) -> Polygon | None:
    """Validate/repair ``points`` and return the largest positive-area Polygon."""
    if len(points) < 3:
        return None
    clean: list[Point] = []
    for x, y in points:
        fx, fy = float(x), float(y)
        if not (isfinite(fx) and isfinite(fy)):
            return None
        clean.append((fx, fy))
    drawn = Polygon(clean)
    repaired: BaseGeometry = drawn if drawn.is_valid else make_valid(drawn)
    if repaired.is_empty:
        return None
    poly = largest_polygon(repaired)
    if poly is None:
        return None
    area = float(poly.area)
    if not isfinite(area) or area <= 0.0 or (min_area > 0.0 and area < min_area):
        return None
    return poly


def _half_hull(ordered: Sequence[Point]) -> list[Point]:
    chain: list[Point] = []
    for point in ordered:
        while len(chain) >= 2 and _cross(chain[-2], chain[-1], point) <= 0.0:
            chain.pop()
        chain.append(point)
    return chain


def convex_hull(points: Sequence[Point]) -> list[Point]:
    """Andrew's monotone chain, without collinear or repeated vertices."""
    ordered = sorted({(float(x), float(y)) for x, y in points})
    if len(ordered) <= 2:
        return ordered
    lower = _half_hull(ordered)
    upper = _half_hull(ordered[::-1])
    return lower[:-1] + upper[:-1]


def _dedupe_near_vertices(points: Sequence[Point]) -> list[Point]:
    kept: list[Point] = []
    for point in points:
        if not kept or dist(point, kept[-1]) > _MIN_SPAN:
            kept.append(point)
    if len(kept) > 1 and dist(kept[0], kept[-1]) <= _MIN_SPAN:
        kept.pop()
    return kept


def _box_from_hull_and_axis(hull: Sequence[Point], axis: Point) -> OrientedBox:
    first = orient_axis(axis[0], axis[1])
    second = orient_axis(-first[1], first[0])
    along_first = [_dot(point, first) for point in hull]
    along_second = [_dot(point, second) for point in hull]
    first_span = max(along_first) - min(along_first)
    second_span = max(along_second) - min(along_second)

    # A square has no longer side; prefer the more horizontal direction.
    if abs(first_span - second_span) <= _EPSILON * max(first_span, second_span):
        major = first if first[0] >= second[0] else second
    else:
        major = first if first_span > second_span else second
    minor = (-major[1], major[0])

    along_major = [_dot(point, major) for point in hull]
    along_minor = [_dot(point, minor) for point in hull]
    u_min, u_max = min(along_major), max(along_major)
    v_min, v_max = min(along_minor), max(along_minor)
    u = (u_min + u_max) / 2.0
    v = (v_min + v_max) / 2.0
    return OrientedBox(
        center=(u * major[0] + v * minor[0], u * major[1] + v * minor[1]),
        major_axis=major,
        minor_axis=minor,
        half_major=(u_max - u_min) / 2.0,
        half_minor=(v_max - v_min) / 2.0,
    )


def _mrr_axis_from_hull(clean_hull: Sequence[Point]) -> Point | None:
    poly = Polygon(clean_hull)
    if poly.is_empty or poly.area <= 0.0:
        return None
    with warnings.catch_warnings():
        warnings.filterwarnings(
            "ignore",
            category=RuntimeWarning,
            module=r"shapely\.constructive",
        )
        envelope = poly.minimum_rotated_rectangle
    if envelope.is_empty or not isinstance(envelope, Polygon):
        return None
    corners = polygon_exterior(envelope)
    if len(corners) < 4:
        return None
    best_dx = 0.0
    best_dy = 0.0
    best_len = -1.0
    for index in range(len(corners)):
        a = corners[index]
        b = corners[(index + 1) % len(corners)]
        dx = b[0] - a[0]
        dy = b[1] - a[1]
        length = hypot(dx, dy)
        if isfinite(length) and length > best_len:
            best_len = length
            best_dx = dx
            best_dy = dy
    if best_len <= _MIN_SPAN:
        return None
    return orient_axis(best_dx, best_dy)


def oriented_box(shape_or_points: Polygon | Sequence[Point]) -> OrientedBox:
    """Compute the minimum-area rotated rectangle and reading frame."""
    if isinstance(shape_or_points, Polygon):
        points = polygon_exterior(shape_or_points)
    else:
        points = [(float(x), float(y)) for x, y in shape_or_points]
    require_finite(points)
    hull = convex_hull(points)
    clean_hull = _dedupe_near_vertices(hull)
    if len(clean_hull) < 3:
        raise PolygonGeometryError("Region has no area")
    axis = _mrr_axis_from_hull(clean_hull)
    if axis is None:
        raise PolygonGeometryError("Region has no area")
    box = _box_from_hull_and_axis(hull, axis)
    if min(box.half_major, box.half_minor) * 2.0 <= _MIN_SPAN:
        raise PolygonGeometryError("Region has no area")
    return box


def interior_point(shape: Polygon) -> Point:
    """Return a finite point guaranteed to lie inside ``shape``."""
    centroid = shape.centroid
    cx, cy = float(centroid.x), float(centroid.y)
    if isfinite(cx) and isfinite(cy) and shape.contains(centroid):
        return (cx, cy)
    rep = shape.representative_point()
    rx, ry = float(rep.x), float(rep.y)
    if isfinite(rx) and isfinite(ry):
        return (rx, ry)
    left, top, right, bottom = shape.bounds
    return ((left + right) / 2.0, (top + bottom) / 2.0)


def polyline_length(points: Sequence[Point]) -> float:
    total = 0.0
    for a, b in zip(points, points[1:], strict=False):
        total += dist(a, b)
    return total


def valid_centerline(shape: Polygon, points: Sequence[Point]) -> bool:
    """Reject detached, backtracking or implausibly long reading paths."""
    if not 2 <= len(points) <= 512 or not shape.is_valid:
        return False
    if not all(isfinite(x) and isfinite(y) for x, y in points):
        return False
    path = LineString(points)
    if (
        not _MIN_SPAN < path.length <= shape.length
        or not path.is_simple
        or path.is_closed
    ):
        return False
    for a, b, c in zip(points, points[1:], points[2:], strict=False):
        if (b[0] - a[0]) * (c[0] - b[0]) + (b[1] - a[1]) * (c[1] - b[1]) <= 0:
            return False
    # Allow sub-pixel rounding at the ends of the detected ribbon.
    return bool(shape.buffer(0.5).covers(path))


def _centerline_curvature(points: Sequence[Point]) -> float:
    """Maximum perpendicular deviation of interior points from the end-to-end chord."""
    if len(points) < 3:
        return 0.0
    start = points[0]
    end = points[-1]
    chord = dist(start, end)
    if chord <= _MIN_SPAN:
        return max(dist(start, p) for p in points[1:-1])
    ux = (end[0] - start[0]) / chord
    uy = (end[1] - start[1]) / chord
    max_dev = 0.0
    for point in points[1:-1]:
        dx = point[0] - start[0]
        dy = point[1] - start[1]
        dev = abs(dx * (-uy) + dy * ux)
        if dev > max_dev:
            max_dev = dev
    return max_dev


def _ribbon_dimensions(
    shape: Polygon,
    box: OrientedBox,
    solidity: float,
    centerline: Sequence[Point] | None,
) -> tuple[float, float]:
    """Compute ``(arc_length, ribbon_thickness)`` invariant to bending."""
    area = float(shape.area)
    if centerline is not None and len(centerline) >= 2:
        length = polyline_length(centerline)
        if isfinite(length) and length > _MIN_SPAN:
            thickness = min(box.height, area / length)
            if thickness > _MIN_SPAN:
                return (max(length, thickness), thickness)

    if solidity >= _STRAIGHT_SOLIDITY_THRESHOLD:
        return (box.width, box.height)

    # Light smoothing removes pixel-staircase perimeter inflation while keeping
    # macro bends intact so the exact ribbon quadratic P = 2L + 2h, A = L*h holds.
    tol = min(2.0, max(0.5, 0.015 * box.height))
    smooth_geom = shape.simplify(tol, preserve_topology=True)
    smooth = (
        smooth_geom
        if isinstance(smooth_geom, Polygon) and smooth_geom.area > 0.0
        else shape
    )
    smooth_area = float(smooth.area)
    smooth_perim = float(smooth.length)
    half_p = smooth_perim / 2.0
    discriminant = max(0.0, half_p * half_p - 4.0 * smooth_area)
    root = sqrt(discriminant)
    h_quad = (half_p - root) / 2.0
    l_quad = (half_p + root) / 2.0

    # Guard against extreme jaggedness where h_quad could underflow.
    floor_h = 2.0 * area / max(float(shape.length), _MIN_SPAN)
    thickness = min(box.height, max(h_quad, floor_h))
    if thickness <= _MIN_SPAN:
        return (box.width, box.height)
    arc_length = max(l_quad, area / thickness)
    return (arc_length, thickness)


def measure_polygon(
    shape_or_points: Polygon | Sequence[Point],
    *,
    centerline: Sequence[Point] | None = None,
) -> PolygonMetrics | None:
    """Sanitize and measure a text polygon, including curve-aware ribbon thickness."""
    if isinstance(shape_or_points, Polygon):
        shape = largest_polygon(
            shape_or_points if shape_or_points.is_valid else make_valid(shape_or_points)
        )
    else:
        shape = sanitize_polygon(shape_or_points)
    if shape is None:
        return None
    try:
        box = oriented_box(shape)
    except PolygonGeometryError:
        return None

    area = float(shape.area)
    perimeter = float(shape.length)
    hull_area = float(shape.convex_hull.area)
    if not (
        isfinite(area)
        and isfinite(perimeter)
        and isfinite(hull_area)
        and area > 0.0
        and hull_area > 0.0
    ):
        return None
    if centerline is not None and not valid_centerline(shape, centerline):
        centerline = None
    solidity = min(1.0, area / hull_area)
    arc_length, ribbon_thickness = _ribbon_dimensions(shape, box, solidity, centerline)
    curved = solidity < _CURVED_SOLIDITY_THRESHOLD
    if centerline is not None and len(centerline) >= 3:
        if _centerline_curvature(centerline) > 0.15 * ribbon_thickness:
            curved = True
    return PolygonMetrics(
        shape=shape,
        box=box,
        area=area,
        perimeter=perimeter,
        solidity=solidity,
        arc_length=arc_length,
        ribbon_thickness=ribbon_thickness,
        interior_point=interior_point(shape),
        is_curved=curved,
    )


def polygon_overlap(
    first: BaseGeometry, second: BaseGeometry
) -> tuple[float, float, float]:
    """Return ``(iou, inter / first.area, inter / second.area)``."""
    area_a = float(first.area)
    area_b = float(second.area)
    if area_a <= 0.0 or area_b <= 0.0:
        return (0.0, 0.0, 0.0)
    inter = min(float(first.intersection(second).area), area_a, area_b)
    if inter <= 0.0:
        return (0.0, 0.0, 0.0)
    union = area_a + area_b - inter
    iou = inter / union if union > 0.0 else 0.0
    return (iou, inter / area_a, inter / area_b)


def polygon_iou(
    first: Polygon | Sequence[Point],
    second: Polygon | Sequence[Point],
    *,
    oriented: bool = False,
) -> float:
    """IoU between two polygons (exact sanitized contour, or OBB if ``oriented``)."""
    poly_a = first if isinstance(first, Polygon) else sanitize_polygon(first)
    poly_b = second if isinstance(second, Polygon) else sanitize_polygon(second)
    if poly_a is None or poly_b is None:
        return 0.0
    if oriented:
        poly_a = Polygon(oriented_box(poly_a).corners())
        poly_b = Polygon(oriented_box(poly_b).corners())
    iou, _, _ = polygon_overlap(poly_a, poly_b)
    return iou


def clamp_polygon(
    points: Sequence[Point],
    *,
    max_x: float | None = None,
    max_y: float | None = None,
    min_area: float = 0.0,
) -> list[Point]:
    """Clamp coordinates onto ``[0, max_x] x [0, max_y]`` and reject collapses.

    When both page bounds are given, overlap with the page is checked before
    moving vertices so a shape wholly past a page corner cannot gain fake area.
    """
    if len(points) < 3:
        raise PolygonGeometryError("Region has fewer than 3 vertices")
    require_finite(points)
    if max_x is not None and (not isfinite(max_x) or max_x < 0.0):
        raise PolygonGeometryError("Page width must be non-negative and finite")
    if max_y is not None and (not isfinite(max_y) or max_y < 0.0):
        raise PolygonGeometryError("Page height must be non-negative and finite")

    if max_x is not None and max_y is not None:
        sanitized = sanitize_polygon(points)
        if sanitized is None:
            raise PolygonGeometryError("Region has no area on the page")
        on_page = sanitized.intersection(shapely_box(0.0, 0.0, max_x, max_y))
        on_page_area = float(on_page.area)
        if on_page_area <= 0.0 or (min_area > 0.0 and on_page_area < min_area):
            raise PolygonGeometryError("Region has no area on the page")

    clamped: list[Point] = []
    for x, y in points:
        cx = max(0.0, float(x))
        cy = max(0.0, float(y))
        if max_x is not None and cx > max_x:
            cx = max_x
        if max_y is not None and cy > max_y:
            cy = max_y
        point = (cx, cy)
        if clamped and clamped[-1] == point:
            continue
        clamped.append(point)
    if len(clamped) >= 2 and clamped[-1] == clamped[0]:
        clamped.pop()
    if len(clamped) < 3:
        raise PolygonGeometryError("Region collapses at the page edge")
    area = polygon_area(clamped)
    if area <= 0.0 or (min_area > 0.0 and area < min_area):
        raise PolygonGeometryError("Region collapses at the page edge")
    if not Polygon(clamped).is_valid:
        raise PolygonGeometryError("Region would self-intersect at the page edge")
    return clamped


def transform_points_in_frame(
    points: Sequence[Point],
    *,
    box: OrientedBox,
    dx: float = 0.0,
    dy: float = 0.0,
    expand_left: float = 0.0,
    expand_right: float = 0.0,
    expand_top: float = 0.0,
    expand_bottom: float = 0.0,
    rotate_deg: float = 0.0,
) -> list[Point]:
    """Stretch, rotate, and translate points in ``box``'s reading frame."""
    left = -box.half_major - expand_left
    right = box.half_major + expand_right
    top = -box.half_minor - expand_top
    bottom = box.half_minor + expand_bottom
    if right - left <= _MIN_SPAN or bottom - top <= _MIN_SPAN:
        raise PolygonGeometryError("Adjustment shrinks the region to nothing")

    center = box.to_page((left + right) / 2.0, (top + bottom) / 2.0)
    u_scale = (right - left) / (2.0 * box.half_major)
    v_scale = (bottom - top) / (2.0 * box.half_minor)
    transformed: list[Point] = []
    for point in points:
        u, v = box.to_local(point)
        stretched = box.to_page(
            left + (u + box.half_major) * u_scale,
            top + (v + box.half_minor) * v_scale,
        )
        rx, ry = rotate_point(stretched, center, rotate_deg)
        transformed.append((rx + dx, ry + dy))
    return transformed


def adjust_polygon(
    polygon: Sequence[Point],
    *,
    dx: float,
    dy: float,
    expand_left: float,
    expand_right: float,
    expand_top: float,
    expand_bottom: float,
    rotate_deg: float,
    max_x: float | None = None,
    max_y: float | None = None,
    min_area: float = 0.0,
) -> list[Point]:
    """Stretch a polygon in its reading frame, rotate it, translate it, and clamp."""
    box = oriented_box(polygon)
    adjusted = transform_points_in_frame(
        polygon,
        box=box,
        dx=dx,
        dy=dy,
        expand_left=expand_left,
        expand_right=expand_right,
        expand_top=expand_top,
        expand_bottom=expand_bottom,
        rotate_deg=rotate_deg,
    )
    return clamp_polygon(adjusted, max_x=max_x, max_y=max_y, min_area=min_area)


def pad_polygon_oriented(
    points: Sequence[Point],
    *,
    box: OrientedBox,
    pad_along_px: float,
    pad_across_px: float,
) -> list[Point]:
    """Symmetric expansion along and across ``box``'s reading frame."""
    if (
        (pad_along_px == 0.0 and pad_across_px == 0.0)
        or box.width <= 0.0
        or box.height <= 0.0
    ):
        return [(float(x), float(y)) for x, y in points]
    return transform_points_in_frame(
        points,
        box=box,
        expand_left=pad_along_px,
        expand_right=pad_along_px,
        expand_top=pad_across_px,
        expand_bottom=pad_across_px,
    )


def box_to_polygon(
    bbox: BBox,
    *,
    angle_deg: float = 0.0,
    max_x: float | None = None,
    max_y: float | None = None,
    min_area: float = 0.0,
) -> list[Point]:
    """Convert an ``(x1, y1, x2, y2)`` box turned clockwise about its center."""
    x1, y1, x2, y2 = bbox
    require_finite([(x1, y1), (x2, y2)])
    if x2 <= x1 or y2 <= y1:
        raise PolygonGeometryError("Box must have x2 > x1 and y2 > y1")
    center = ((x1 + x2) / 2.0, (y1 + y2) / 2.0)
    corners = [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]
    rotated = [rotate_point(corner, center, angle_deg) for corner in corners]
    return clamp_polygon(rotated, max_x=max_x, max_y=max_y, min_area=min_area)


def _bridge_disjoint_polygons(
    parts: Sequence[Polygon], *, bridge_radius: float
) -> Polygon | None:
    """Connect disjoint polygons by bridging their closest components cleanly."""
    remaining = list(parts)
    connected: list[BaseGeometry] = [remaining.pop(0)]
    radius = max(1.0, bridge_radius)
    while remaining:
        current = unary_union(connected)
        best_index = 0
        best_dist = float("inf")
        best_pair: tuple[ShapelyPoint, ShapelyPoint] | None = None
        for idx, candidate in enumerate(remaining):
            p1, p2 = nearest_points(current, candidate)
            gap = float(p1.distance(p2))
            if gap < best_dist:
                best_dist = gap
                best_index = idx
                best_pair = (p1, p2)
        chosen = remaining.pop(best_index)
        connected.append(chosen)
        if best_pair is not None:
            bridge = LineString([best_pair[0], best_pair[1]]).buffer(
                radius, cap_style="square", join_style="mitre"
            )
            connected.append(bridge)
    merged = unary_union(connected)
    if not isinstance(merged, Polygon) or not merged.is_valid or merged.interiors:
        return None
    if any(part.difference(merged).area > 1e-8 * part.area for part in parts):
        return None
    return merged


def merge_polygons_geometry(polygons: Sequence[Polygon]) -> Polygon | None:
    """Union polygons into one valid Polygon, preserving curvature when curved."""
    valid: list[Polygon] = []
    for poly in polygons:
        clean = largest_polygon(poly if poly.is_valid else make_valid(poly))
        if clean is not None:
            valid.append(clean)
    if not valid:
        return None
    union = unary_union(valid)
    if union.is_empty:
        return None
    if isinstance(union, Polygon) and union.area > 0.0:
        return None if union.interiors else union

    # Disjoint pieces: if every piece is straight/convex, convex hull gives the
    # tight enclosing band (exact for collinear boxes); if any piece is curved,
    # bridge the gap instead of filling the concave interior of an arc.
    curved_any = False
    thicknesses: list[float] = []
    for poly in valid:
        m = measure_polygon(poly)
        if m is not None:
            thicknesses.append(m.ribbon_thickness)
            if m.is_curved:
                curved_any = True
    if curved_any:
        bridge_radius = 0.4 * min(thicknesses) if thicknesses else 4.0
        return _bridge_disjoint_polygons(valid, bridge_radius=bridge_radius)

    hull = union.convex_hull
    if isinstance(hull, Polygon) and hull.area > 0.0:
        return hull
    return largest_polygon(union)


def _orient_ring_clockwise(points: Sequence[Point]) -> list[Point]:
    """Ensure a ring runs clockwise in screen space (y down -> signed area > 0)."""
    ring = [(float(x), float(y)) for x, y in points]
    if _signed_area(ring) < 0.0:
        ring.reverse()
    return ring


def merge_polygons(
    polygons: Sequence[Sequence[Point]],
    *,
    max_x: float | None = None,
    max_y: float | None = None,
    min_area: float = 0.0,
) -> tuple[list[Point], list[int]]:
    """Merge polygons while preserving curves, and return reading order of members."""
    if not polygons:
        raise PolygonGeometryError("Need at least one polygon to merge")
    shapes: list[Polygon] = []
    for polygon in polygons:
        require_finite(polygon)
        if len(polygon) < 3 or not (shape := Polygon(polygon)).is_valid:
            raise PolygonGeometryError("Cannot merge an invalid region")
        shapes.append(shape)
    box = oriented_box([point for polygon in polygons for point in polygon])

    def reading_position(index: int) -> tuple[float, float, int]:
        u, v = box.to_local(interior_point(shapes[index]))
        return (round(u, 6), round(v, 6), index)

    order = sorted(range(len(polygons)), key=reading_position)

    merged_poly = merge_polygons_geometry(shapes)
    if merged_poly is None or merged_poly.interiors:
        raise PolygonGeometryError("Cannot preserve all regions in a single polygon")
    # Canonical corners are safe only if the result actually fills the rectangle.
    if abs(merged_poly.area - box.width * box.height) <= merged_poly.area * 1e-9:
        merged_points = list(box.corners())
    else:
        merged_points = _orient_ring_clockwise(polygon_exterior(merged_poly))
    clamped = clamp_polygon(merged_points, max_x=max_x, max_y=max_y, min_area=min_area)
    result = Polygon(clamped)
    if any(part.difference(result).area > 1e-8 * part.area for part in shapes):
        raise PolygonGeometryError("Merge would lose part of a region")
    return clamped, order


# --- Centerline and ribbon rail extraction (curved & straight) ---


def _orient_polyline_reading(points: Sequence[Point]) -> list[Point]:
    """Orient a centerline left-to-right (or top-to-bottom when vertical)."""
    pts = [(float(x), float(y)) for x, y in points]
    if len(pts) < 2:
        return pts
    dx = pts[-1][0] - pts[0][0]
    dy = pts[-1][1] - pts[0][1]
    # Medial endpoints can drift sideways by a few pixels on vertical text.
    vertical = abs(dx) <= 0.05 * abs(dy)
    if (dy if vertical else dx) < 0:
        pts.reverse()
    return pts


def _resample_polyline(points: Sequence[Point], count: int) -> list[Point]:
    """Resample ``points`` into ``count`` arc-length-uniform stations."""
    if len(points) < 2 or count < 2:
        return list(points)
    line = LineString(points)
    total = float(line.length)
    if total <= _MIN_SPAN:
        return [points[0], points[-1]]
    result: list[Point] = []
    for index in range(count):
        frac = index / (count - 1)
        pt = line.interpolate(frac * total)
        result.append((float(pt.x), float(pt.y)))
    return result


def _smooth_polyline(points: Sequence[Point], *, passes: int = 2) -> list[Point]:
    """Keep endpoints fixed while lightly smoothing interior stations."""
    if len(points) <= 2:
        return list(points)
    current = list(points)
    for _ in range(passes):
        nxt = [current[0]]
        for idx in range(1, len(current) - 1):
            prev_p = current[idx - 1]
            curr_p = current[idx]
            next_p = current[idx + 1]
            nxt.append(
                (
                    0.25 * prev_p[0] + 0.5 * curr_p[0] + 0.25 * next_p[0],
                    0.25 * prev_p[1] + 0.5 * curr_p[1] + 0.25 * next_p[1],
                )
            )
        nxt.append(current[-1])
        current = nxt
    return current


def _tangent_at(points: Sequence[Point], index: int) -> Point:
    if index <= 0:
        a, b = points[0], points[1]
    elif index >= len(points) - 1:
        a, b = points[-2], points[-1]
    else:
        a, b = points[index - 1], points[index + 1]
    dx = b[0] - a[0]
    dy = b[1] - a[1]
    length = hypot(dx, dy)
    if length <= _EPSILON:
        return (1.0, 0.0)
    return (dx / length, dy / length)


def _dijkstra_farthest(
    adjacency: dict[int, list[tuple[int, float]]], start: int
) -> tuple[int, dict[int, int | None], dict[int, float]]:
    distances: dict[int, float] = {start: 0.0}
    parents: dict[int, int | None] = {start: None}
    heap: list[tuple[float, int]] = [(0.0, start)]
    while heap:
        cost, node = heapq.heappop(heap)
        if cost > distances.get(node, float("inf")):
            continue
        for neighbour, weight in adjacency.get(node, ()):
            nxt = cost + weight
            if nxt < distances.get(neighbour, float("inf")):
                distances[neighbour] = nxt
                parents[neighbour] = node
                heapq.heappush(heap, (nxt, neighbour))
    farthest = max(distances, key=lambda idx: distances[idx])
    return farthest, parents, distances


def _ray_to_boundary(
    shape: Polygon, origin: Point, direction: Point, max_distance: float
) -> Point:
    """Extend a ray from ``origin`` along ``direction`` until it exits ``shape``."""
    end = (
        origin[0] + direction[0] * max_distance,
        origin[1] + direction[1] * max_distance,
    )
    ray = LineString([origin, end])
    clipped = ray.intersection(shape)
    origin_pt = ShapelyPoint(origin)
    best_segment = _nearest_line_part(clipped, origin_pt)
    if best_segment is None:
        return origin
    coords = [(float(x), float(y)) for x, y in best_segment.coords]
    # Pick the endpoint furthest along ``direction``.
    return max(
        coords,
        key=lambda p: (p[0] - origin[0]) * direction[0]
        + (p[1] - origin[1]) * direction[1],
    )


def _nearest_line_part(geom: BaseGeometry, target: ShapelyPoint) -> LineString | None:
    if geom.is_empty:
        return None
    if isinstance(geom, LineString):
        return geom
    candidates: list[LineString] = []
    pending: list[BaseGeometry] = [geom]
    while pending:
        current = pending.pop()
        if isinstance(current, LineString) and not current.is_empty:
            candidates.append(current)
            continue
        pending.extend(_geometry_parts(current))
    if not candidates:
        return None
    return min(candidates, key=lambda seg: float(seg.distance(target)))


def _voronoi_medial_path(shape: Polygon, thickness: float) -> list[Point] | None:
    """Estimate the curved centerline via the discrete Voronoi medial axis."""
    ring = shape.exterior
    perim = float(ring.length)
    if perim <= _MIN_SPAN:
        return None
    step = max(2.0, min(thickness / 3.0, perim / 28.0))
    n_samples = max(28, min(160, int(perim / step)))
    boundary_pts = [ring.interpolate(perim * i / n_samples) for i in range(n_samples)]
    vor_edges = voronoi_polygons(MultiPoint(boundary_pts), only_edges=True)

    shapely.prepare(shape)  # pyright: ignore[reportUnknownMemberType]
    internal: list[LineString] = []
    pending: list[BaseGeometry] = [vor_edges]
    while pending:
        current = pending.pop()
        if isinstance(current, LineString):
            if shape.contains(current):
                internal.append(current)
            continue
        pending.extend(_geometry_parts(current))

    if not internal:
        return None

    # Snap shared Voronoi endpoints to 1e-4 px to build the skeleton graph cleanly.
    node_ids: dict[tuple[int, int], int] = {}
    coords_by_id: list[Point] = []
    adjacency: dict[int, list[tuple[int, float]]] = {}

    def node_id(pt: Point) -> int:
        key = (round(pt[0] * 10_000), round(pt[1] * 10_000))
        existing = node_ids.get(key)
        if existing is not None:
            return existing
        idx = len(coords_by_id)
        node_ids[key] = idx
        coords_by_id.append(pt)
        adjacency[idx] = []
        return idx

    for seg in internal:
        pts = [(float(x), float(y)) for x, y in seg.coords]
        for a, b in zip(pts, pts[1:], strict=False):
            weight = dist(a, b)
            if weight <= _MIN_SPAN:
                continue
            ia = node_id(a)
            ib = node_id(b)
            if ia == ib:
                continue
            adjacency[ia].append((ib, weight))
            adjacency[ib].append((ia, weight))

    if not coords_by_id:
        return None

    # Find the longest shortest-path across the largest connected component.
    visited: set[int] = set()
    best_path: list[int] = []
    best_length = -1.0
    for seed in range(len(coords_by_id)):
        if seed in visited:
            continue
        far_a, _, seen_a = _dijkstra_farthest(adjacency, seed)
        visited.update(seen_a)
        far_b, parents, dists_b = _dijkstra_farthest(adjacency, far_a)
        length = dists_b.get(far_b, 0.0)
        if length > best_length:
            path: list[int] = []
            cursor: int | None = far_b
            while cursor is not None:
                path.append(cursor)
                cursor = parents.get(cursor)
            path.reverse()
            best_length = length
            best_path = path

    if len(best_path) < 2:
        return None

    raw = [coords_by_id[idx] for idx in best_path]
    # Trim short corner bifurcation tails (<= 0.45 * thickness) before extending
    # cleanly out to the end-caps along the interior tangent.
    line = LineString(raw)
    total = float(line.length)
    trim = min(0.45 * thickness, total * 0.2)
    if total > 2.5 * trim and trim > 0.0:
        n_mid = max(6, min(48, int((total - 2.0 * trim) / max(thickness * 0.4, 2.0))))
        trimmed = [
            (
                float(
                    line.interpolate(trim + (total - 2.0 * trim) * i / (n_mid - 1)).x
                ),
                float(
                    line.interpolate(trim + (total - 2.0 * trim) * i / (n_mid - 1)).y
                ),
            )
            for i in range(n_mid)
        ]
    else:
        trimmed = raw

    smoothed = _smooth_polyline(trimmed, passes=2)
    if len(smoothed) < 2:
        return None

    # Extend both tips straight along their end tangents to meet the end-caps.
    t_start = _tangent_at(smoothed, 0)
    t_end = _tangent_at(smoothed, len(smoothed) - 1)
    reach = max(thickness * 2.5, 10.0)
    start_tip = _ray_to_boundary(shape, smoothed[0], (-t_start[0], -t_start[1]), reach)
    end_tip = _ray_to_boundary(shape, smoothed[-1], t_end, reach)

    extended: list[Point] = []
    if dist(start_tip, smoothed[0]) > 0.5:
        extended.append(start_tip)
    extended.extend(smoothed)
    if dist(end_tip, smoothed[-1]) > 0.5:
        extended.append(end_tip)
    return _orient_polyline_reading(extended)


def _cross_section_endpoints(
    shape: Polygon,
    station: Point,
    normal: Point,
    half_span: float,
    fallback_half_thickness: float,
) -> tuple[Point, Point]:
    """Intersect the local perpendicular through ``station`` with ``shape``.

    Returns ``(top_point, bottom_point)`` where ``top`` is along ``-normal`` and
    ``bottom`` is along ``+normal`` (screen-down when reading left-to-right).
    """
    p_top = (station[0] - normal[0] * half_span, station[1] - normal[1] * half_span)
    p_bot = (station[0] + normal[0] * half_span, station[1] + normal[1] * half_span)
    blade = LineString([p_top, p_bot])
    inter = blade.intersection(shape)
    seg = _nearest_line_part(inter, ShapelyPoint(station))
    if seg is None or float(seg.length) <= _MIN_SPAN:
        return (
            (
                station[0] - normal[0] * fallback_half_thickness,
                station[1] - normal[1] * fallback_half_thickness,
            ),
            (
                station[0] + normal[0] * fallback_half_thickness,
                station[1] + normal[1] * fallback_half_thickness,
            ),
        )
    coords = [(float(x), float(y)) for x, y in seg.coords]
    top_pt = min(
        coords,
        key=lambda p: (p[0] - station[0]) * normal[0] + (p[1] - station[1]) * normal[1],
    )
    bot_pt = max(
        coords,
        key=lambda p: (p[0] - station[0]) * normal[0] + (p[1] - station[1]) * normal[1],
    )
    return (top_pt, bot_pt)


def extract_ribbon_rails(
    shape_or_points: Polygon | Sequence[Point],
    *,
    centerline: Sequence[Point] | None = None,
    samples: int | None = None,
) -> RibbonRails | None:
    """Extract paired ``(centerline, top_rail, bottom_rail)`` along a text ribbon."""
    metrics = measure_polygon(shape_or_points, centerline=centerline)
    if metrics is None:
        return None
    shape = metrics.shape
    thickness = metrics.ribbon_thickness

    if centerline is not None and valid_centerline(shape, centerline):
        raw_center = _orient_polyline_reading(centerline)
    elif metrics.is_curved:
        raw_center = _voronoi_medial_path(shape, thickness)
        if raw_center is None:
            raw_center = [
                metrics.box.to_page(-metrics.box.half_major, 0.0),
                metrics.box.to_page(metrics.box.half_major, 0.0),
            ]
    else:
        raw_center = [
            metrics.box.to_page(-metrics.box.half_major, 0.0),
            metrics.box.to_page(metrics.box.half_major, 0.0),
        ]

    arc = polyline_length(raw_center)
    if arc <= _MIN_SPAN:
        return None

    if samples is None:
        if not metrics.is_curved and centerline is None:
            station_count = 2
        else:
            station_count = max(8, min(48, round(arc / max(thickness * 0.45, 4.0)) + 1))
    else:
        station_count = max(2, samples)

    stations = _resample_polyline(raw_center, station_count)
    top_rail: list[Point] = []
    bottom_rail: list[Point] = []
    half_span = max(thickness * 1.75, 8.0)
    fallback_half = thickness / 2.0

    for idx, station in enumerate(stations):
        tx, ty = _tangent_at(stations, idx)
        # Normal rotated +90 deg clockwise on screen (points down when tangent points right).
        normal = (-ty, tx)
        top_pt, bot_pt = _cross_section_endpoints(
            shape, station, normal, half_span, fallback_half
        )
        top_rail.append(top_pt)
        bottom_rail.append(bot_pt)

    # Re-center the stations to the exact midpoint of the extracted rails so slight
    # medial-axis jitter disappears.
    centered = [
        ((t[0] + b[0]) / 2.0, (t[1] + b[1]) / 2.0)
        for t, b in zip(top_rail, bottom_rail, strict=True)
    ]
    # Keep station count & thickness consistent.
    spans = [dist(t, b) for t, b in zip(top_rail, bottom_rail, strict=True)]
    median_span = sorted(spans)[len(spans) // 2] if spans else thickness
    effective_thickness = max(median_span, _MIN_SPAN)
    return RibbonRails(
        centerline=centered,
        top_rail=top_rail,
        bottom_rail=bottom_rail,
        arc_length=polyline_length(centered),
        thickness=effective_thickness,
    )


def estimate_centerline(
    shape_or_points: Polygon | Sequence[Point], *, max_points: int = 16
) -> list[Point] | None:
    """Estimate a compact centerline polyline for a straight or curved polygon."""
    metrics = measure_polygon(shape_or_points)
    if metrics is None:
        return None
    if not metrics.is_curved:
        return [
            metrics.box.to_page(-metrics.box.half_major, 0.0),
            metrics.box.to_page(metrics.box.half_major, 0.0),
        ]
    rails = extract_ribbon_rails(metrics.shape, samples=max(4, min(max_points, 16)))
    if rails is None:
        return None
    return rails.centerline


def _split_with_line(
    shape: Polygon, cut_line: LineString
) -> tuple[Polygon, Polygon] | None:
    pieces = positive_polygons(shapely_split(shape, cut_line))
    if len(pieces) != 2 or any(p.interiors for p in pieces):
        return None
    return pieces[0], pieces[1]


def split_polygon(
    polygon: Sequence[Point],
    *,
    axis: Literal["major", "minor"],
    ratio: float,
    centerline: Sequence[Point] | None = None,
    max_x: float | None = None,
    max_y: float | None = None,
    min_area: float = 0.0,
) -> tuple[list[Point], list[Point]]:
    """Split a straight or curved polygon across ``axis`` at ``ratio`` in (0.1, 0.9)."""
    if not isfinite(ratio) or not 0.1 < ratio < 0.9:
        raise PolygonGeometryError("Split ratio must be between 0.1 and 0.9")
    require_finite(polygon)
    if len(polygon) < 3 or not Polygon(polygon).is_valid:
        raise PolygonGeometryError("Cannot split an invalid region")
    metrics = measure_polygon(polygon, centerline=centerline)
    if metrics is None:
        raise PolygonGeometryError("Region has no area")
    box = metrics.box

    # Fast exact path for rectangular 4-corner shapes (preserves canonical corners).
    exterior = polygon_exterior(metrics.shape)
    if (
        len(exterior) == 4
        and abs(box.width * box.height - metrics.area) <= metrics.area * 1e-9
    ):
        left, right = -box.half_major, box.half_major
        top, bottom = -box.half_minor, box.half_minor
        if axis == "major":
            cut = left + ratio * (right - left)
            first_pts = box.section(left=left, right=cut, top=top, bottom=bottom)
            second_pts = box.section(left=cut, right=right, top=top, bottom=bottom)
        else:
            cut = top + ratio * (bottom - top)
            first_pts = box.section(left=left, right=right, top=top, bottom=cut)
            second_pts = box.section(left=left, right=right, top=cut, bottom=bottom)
        return (
            clamp_polygon(first_pts, max_x=max_x, max_y=max_y, min_area=min_area),
            clamp_polygon(second_pts, max_x=max_x, max_y=max_y, min_area=min_area),
        )

    shape = metrics.shape
    split_result: tuple[Polygon, Polygon] | None = None
    if axis == "major":
        rails = extract_ribbon_rails(shape, centerline=centerline)
        if rails is not None and len(rails.centerline) >= 2:
            cl_line = LineString(rails.centerline)
            target_dist = ratio * float(cl_line.length)
            cut_pt_geom = cl_line.interpolate(target_dist)
            cut_pt = (float(cut_pt_geom.x), float(cut_pt_geom.y))
            eps = min(1.0, float(cl_line.length) * 0.02)
            p_prev = cl_line.interpolate(max(0.0, target_dist - eps))
            p_next = cl_line.interpolate(min(float(cl_line.length), target_dist + eps))
            tx = float(p_next.x - p_prev.x)
            ty = float(p_next.y - p_prev.y)
            t_len = hypot(tx, ty)
            if t_len > _EPSILON:
                tx, ty = tx / t_len, ty / t_len
                normal = (-ty, tx)
                # Build a local blade restricted to the ribbon cross-section at cut_pt
                # so a tight horseshoe arch does not slice its opposite arm.
                span = max(metrics.ribbon_thickness * 2.0, box.height * 1.5, 10.0)
                top_pt, bot_pt = _cross_section_endpoints(
                    shape, cut_pt, normal, span, metrics.ribbon_thickness / 2.0
                )
                blade = LineString(
                    [
                        (top_pt[0] - normal[0] * 2.0, top_pt[1] - normal[1] * 2.0),
                        (bot_pt[0] + normal[0] * 2.0, bot_pt[1] + normal[1] * 2.0),
                    ]
                )
                pieces = _split_with_line(shape, blade)
                if pieces is not None:
                    p_a, p_b = pieces
                    pos_a = float(cl_line.project(ShapelyPoint(interior_point(p_a))))
                    pos_b = float(cl_line.project(ShapelyPoint(interior_point(p_b))))
                    split_result = (p_a, p_b) if pos_a <= pos_b else (p_b, p_a)
        if split_result is None:
            cut_u = -box.half_major + ratio * box.width
            margin = max(box.height, 10.0)
            blade = LineString(
                [
                    box.to_page(cut_u, -box.half_minor - margin),
                    box.to_page(cut_u, box.half_minor + margin),
                ]
            )
            pieces = _split_with_line(shape, blade)
            if pieces is not None:
                p_a, p_b = pieces
                u_a, _ = box.to_local(interior_point(p_a))
                u_b, _ = box.to_local(interior_point(p_b))
                split_result = (p_a, p_b) if u_a <= u_b else (p_b, p_a)
    else:
        rails = (
            extract_ribbon_rails(shape, centerline=centerline)
            if (metrics.is_curved or centerline is not None)
            else None
        )
        if rails is not None and len(rails.top_rail) >= 2:
            divider = [
                (
                    (1.0 - ratio) * t[0] + ratio * b[0],
                    (1.0 - ratio) * t[1] + ratio * b[1],
                )
                for t, b in zip(rails.top_rail, rails.bottom_rail, strict=True)
            ]
            t_start = _tangent_at(divider, 0)
            t_end = _tangent_at(divider, len(divider) - 1)
            pad = max(metrics.ribbon_thickness * 0.5, 4.0)
            extended = [
                (divider[0][0] - t_start[0] * pad, divider[0][1] - t_start[1] * pad),
                *divider,
                (divider[-1][0] + t_end[0] * pad, divider[-1][1] + t_end[1] * pad),
            ]
            pieces = _split_with_line(shape, LineString(extended))
            if pieces is not None:
                p_a, p_b = pieces
                top_mid = ShapelyPoint(rails.top_rail[len(rails.top_rail) // 2])
                d_a = float(p_a.distance(top_mid))
                d_b = float(p_b.distance(top_mid))
                split_result = (p_a, p_b) if d_a <= d_b else (p_b, p_a)
        if split_result is None:
            cut_v = -box.half_minor + ratio * box.height
            margin = max(box.width, 10.0)
            blade = LineString(
                [
                    box.to_page(-box.half_major - margin, cut_v),
                    box.to_page(box.half_major + margin, cut_v),
                ]
            )
            pieces = _split_with_line(shape, blade)
            if pieces is not None:
                p_a, p_b = pieces
                _, v_a = box.to_local(interior_point(p_a))
                _, v_b = box.to_local(interior_point(p_b))
                split_result = (p_a, p_b) if v_a <= v_b else (p_b, p_a)

    if split_result is None:
        raise PolygonGeometryError(
            "Cannot split this contour into two connected regions"
        )
    first, second = (
        clamp_polygon(
            _orient_ring_clockwise(polygon_exterior(part)),
            max_x=max_x,
            max_y=max_y,
            min_area=min_area,
        )
        for part in split_result
    )
    a, b = Polygon(first), Polygon(second)
    tolerance = shape.area * 1e-8
    if (
        a.intersection(b).area > tolerance
        or a.union(b).symmetric_difference(shape).area > tolerance
    ):
        raise PolygonGeometryError("Split would change the region area")
    return first, second


__all__ = [
    "BBox",
    "OrientedBox",
    "Point",
    "PolygonGeometryError",
    "PolygonMetrics",
    "RectCorners",
    "RibbonRails",
    "adjust_polygon",
    "angle_difference",
    "axis_vector",
    "box_to_polygon",
    "clamp_polygon",
    "convex_hull",
    "estimate_centerline",
    "extract_ribbon_rails",
    "interior_point",
    "largest_polygon",
    "measure_polygon",
    "merge_polygons",
    "merge_polygons_geometry",
    "orient_axis",
    "oriented_box",
    "pad_polygon_oriented",
    "polygon_area",
    "polygon_bbox",
    "polygon_exterior",
    "polygon_iou",
    "polygon_overlap",
    "polyline_length",
    "positive_polygons",
    "require_finite",
    "rotate_point",
    "sanitize_polygon",
    "split_polygon",
    "transform_points_in_frame",
    "valid_centerline",
]
