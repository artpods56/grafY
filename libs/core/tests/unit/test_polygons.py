from math import cos, dist, inf, nan, pi, radians, sin

import pytest
from grafy_core.contracts.ocr import TextRegion
from grafy_core.raster.polygons import (
    Point,
    PolygonGeometryError,
    adjust_polygon,
    angle_difference,
    box_to_polygon,
    clamp_polygon,
    convex_hull,
    estimate_centerline,
    extract_ribbon_rails,
    interior_point,
    measure_polygon,
    merge_polygons,
    oriented_box,
    polygon_area,
    polygon_bbox,
    polygon_iou,
    polyline_length,
    sanitize_polygon,
    split_polygon,
)
from shapely import Point as ShapelyPoint, Polygon


def near(
    expected: float | tuple[float, ...],
    *,
    abs: float | None = None,
    rel: float | None = None,
) -> object:
    return pytest.approx(expected, rel=rel, abs=abs)  # pyright: ignore[reportUnknownMemberType]


def _arch_ribbon(
    *,
    center: Point = (300.0, 300.0),
    radius: float = 100.0,
    thickness: float = 30.0,
    start_deg: float = 180.0,
    end_deg: float = 0.0,
    steps: int = 16,
) -> list[Point]:
    """Curved semicircular/arc text ribbon (y down; 180->0 arcs over top)."""
    r_outer = radius + thickness / 2.0
    r_inner = radius - thickness / 2.0
    angles = [
        radians(start_deg + (end_deg - start_deg) * i / steps) for i in range(steps + 1)
    ]
    outer = [
        (center[0] + r_outer * cos(a), center[1] - r_outer * sin(a)) for a in angles
    ]
    inner = [
        (center[0] + r_inner * cos(a), center[1] - r_inner * sin(a))
        for a in reversed(angles)
    ]
    return outer + inner


def _s_curve_ribbon(
    *,
    x0: float = 100.0,
    y0: float = 200.0,
    length: float = 240.0,
    amplitude: float = 40.0,
    thickness: float = 26.0,
    steps: int = 20,
) -> list[Point]:
    top: list[Point] = []
    bottom: list[Point] = []
    half = thickness / 2.0
    for i in range(steps + 1):
        t = i / steps
        x = x0 + t * length
        y = y0 + amplitude * sin(2.0 * pi * t)
        dy_dx = (amplitude * 2.0 * pi / length) * cos(2.0 * pi * t)
        norm = (1.0 + dy_dx * dy_dx) ** 0.5
        nx = -dy_dx / norm
        ny = 1.0 / norm
        top.append((x - nx * half, y - ny * half))
        bottom.append((x + nx * half, y + ny * half))
    return top + list(reversed(bottom))


def test_text_region_centerline_contract_is_optional_and_strict() -> None:
    plain = TextRegion(polygon=[(0.0, 0.0), (10.0, 0.0), (10.0, 5.0)])
    assert plain.centerline is None

    curved = TextRegion(
        polygon=[(0.0, 0.0), (50.0, 0.0), (50.0, 10.0), (0.0, 10.0)],
        centerline=[(0.0, 5.0), (25.0, 2.0), (50.0, 5.0)],
    )
    assert curved.centerline == [(0.0, 5.0), (25.0, 2.0), (50.0, 5.0)]
    dumped = TextRegion.model_validate(curved.model_dump(mode="json"))
    assert dumped == curved

    with pytest.raises(ValueError):
        TextRegion(
            polygon=[(0.0, 0.0), (10.0, 0.0), (10.0, 5.0)],
            centerline=[(5.0, 5.0)],
        )


def test_sanitize_polygon_repairs_self_intersecting_bowtie_to_largest_lobe() -> None:
    # Big lobe (0..100, 0..100) crossing into small lobe (100..110, 45..55).
    bowtie = [
        (0.0, 0.0),
        (100.0, 100.0),
        (100.0, 0.0),
        (0.0, 100.0),
    ]
    shape = sanitize_polygon(bowtie)
    assert shape is not None
    assert shape.is_valid
    assert shape.area == near(2500.0, abs=1.0)


