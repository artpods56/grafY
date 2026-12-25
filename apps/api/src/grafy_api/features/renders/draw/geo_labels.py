"""Map feature label placement and drawing on projected pixel coordinates.

Labels are computed after ``camera.project`` so map bearing and rotation are
handled automatically. Each ``(layer_index, feature_index)`` pair gets at most
one label even when a multi-geometry fans out into several draw specs.
"""

import math
from collections.abc import Callable
from dataclasses import dataclass
from typing import TYPE_CHECKING, Literal

from PIL import ImageDraw

from grafy_api.features.renders.draw.primitives import BORDER, SURFACE, TEXT

if TYPE_CHECKING:
    from grafy_api.features.renders.draw.camera import MapCamera
    from grafy_api.features.renders.draw.geo_specs import GeoFeatureSpec, GeoPaneSpec
    from grafy_api.features.renders.draw.primitives import Fonts

MAX_GEO_LABELS = 200
_LABEL_MAX_ID_CHARS = 24
_LABEL_PADDING_X = 5.0
_LABEL_PADDING_Y = 2.0
_LABEL_GAP = 5.0
_PIN_RADIUS = 9.0
# Clipped segment ends closer than this, in pixels, continue one visible run.
_JOIN_TOLERANCE = 1e-6

#: Offset directions around an anchor, tried in order: NE, SE, NW, SW.
_OFFSETS: tuple[tuple[float, float], ...] = (
    (1.0, -1.0),
    (1.0, 1.0),
    (-1.0, -1.0),
    (-1.0, 1.0),
)

type _Box = tuple[float, float, float, float]
type _Point = tuple[float, float]


@dataclass(frozen=True, slots=True)
class _LabelCandidate:
    layer_index: int
    feature_index: int
    text: str
    anchor: _Point
    selected: bool


# ---------------------------------------------------------------------------
# Geometry helpers (all in projected pixel space)
# ---------------------------------------------------------------------------


def _clip_segment_to_rect(
    x0: float, y0: float, x1: float, y1: float, rect: _Box
) -> tuple[float, float, float, float] | None:
    """Liang-Barsky clip of a segment to a rectangle; None when fully outside."""
    rx0, ry0, rx1, ry1 = rect
    dx = x1 - x0
    dy = y1 - y0
    t0, t1 = 0.0, 1.0
    for p, q in (
        (-dx, x0 - rx0),
        (dx, rx1 - x0),
        (-dy, y0 - ry0),
        (dy, ry1 - y0),
    ):
        if p == 0.0:
            if q < 0.0:
                return None
            continue
        r = q / p
        if p < 0.0:
            if r > t1:
                return None
            if r > t0:
                t0 = r
        else:
            if r < t0:
                return None
            if r < t1:
                t1 = r
    return (x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy)


def _clip_ring_to_rect(ring: list[_Point], rect: _Box) -> list[_Point]:
    """Sutherland-Hodgman clip of a polygon ring to a rectangle."""
    rx0, ry0, rx1, ry1 = rect

    def clip_edge(
        points: list[_Point],
        inside: Callable[[_Point], bool],
        intersect: Callable[[_Point, _Point], _Point],
    ) -> list[_Point]:
        result: list[_Point] = []
        for i, current in enumerate(points):
            previous = points[i - 1]
            current_inside = inside(current)
            previous_inside = inside(previous)
            if current_inside:
                if not previous_inside:
                    result.append(intersect(previous, current))
                result.append(current)
            elif previous_inside:
                result.append(intersect(previous, current))
        return result

    def inside_left(p: _Point) -> bool:
        return p[0] >= rx0

    def inside_right(p: _Point) -> bool:
        return p[0] <= rx1

    def inside_top(p: _Point) -> bool:
        return p[1] >= ry0

    def inside_bottom(p: _Point) -> bool:
        return p[1] <= ry1

    def intersect_left(a: _Point, b: _Point) -> _Point:
        t = (rx0 - a[0]) / (b[0] - a[0])
        return (rx0, a[1] + t * (b[1] - a[1]))

    def intersect_right(a: _Point, b: _Point) -> _Point:
        t = (rx1 - a[0]) / (b[0] - a[0])
        return (rx1, a[1] + t * (b[1] - a[1]))

    def intersect_top(a: _Point, b: _Point) -> _Point:
        t = (ry0 - a[1]) / (b[1] - a[1])
        return (a[0] + t * (b[0] - a[0]), ry0)

    def intersect_bottom(a: _Point, b: _Point) -> _Point:
        t = (ry1 - a[1]) / (b[1] - a[1])
        return (a[0] + t * (b[0] - a[0]), ry1)

    points = ring
    for inside, intersect in (
        (inside_left, intersect_left),
        (inside_right, intersect_right),
        (inside_top, intersect_top),
        (inside_bottom, intersect_bottom),
    ):
        if not points:
            break
        points = clip_edge(points, inside, intersect)
    return points


