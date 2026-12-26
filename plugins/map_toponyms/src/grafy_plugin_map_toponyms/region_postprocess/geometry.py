"""Measure and join text-region polygons in page pixel space.

Core 2D polygon primitives live in ``grafy_core.raster.polygons``; this module
holds postprocessing-specific helpers (letter-height estimation, pair reading
axes, baseline gap/offset, text joining, and output shaping).
"""

from collections.abc import Sequence
from math import floor, hypot

from grafy_core.contracts.ocr import PixelPoint, TextRegion
from grafy_core.raster.polygons import (
    OrientedBox,
    PolygonGeometryError,
    angle_difference,
    axis_vector,
    clamp_polygon as core_clamp_polygon,
    measure_polygon as core_measure_polygon,
    merge_polygons_geometry,
    orient_axis,
    oriented_box,
    pad_polygon_oriented as core_pad_polygon_oriented,
    polygon_exterior,
    sanitize_polygon,
)
from shapely import Polygon

from grafy_plugin_map_toponyms.region_postprocess.types import (
    PolygonShape,
    RectCorners,
    RegionBox,
)

# Word-like boxes are wider than this many times their ribbon thickness.
_ELONGATED_ASPECT = 2.2
_ELONGATED_SAMPLE = 4
# Heights above this multiple of the median are captions or watermarks.
_HEIGHT_CAP_FACTOR = 2.5
_LETTER_HEIGHT_PERCENTILE = 75.0


def _percentile(values: Sequence[float], percentile: float) -> float:
    ordered = sorted(values)
    if not ordered:
        return 0.0
    rank = (percentile / 100.0) * (len(ordered) - 1)
    lower = floor(rank)
    upper = min(lower + 1, len(ordered) - 1)
    share = rank - lower
    return ordered[lower] * (1.0 - share) + ordered[upper] * share


def _dot(point: tuple[float, float], axis: tuple[float, float]) -> float:
    return point[0] * axis[0] + point[1] * axis[1]


def _text_axis(
    members: Sequence[RegionBox], axis: tuple[float, float] | None
) -> tuple[float, float]:
    if axis is not None:
        return axis
    if members:
        return axis_vector(members[0].angle)
    return (1.0, 0.0)


def rotated_corners(shape: Polygon) -> RectCorners | None:
    """Return four finite corners of the minimum rotated rectangle."""
    try:
        return oriented_box(shape).corners()
    except PolygonGeometryError:
        return None


def measure_polygon(
    shape: Polygon, *, region: TextRegion, was_merged: bool = False
) -> RegionBox | None:
    """Measure both the oriented box and curved ribbon thickness of a polygon."""
    metrics = core_measure_polygon(shape, centerline=region.centerline)
    if metrics is None:
        return None
    box = metrics.box
    return RegionBox(
        region=region,
        polygon=metrics.shape,
        corners=box.corners(),
        width=box.width,
        height=box.height,
        angle=box.angle_deg,
        center=box.center,
        area=metrics.area,
        aspect=box.aspect,
        ribbon_thickness=metrics.ribbon_thickness,
        arc_length=metrics.arc_length,
        is_curved=metrics.is_curved,
        was_merged=was_merged,
    )


def measure_region(region: TextRegion) -> RegionBox | None:
    """Sanitize a text region and measure its geometry."""
    shape = sanitize_polygon(region.polygon)
    if shape is None:
        return None
    return measure_polygon(shape, region=region, was_merged=False)


def estimate_letter_height(boxes: Sequence[RegionBox]) -> float:
    """Estimate the typical letter height in pixels using curve-aware thickness."""
    if not boxes:
        return 0.0
    heights: list[float] = []
    elongated: list[float] = []
    for box in boxes:
        heights.append(box.ribbon_thickness)
        if box.effective_aspect >= _ELONGATED_ASPECT:
            elongated.append(box.ribbon_thickness)
    if len(elongated) >= _ELONGATED_SAMPLE:
        median = _percentile(elongated, 50.0)
        trimmed = [
            height for height in elongated if height <= _HEIGHT_CAP_FACTOR * median
        ]
        if len(trimmed) >= _ELONGATED_SAMPLE:
            return _percentile(trimmed, 50.0)
        return median
    return _percentile(heights, _LETTER_HEIGHT_PERCENTILE)


def is_square_box(box: RegionBox, square_aspect_threshold: float) -> bool:
    """Return whether the box is shorter than an elongated word."""
    return box.effective_aspect < square_aspect_threshold