@pytest.mark.parametrize(
    "points",
    [
        [(0.0, 0.0), (10.0, 0.0)],
        [(0.0, 0.0), (5.0, 5.0), (10.0, 10.0)],
        [(0.0, 0.0), (nan, 0.0), (10.0, 10.0)],
        [(0.0, 0.0), (inf, 0.0), (10.0, 10.0)],
    ],
)
def test_sanitize_polygon_returns_none_for_degenerate_or_non_finite(
    points: list[Point],
) -> None:
    assert sanitize_polygon(points) is None


def test_measure_polygon_straight_rectangle_is_exact() -> None:
    rect = [(100.0, 100.0), (300.0, 100.0), (300.0, 140.0), (100.0, 140.0)]
    metrics = measure_polygon(rect)
    assert metrics is not None
    assert metrics.is_curved is False
    assert metrics.solidity == near(1.0, abs=1e-6)
    assert metrics.ribbon_thickness == near(40.0, abs=1e-6)
    assert metrics.arc_length == near(200.0, abs=1e-6)
    assert metrics.interior_point == near((200.0, 120.0), abs=1e-6)


def test_measure_polygon_curved_arch_measures_true_ribbon_thickness_and_interior_point() -> (
    None
):
    arch = _arch_ribbon(radius=100.0, thickness=30.0, start_deg=180.0, end_deg=0.0)
    metrics = measure_polygon(arch)
    assert metrics is not None
    assert metrics.is_curved is True
    # OBB height is ~115px (radius + thickness/2), almost 4x the true 30px height.
    assert metrics.box.height > 105.0
    # True ribbon thickness stays near 30px so curved labels are not dropped as watermarks.
    assert metrics.ribbon_thickness == near(30.0, abs=2.5)
    assert metrics.arc_length == near(pi * 100.0, rel=0.08)

    # Centroid of a 180-degree arch falls in empty space below the band, whereas
    # interior_point must sit strictly inside the polygon.
    assert not metrics.shape.contains(metrics.shape.centroid)
    assert metrics.shape.contains(ShapelyPoint(metrics.interior_point))


def test_measure_polygon_giant_circle_watermark_keeps_large_thickness() -> None:
    circle = [
        (500.0 + 100.0 * cos(2.0 * pi * i / 48), 500.0 + 100.0 * sin(2.0 * pi * i / 48))
        for i in range(48)
    ]
    metrics = measure_polygon(circle)
    assert metrics is not None
    assert metrics.is_curved is False
    assert metrics.ribbon_thickness == near(200.0, abs=2.0)


def test_extract_ribbon_rails_handles_180_degree_arch_and_s_curve() -> None:
    arch = _arch_ribbon(radius=100.0, thickness=30.0, start_deg=180.0, end_deg=0.0)
    rails = extract_ribbon_rails(arch)
    assert rails is not None
    assert len(rails.centerline) >= 8
    # Oriented left to right along the arch.
    assert rails.centerline[0][0] < rails.centerline[-1][0]
    assert rails.arc_length == near(pi * 100.0, rel=0.12)
    assert rails.thickness == near(30.0, abs=4.0)
    # Every centerline station lies inside the arch.
    shape = Polygon(arch)
    for point in rails.centerline[1:-1]:
        assert shape.buffer(1.0).contains(ShapelyPoint(point))

    # Also works on an S-curve with an odd number of vertices (remove 1 vertex).
    s_curve = _s_curve_ribbon()[:-1]
    assert len(s_curve) % 2 == 1
    s_rails = extract_ribbon_rails(s_curve)
    assert s_rails is not None
    assert s_rails.centerline[0][0] < s_rails.centerline[-1][0]
    assert s_rails.thickness == near(26.0, abs=4.5)


def test_estimate_centerline_handles_straight_and_curved() -> None:
    rect = [(10.0, 20.0), (110.0, 20.0), (110.0, 50.0), (10.0, 50.0)]
    straight_cl = estimate_centerline(rect)
    assert straight_cl is not None
    assert len(straight_cl) == 2
    assert straight_cl[0] == near((10.0, 35.0), abs=1e-6)
    assert straight_cl[1] == near((110.0, 35.0), abs=1e-6)

    arch = _arch_ribbon(radius=90.0, thickness=24.0)
    curved_cl = estimate_centerline(arch)
    assert curved_cl is not None
    assert len(curved_cl) >= 4
    assert polyline_length(curved_cl) > 220.0