def _ring_area(ring: list[_Point]) -> float:
    area = 0.0
    n = len(ring)
    for i in range(n):
        x0, y0 = ring[i]
        x1, y1 = ring[(i + 1) % n]
        area += x0 * y1 - x1 * y0
    return abs(area) / 2.0


def _ring_centroid(ring: list[_Point]) -> _Point:
    area = 0.0
    cx = 0.0
    cy = 0.0
    n = len(ring)
    for i in range(n):
        x0, y0 = ring[i]
        x1, y1 = ring[(i + 1) % n]
        cross = x0 * y1 - x1 * y0
        area += cross
        cx += (x0 + x1) * cross
        cy += (y0 + y1) * cross
    area *= 0.5
    if abs(area) < 1e-12:
        return (
            sum(p[0] for p in ring) / n,
            sum(p[1] for p in ring) / n,
        )
    return (cx / (6.0 * area), cy / (6.0 * area))


def _point_in_ring(point: _Point, ring: list[_Point]) -> bool:
    """Ray-casting point-in-polygon test."""
    x, y = point
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
            inside = not inside
        j = i
    return inside


def _widest_scanline_midpoint(ring: list[_Point], y: float) -> _Point | None:
    """Midpoint of the widest span inside the ring at height ``y``, if there is one."""
    xs: list[float] = []
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i]
        xj, yj = ring[j]
        if (yi > y) != (yj > y):
            t = (y - yi) / (yj - yi)
            xs.append(xi + t * (xj - xi))
        j = i
    if len(xs) < 2:
        return None
    xs.sort()
    # Even-odd rule: the ring's inside lies between crossings 0-1, 2-3 and so on.
    # The gaps between those spans are outside it.
    best_start, best_end = xs[0], xs[1]
    for k in range(2, len(xs) - 1, 2):
        if xs[k + 1] - xs[k] > best_end - best_start:
            best_start, best_end = xs[k], xs[k + 1]
    midpoint = ((best_start + best_end) / 2.0, y)
    return midpoint if _point_in_ring(midpoint, ring) else None


def _boxes_overlap(a: _Box, b: _Box) -> bool:
    return not (a[2] <= b[0] or b[2] <= a[0] or a[3] <= b[1] or b[3] <= a[1])


# ---------------------------------------------------------------------------
# Anchor selection per feature kind
# ---------------------------------------------------------------------------


def _anchor_for_point(
    specs: list[GeoFeatureSpec], project: Callable[[float, float], _Point], body: _Box
) -> _Point | None:
    """First visible point inside the body across all specs of one feature."""
    for spec in specs:
        for lon, lat in spec.points:
            px, py = project(lon, lat)
            if body[0] <= px <= body[2] and body[1] <= py <= body[3]:
                return (px, py)
    return None


def _visible_runs(points: list[_Point], body: _Box) -> list[list[_Point]]:
    """The contiguous parts of a polyline inside the body."""
    runs: list[list[_Point]] = []
    for (x0, y0), (x1, y1) in zip(points, points[1:], strict=False):
        clipped = _clip_segment_to_rect(x0, y0, x1, y1, body)
        if clipped is None:
            continue
        start = (clipped[0], clipped[1])
        end = (clipped[2], clipped[3])
        if runs and math.dist(runs[-1][-1], start) <= _JOIN_TOLERANCE:
            runs[-1].append(end)
        else:
            runs.append([start, end])
    return runs


def _run_length(run: list[_Point]) -> float:
    return sum(math.dist(a, b) for a, b in zip(run, run[1:], strict=False))


def _point_along(run: list[_Point], distance: float) -> _Point:
    """The point ``distance`` along a polyline from its start."""
    for a, b in zip(run, run[1:], strict=False):
        length = math.dist(a, b)
        if distance <= length and length > 0.0:
            share = distance / length
            return (a[0] + share * (b[0] - a[0]), a[1] + share * (b[1] - a[1]))
        distance -= length
    return run[-1]