def average_axis(first_angle: float, second_angle: float) -> tuple[float, float]:
    """Average two line directions without cancelling near-vertical text."""
    first_x, first_y = axis_vector(first_angle)
    second_x, second_y = axis_vector(second_angle)
    # A line has no preferred direction. Flip the second vector onto the first
    # half-plane so -85 degrees and +85 degrees meet near 90 degrees.
    if first_x * second_x + first_y * second_y < 0.0:
        second_x = -second_x
        second_y = -second_y
    dx = first_x + second_x
    dy = first_y + second_y
    length = hypot(dx, dy)
    if length == 0.0:
        return orient_axis(first_x, first_y)
    return orient_axis(dx / length, dy / length)


def pair_reading_axis(
    first: RegionBox, second: RegionBox, square_aspect_threshold: float
) -> tuple[float, float]:
    """Return the reading direction shared by two boxes."""
    first_elongated = not is_square_box(first, square_aspect_threshold)
    second_elongated = not is_square_box(second, square_aspect_threshold)
    if first_elongated and second_elongated:
        return average_axis(first.angle, second.angle)
    if first_elongated:
        return axis_vector(first.angle)
    if second_elongated:
        return axis_vector(second.angle)
    dx = second.center[0] - first.center[0]
    dy = second.center[1] - first.center[1]
    length = hypot(dx, dy)
    if length == 0.0:
        return axis_vector(first.angle)
    return orient_axis(dx / length, dy / length)


def project_interval(
    points: Sequence[tuple[float, float]], axis: tuple[float, float]
) -> tuple[float, float]:
    """Return the minimum and maximum projection of points onto an axis."""
    if not points:
        return 0.0, 0.0
    low = _dot(points[0], axis)
    high = low
    for point in points[1:]:
        projected = _dot(point, axis)
        if projected < low:
            low = projected
        elif projected > high:
            high = projected
    return low, high


def projected_thickness(
    points: Sequence[tuple[float, float]], axis: tuple[float, float]
) -> float:
    """Return the extent of points along the axis normal."""
    normal = (-axis[1], axis[0])
    low, high = project_interval(points, normal)
    return high - low


def baseline_gap(
    first_corners: Sequence[tuple[float, float]],
    second_corners: Sequence[tuple[float, float]],
    axis: tuple[float, float],
) -> float:
    """Return the gap between two boxes along an axis, or 0 when they overlap."""
    first_start, first_end = project_interval(first_corners, axis)
    second_start, second_end = project_interval(second_corners, axis)
    return max(0.0, max(first_start, second_start) - min(first_end, second_end))


def baseline_offset(
    first_center: tuple[float, float],
    second_center: tuple[float, float],
    axis: tuple[float, float],
) -> float:
    """Return the perpendicular distance between two centers."""
    dx = second_center[0] - first_center[0]
    dy = second_center[1] - first_center[1]
    return abs(dx * -axis[1] + dy * axis[0])


def merge_scores(regions: Sequence[TextRegion]) -> float | None:
    """Return the highest detection score, or None when every score is missing."""
    best: float | None = None
    for region in regions:
        score = region.score
        if score is None:
            continue
        if best is None or score > best:
            best = score
    return best


def merge_texts(
    members: Sequence[RegionBox],
    *,
    axis: tuple[float, float] | None = None,
    separator: str = " ",
) -> str | None:
    """Join member text in reading order, skipping blanks and consecutive repeats."""
    reading = _text_axis(members, axis)

    def projection(box: RegionBox) -> float:
        return _dot(box.center, reading)

    parts: list[str] = []
    for box in sorted(members, key=projection):
        text = box.region.text
        if text is None:
            continue
        stripped = text.strip()
        if not stripped or (parts and parts[-1] == stripped):
            continue
        parts.append(stripped)
    if not parts:
        return None
    return separator.join(parts)


def clamp_polygon(
    points: Sequence[tuple[float, float]],
    *,
    max_x: float | None = None,
    max_y: float | None = None,
) -> list[PixelPoint] | None:
    """Clamp coordinates onto the page and return None if the ring collapses."""
    try:
        return core_clamp_polygon(points, max_x=max_x, max_y=max_y)
    except PolygonGeometryError:
        return None