def test_merge_polygons_preserves_curved_contour_instead_of_flattening_to_obb() -> None:
    left_arc = _arch_ribbon(radius=100.0, thickness=28.0, start_deg=180.0, end_deg=85.0)
    right_arc = _arch_ribbon(radius=100.0, thickness=28.0, start_deg=95.0, end_deg=0.0)

    merged, order = merge_polygons(
        [right_arc, left_arc], max_x=1000.0, max_y=1000.0, min_area=1.0
    )

    assert order == [1, 0]
    assert len(merged) > 8
    metrics = measure_polygon(merged)
    assert metrics is not None
    assert metrics.is_curved is True
    # Hollow arch interior stays empty (not flattened into a giant solid box).
    assert not metrics.shape.contains(ShapelyPoint(300.0, 290.0))


def test_merge_disjoint_curved_arcs_bridges_gap_without_filling_arch() -> None:
    left_arc = _arch_ribbon(
        radius=100.0, thickness=28.0, start_deg=180.0, end_deg=105.0
    )
    right_arc = _arch_ribbon(radius=100.0, thickness=28.0, start_deg=75.0, end_deg=0.0)

    merged, order = merge_polygons(
        [right_arc, left_arc], max_x=1000.0, max_y=1000.0, min_area=1.0
    )

    assert order == [1, 0]
    shape = sanitize_polygon(merged)
    assert shape is not None
    for part in (left_arc, right_arc):
        assert Polygon(part).difference(shape).area < 1e-6
    # The empty space under the arch remains outside the merged polygon!
    assert not shape.contains(ShapelyPoint(300.0, 280.0))


def test_split_curved_arch_along_major_and_minor_preserves_curves() -> None:
    arch = _arch_ribbon(radius=100.0, thickness=30.0, start_deg=180.0, end_deg=0.0)
    original_area = polygon_area(arch)

    first, second = split_polygon(
        arch, axis="major", ratio=0.5, max_x=1000.0, max_y=1000.0, min_area=1.0
    )
    p1 = sanitize_polygon(first)
    p2 = sanitize_polygon(second)
    assert p1 is not None and p2 is not None
    # Area is conserved and each half stays left vs right without cutting the far arm.
    assert p1.area + p2.area == near(original_area, rel=0.05)
    assert interior_point(p1)[0] < interior_point(p2)[0]
    assert len(first) > 4 and len(second) > 4

    top_half, bot_half = split_polygon(
        arch, axis="minor", ratio=0.5, max_x=1000.0, max_y=1000.0, min_area=1.0
    )
    t_poly = sanitize_polygon(top_half)
    b_poly = sanitize_polygon(bot_half)
    assert t_poly is not None and b_poly is not None
    assert t_poly.area + b_poly.area == near(original_area, rel=0.05)
    # Outer (upper) arch piece sits further from center than inner (lower) arch piece.
    assert dist(interior_point(t_poly), (300.0, 300.0)) > dist(
        interior_point(b_poly), (300.0, 300.0)
    )


def test_polygon_iou_distinguishes_concave_shapes_unlike_convex_hull_iou() -> None:
    arch = _arch_ribbon(radius=100.0, thickness=24.0, start_deg=180.0, end_deg=0.0)
    # A box sitting wholly inside the hollow space under the arch overlaps the
    # arch's convex hull heavily, yet has ZERO actual overlap with the arch.
    under_box = [(240.0, 240.0), (360.0, 240.0), (360.0, 290.0), (240.0, 290.0)]
    assert polygon_iou(arch, under_box) == 0.0
    assert polygon_iou(arch, arch) == near(1.0)