def _anchor_for_line(
    specs: list[GeoFeatureSpec], project: Callable[[float, float], _Point], body: _Box
) -> _Point | None:
    """Midpoint along the arc length of the longest visible clipped run."""
    best_length = 0.0
    best_run: list[_Point] | None = None
    for spec in specs:
        points = [project(lon, lat) for lon, lat in spec.points]
        for run in _visible_runs(points, body):
            length = _run_length(run)
            if length > best_length:
                best_length = length
                best_run = run
    if best_run is None:
        return None
    return _point_along(best_run, best_length / 2.0)


def _anchor_for_polygon(
    specs: list[GeoFeatureSpec], project: Callable[[float, float], _Point], body: _Box
) -> _Point | None:
    """Centroid of the largest visible clipped outer ring; scanline fallback."""
    best_area = 0.0
    best_ring: list[_Point] | None = None
    for spec in specs:
        if not spec.rings:
            continue
        outer = [project(lon, lat) for lon, lat in spec.rings[0]]
        if len(outer) < 3:
            continue
        clipped = _clip_ring_to_rect(outer, body)
        if len(clipped) < 3:
            continue
        area = _ring_area(clipped)
        if area > best_area:
            best_area = area
            best_ring = clipped
    if best_ring is None:
        return None
    centroid = _ring_centroid(best_ring)
    if _point_in_ring(centroid, best_ring):
        return centroid
    # Concave polygon: the centroid falls outside. Take the widest inside span
    # at its height, else at the middle of the ring's bounding box.
    ys = [p[1] for p in best_ring]
    for y in (centroid[1], (min(ys) + max(ys)) / 2.0):
        fallback = _widest_scanline_midpoint(best_ring, y)
        if fallback is not None:
            return fallback
    return centroid


def _anchor_for_feature(
    specs: list[GeoFeatureSpec], project: Callable[[float, float], _Point], body: _Box
) -> _Point | None:
    """Anchor for one feature across all its fanned-out draw specs."""
    kinds = {spec.kind for spec in specs}
    if "point" in kinds:
        anchor = _anchor_for_point(specs, project, body)
        if anchor is not None:
            return anchor
    if "line" in kinds:
        anchor = _anchor_for_line(specs, project, body)
        if anchor is not None:
            return anchor
    if "polygon" in kinds:
        return _anchor_for_polygon(specs, project, body)
    return None


# ---------------------------------------------------------------------------
# Label text formatting
# ---------------------------------------------------------------------------


def _format_label_text(
    layer_index: int,
    feature_index: int,
    feature_id: str | None,
    mode: Literal["index", "id"],
    layer_count: int,
) -> str:
    if mode == "id" and feature_id is not None:
        if len(feature_id) > _LABEL_MAX_ID_CHARS:
            text = feature_id[:_LABEL_MAX_ID_CHARS] + "…"
        else:
            text = feature_id
        if layer_count > 1:
            return f"L{layer_index + 1}:{text}"
        return text
    text = f"#{feature_index}"
    if layer_count > 1:
        return f"L{layer_index + 1}{text}"
    return text


# ---------------------------------------------------------------------------
# Candidate building and placement
# ---------------------------------------------------------------------------


def _build_candidates(
    spec: GeoPaneSpec,
    project: Callable[[float, float], _Point],
    body: _Box,
) -> list[_LabelCandidate]:
    """One candidate per (layer_index, feature_index) with a visible anchor."""
    mode = spec.label_features
    if mode == "none":
        return []
    layer_count = len(spec.layers)
    candidates: list[_LabelCandidate] = []
    for layer_index, layer in enumerate(spec.layers):
        # Group fanned-out specs by feature index.
        groups: dict[int, list[GeoFeatureSpec]] = {}
        for feature in layer.features:
            groups.setdefault(feature.index, []).append(feature)
        for feature_index in sorted(groups):
            specs = groups[feature_index]
            anchor = _anchor_for_feature(specs, project, body)
            if anchor is None:
                continue
            feature_id = next(
                (s.feature_id for s in specs if s.feature_id is not None), None
            )
            text = _format_label_text(
                layer_index, feature_index, feature_id, mode, layer_count
            )
            candidates.append(
                _LabelCandidate(
                    layer_index=layer_index,
                    feature_index=feature_index,
                    text=text,
                    anchor=anchor,
                    selected=feature_index in spec.selected_indices,
                )
            )
    return candidates