def merge_boxes(
    members: Sequence[RegionBox],
    *,
    axis: tuple[float, float] | None = None,
    text_separator: str = " ",
) -> RegionBox | None:
    """Union member polygons into one measured text region, preserving curvature."""
    if not members:
        return None
    merged_poly = merge_polygons_geometry([member.polygon for member in members])
    if merged_poly is None:
        return None
    clamped = clamp_polygon(polygon_exterior(merged_poly))
    if clamped is None:
        return None
    score = merge_scores([member.region for member in members])
    reading = axis
    if reading is None:
        try:
            reading = oriented_box(merged_poly).major_axis
        except PolygonGeometryError:
            return None
    text = merge_texts(members, axis=reading, separator=text_separator)
    merged_region = TextRegion(polygon=clamped, text=text, score=score)
    return measure_polygon(merged_poly, region=merged_region, was_merged=True)


def pad_polygon_oriented(
    points: Sequence[tuple[float, float]],
    *,
    center: tuple[float, float],
    angle: float,
    width: float,
    height: float,
    pad_along_px: float,
    pad_across_px: float,
) -> list[tuple[float, float]]:
    """Scale a polygon about its center along and across its reading axis."""
    if (pad_along_px == 0.0 and pad_across_px == 0.0) or width <= 0.0 or height <= 0.0:
        return list(points)
    major = axis_vector(angle)
    minor = (-major[1], major[0])
    frame = OrientedBox(
        center=center,
        major_axis=major,
        minor_axis=minor,
        half_major=width / 2.0,
        half_minor=height / 2.0,
    )
    return core_pad_polygon_oriented(
        points,
        box=frame,
        pad_along_px=pad_along_px,
        pad_across_px=pad_across_px,
    )


def _hull_points(box: RegionBox) -> list[tuple[float, float]]:
    hull = box.polygon.convex_hull
    if isinstance(hull, Polygon):
        points = polygon_exterior(hull)
        if len(points) >= 3:
            return points
    return list(box.corners)


def _simplified_points(box: RegionBox, tolerance: float) -> list[tuple[float, float]]:
    simplified = box.polygon.simplify(tolerance, preserve_topology=True)
    if isinstance(simplified, Polygon):
        points = polygon_exterior(simplified)
        if len(points) >= 3:
            return points
    return polygon_exterior(box.polygon)


def _polygon_points(
    box: RegionBox, polygon_shape: PolygonShape, simplify_tolerance_px: float
) -> list[tuple[float, float]]:
    if polygon_shape == "oriented_rect":
        # Rotated corners can sit slightly outside polygon.bounds.
        # clamp_polygon applies the page limits.
        return list(box.corners)
    if polygon_shape == "convex_hull":
        return _hull_points(box)
    if polygon_shape == "keep_original":
        # Preserve the sanitized (or merged) contour directly — including curved ribbons.
        return polygon_exterior(box.polygon)
    return _simplified_points(box, simplify_tolerance_px)


def shape_polygon(
    box: RegionBox,
    *,
    polygon_shape: PolygonShape,
    pad_along_px: float = 0.0,
    pad_across_px: float = 0.0,
    simplify_tolerance_px: float = 1.5,
    max_x: float | None = None,
    max_y: float | None = None,
) -> list[PixelPoint] | None:
    """Build the output ring for one measured box."""
    points = _polygon_points(box, polygon_shape, simplify_tolerance_px)
    if pad_along_px > 0.0 or pad_across_px > 0.0:
        points = pad_polygon_oriented(
            points,
            center=box.center,
            angle=box.angle,
            width=box.width,
            height=box.height,
            pad_along_px=pad_along_px,
            pad_across_px=pad_across_px,
        )
    return clamp_polygon(points, max_x=max_x, max_y=max_y)


def reading_order_key(region: TextRegion) -> tuple[float, float]:
    """Sort key of the smallest y, then the smallest x."""
    return (
        min(y for _, y in region.polygon),
        min(x for x, _ in region.polygon),
    )


__all__ = [
    "angle_difference",
    "average_axis",
    "axis_vector",
    "baseline_gap",
    "baseline_offset",
    "clamp_polygon",
    "estimate_letter_height",
    "is_square_box",
    "measure_polygon",
    "measure_region",
    "merge_boxes",
    "merge_polygons_geometry",
    "merge_scores",
    "merge_texts",
    "pad_polygon_oriented",
    "pair_reading_axis",
    "project_interval",
    "projected_thickness",
    "reading_order_key",
    "rotated_corners",
    "sanitize_polygon",
    "shape_polygon",
]