def test_clamp_rejects_past_the_corner_and_preserves_valid_shapes() -> None:
    past_corner = [(-100.0, 50.0), (50.0, -100.0), (-100.0, -100.0)]
    with pytest.raises(PolygonGeometryError):
        clamp_polygon(past_corner, max_x=100.0, max_y=100.0, min_area=1.0)

    clamped = clamp_polygon(
        [(-10.0, 10.0), (50.0, 10.0), (50.0, 40.0), (-10.0, 40.0)],
        max_x=100.0,
        max_y=100.0,
        min_area=1.0,
    )
    assert clamped == [(0.0, 10.0), (50.0, 10.0), (50.0, 40.0), (0.0, 40.0)]


def test_basic_utilities_angle_diff_box_adjust_bbox_hull() -> None:
    assert angle_difference(-85.0, 85.0) == near(10.0)
    assert angle_difference(0.0, 90.0) == near(90.0)
    assert polygon_bbox([(1.0, 2.0), (5.0, 8.0), (3.0, 4.0)]) == (1.0, 2.0, 5.0, 8.0)
    hull = convex_hull([(0.0, 0.0), (10.0, 0.0), (5.0, 0.0), (10.0, 10.0), (0.0, 10.0)])
    assert len(hull) == 4
    poly = box_to_polygon((100.0, 100.0, 300.0, 140.0), max_x=1000.0, max_y=1000.0)
    box = oriented_box(poly)
    assert (box.width, box.height) == near((200.0, 40.0))
    moved = adjust_polygon(
        poly,
        dx=10.0,
        dy=-5.0,
        expand_left=0.0,
        expand_right=20.0,
        expand_top=0.0,
        expand_bottom=0.0,
        rotate_deg=0.0,
        max_x=1000.0,
        max_y=1000.0,
    )
    assert polygon_bbox(moved) == near((110.0, 95.0, 330.0, 135.0))


def test_split_trapezoid_partitions_only_the_original_area() -> None:
    points: list[Point] = [(10, 10), (110, 10), (65, 30), (55, 30)]
    for axis in ("major", "minor"):
        first, second = split_polygon(points, axis=axis, ratio=0.4)
        a, b = Polygon(first), Polygon(second)
        assert a.intersection(b).area < 1e-8
        assert a.union(b).symmetric_difference(Polygon(points)).area < 1e-8


def test_invalid_clamped_polygon_and_disconnected_split_are_rejected() -> None:
    with pytest.raises(PolygonGeometryError):
        clamp_polygon(
            [(0, 0), (10, 10), (10, 0), (0, 8)], max_x=100, max_y=100, min_area=1
        )
    comb: list[Point] = [
        (0, 0),
        (10, 0),
        (10, 30),
        (30, 30),
        (30, 0),
        (40, 0),
        (40, 30),
        (60, 30),
        (60, 0),
        (70, 0),
        (70, 40),
        (0, 40),
    ]
    with pytest.raises(PolygonGeometryError):
        split_polygon(comb, axis="minor", ratio=0.25)


def test_centerline_is_bounded_and_vertical_reading_is_stable() -> None:
    from grafy_core.raster.polygons import valid_centerline

    rect = Polygon([(0, 0), (100, 0), (100, 20), (0, 20)])
    for path in (
        [(0.0, 10.0), (50.0, 2e9), (100.0, 10.0)],
        [(0.0, 10.0), (40.0, 12.0), (20.0, 13.0), (100.0, 10.0)],
    ):
        assert not valid_centerline(rect, path)
        rails = extract_ribbon_rails(rect, centerline=path)
        assert rails is not None and rails.arc_length <= 101
    for drift in (-1, 0, 1):
        vertical = [(y + drift * x / 240, x) for x, y in _s_curve_ribbon()]
        rails = extract_ribbon_rails(vertical)
        assert rails is not None
        assert rails.centerline[-1][1] > rails.centerline[0][1] + 220


def test_ocr_serialization_keeps_region_schema() -> None:
    from grafy_core.contracts.ocr import TiffRecognizedRegion

    for model in (TextRegion, TiffRecognizedRegion):
        for mode in ("validation", "serialization"):
            properties = model.model_json_schema(mode=mode)["properties"]
            assert "centerline" in properties and "polygon" in properties
            if model is TiffRecognizedRegion:
                assert "reading" in properties