def _candidate_pin_boxes(
    spec: GeoPaneSpec, project: Callable[[float, float], _Point]
) -> list[_Box]:
    """Bounding boxes of the numbered candidate pins drawn on the map."""
    boxes: list[_Box] = []
    for candidate in spec.candidates:
        if candidate.lon is None or candidate.lat is None:
            continue
        px, py = project(candidate.lon, candidate.lat)
        boxes.append(
            (px - _PIN_RADIUS, py - _PIN_RADIUS, px + _PIN_RADIUS, py + _PIN_RADIUS)
        )
    return boxes


def _try_place_label(
    draw: ImageDraw.ImageDraw,
    candidate: _LabelCandidate,
    body: _Box,
    placed: list[_Box],
    pin_boxes: list[_Box],
    fonts: Fonts,
) -> _Box | None:
    """First offset whose label box fits the body and clears all obstacles."""
    text_width = draw.textlength(candidate.text, font=fonts.small)
    bbox = fonts.small.getbbox(candidate.text)
    text_height = float(bbox[3] - bbox[1]) if bbox else 10.0
    box_w = text_width + 2.0 * _LABEL_PADDING_X
    box_h = text_height + 2.0 * _LABEL_PADDING_Y
    ax, ay = candidate.anchor
    bx0, by0, bx1, by1 = body

    for dx, dy in _OFFSETS:
        label_x = ax + _LABEL_GAP if dx > 0 else ax - _LABEL_GAP - box_w
        label_y = ay + _LABEL_GAP if dy > 0 else ay - _LABEL_GAP - box_h
        box: _Box = (label_x, label_y, label_x + box_w, label_y + box_h)
        if box[0] < bx0 or box[1] < by0 or box[2] > bx1 or box[3] > by1:
            continue
        if any(_boxes_overlap(box, other) for other in placed):
            continue
        if any(_boxes_overlap(box, pin) for pin in pin_boxes):
            continue
        return box
    return None


def _draw_label_pill(
    draw: ImageDraw.ImageDraw, box: _Box, text: str, fonts: Fonts
) -> None:
    """A crisp white rounded pill with a subtle border and TEXT-colored label."""
    draw.rounded_rectangle(
        box,
        radius=4,
        fill=SURFACE,
        outline=BORDER,
        width=1,
    )
    bbox = fonts.small.getbbox(text)
    text_height = float(bbox[3] - bbox[1]) if bbox else 10.0
    text_y = box[1] + (box[3] - box[1] - text_height) / 2.0 - (bbox[1] if bbox else 0.0)
    draw.text((box[0] + _LABEL_PADDING_X, text_y), text, font=fonts.small, fill=TEXT)


# ---------------------------------------------------------------------------
# Public entry point
# ---------------------------------------------------------------------------


def draw_feature_labels(
    draw: ImageDraw.ImageDraw,
    spec: GeoPaneSpec,
    camera: MapCamera,
    body_width: int,
    body_height: int,
    fonts: Fonts,
) -> tuple[int, int]:
    """Draw feature labels on the map body.

    Returns ``(drawn_count, visible_candidate_count)``. When labels were
    skipped due to collision or the cap, ``drawn_count < visible_candidate_count``.
    """
    if spec.label_features == "none":
        return (0, 0)

    body: _Box = (0.0, 0.0, float(body_width), float(body_height))
    project = camera.project
    pin_boxes = _candidate_pin_boxes(spec, project)
    candidates = _build_candidates(spec, project, body)

    # Selected features first, then (layer_index, feature_index) ascending.
    candidates.sort(key=lambda c: (not c.selected, c.layer_index, c.feature_index))

    placed: list[_Box] = []
    drawn = 0
    for candidate in candidates:
        if drawn >= MAX_GEO_LABELS:
            break
        box = _try_place_label(draw, candidate, body, placed, pin_boxes, fonts)
        if box is None:
            continue
        _draw_label_pill(draw, box, candidate.text, fonts)
        placed.append(box)
        drawn += 1

    return (drawn, len(candidates))


__all__ = ["MAX_GEO_LABELS", "draw_feature_labels"]
