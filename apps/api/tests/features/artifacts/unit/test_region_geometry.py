from math import cos, inf, nan, radians, sin

import pytest
from grafy_api.features.artifacts.regions.geometry import (
    RegionGeometryError,
    adjust_polygon,
    box_to_polygon,
    clamp_polygon,
    convex_hull,
    merge_polygons,
    minimum_rotated_rectangle,
    polygon_area,
    polygon_bbox,
    region_intersects_crop,
    split_polygon,
    suggest_tiles,
)
from grafy_core.raster.windows import TiffPixelWindow

PAGE = 2000

type Points = list[tuple[float, float]]


def rotated_rectangle(
    center: tuple[float, float], width: float, height: float, degrees: float
) -> Points:
    """Corners clockwise from the text's top left. Positive degrees turn clockwise."""
    c, s = cos(radians(degrees)), sin(radians(degrees))
    corners = [
        (-width / 2, -height / 2),
        (width / 2, -height / 2),
        (width / 2, height / 2),
        (-width / 2, height / 2),
    ]
    return [(center[0] + u * c - v * s, center[1] + u * s + v * c) for u, v in corners]


def near(expected: float | tuple[float, ...]) -> object:
    return pytest.approx(expected, abs=1e-6)  # pyright: ignore[reportUnknownMemberType]


def approx_points(points: Points) -> list[object]:
    return [near(point) for point in points]


def adjust(
    polygon: Points,
    *,
    dx: float = 0.0,
    dy: float = 0.0,
    left: float = 0.0,
    right: float = 0.0,
    top: float = 0.0,
    bottom: float = 0.0,
    rotate: float = 0.0,
) -> Points:
    return adjust_polygon(
        polygon,
        dx=dx,
        dy=dy,
        expand_left=left,
        expand_right=right,
        expand_top=top,
        expand_bottom=bottom,
        rotate_deg=rotate,
        page_width=PAGE,
        page_height=PAGE,
    )


def test_measures_a_concave_polygon() -> None:
    polygon = [(0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (5.0, 5.0), (0.0, 10.0)]

    bbox = polygon_bbox(polygon)
    area = polygon_area(polygon)
    hull = convex_hull([*polygon, (5.0, 0.0), (0.0, 0.0)])

    assert bbox == (0.0, 0.0, 10.0, 10.0)
    assert area == 75.0
    assert set(hull) == {(0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0)}
    assert len(hull) == 4


@pytest.mark.parametrize("degrees", [0.0, 30.0, 89.0, 90.0, -30.0, -89.0])
def test_frame_reads_left_to_right_and_top_to_bottom(degrees: float) -> None:
    polygon = rotated_rectangle((500, 500), 200, 40, degrees)

    box = minimum_rotated_rectangle(polygon)

    direction = (cos(radians(degrees)), sin(radians(degrees)))
    assert box.center == near((500, 500))
    assert box.major_axis == near(direction)
    assert box.minor_axis == near((-direction[1], direction[0]))
    assert box.minor_axis[1] >= 0.0
    assert (box.half_major, box.half_minor) == near((100, 20))


def test_minimum_rectangle_beats_the_axis_aligned_box() -> None:
    # A 45 degree strip. Its axis-aligned box covers 12100 square pixels.
    points = [(0.0, 0.0), (100.0, 100.0), (90.0, 110.0), (-10.0, 10.0), (40.0, 55.0)]

    box = minimum_rotated_rectangle(points)

    assert 4 * box.half_major * box.half_minor == near(2000)


def test_a_square_uses_its_horizontal_side_as_the_reading_axis() -> None:
    square = [(10.0, 10.0), (10.0, 50.0), (50.0, 50.0), (50.0, 10.0)]

    box = minimum_rotated_rectangle(square)

    assert box.major_axis == (1.0, 0.0)
    assert box.minor_axis == (0.0, 1.0)


def test_expanding_a_rotated_box_keeps_its_angle_and_moves_only_named_edges() -> None:
    degrees = 30.0
    polygon = rotated_rectangle((500, 500), 200, 40, degrees)

    result = adjust(polygon, right=60, bottom=10)

    c, s = cos(radians(degrees)), sin(radians(degrees))
    # The centre moves half of each expansion along that axis.
    center = (500 + 30 * c - 5 * s, 500 + 30 * s + 5 * c)
    assert result == approx_points(rotated_rectangle(center, 260, 50, degrees))
    assert result[0] == near(polygon[0])


@pytest.mark.parametrize(
    ("edge", "expected"),
    [
        ("left", (80, 100, 300, 140)),
        ("right", (100, 100, 320, 140)),
        ("top", (100, 80, 300, 140)),
        ("bottom", (100, 100, 300, 160)),
    ],
)
def test_each_edge_expands_in_its_own_direction(
    edge: str, expected: tuple[float, float, float, float]
) -> None:
    polygon = [(100.0, 100.0), (300.0, 100.0), (300.0, 140.0), (100.0, 140.0)]

    result = adjust(polygon, **{edge: 20})

    assert polygon_bbox(result) == near(expected)


def test_rotation_is_clockwise_on_screen_and_translation_follows_it() -> None:
    polygon = rotated_rectangle((500, 500), 200, 40, 10)

    result = adjust(polygon, rotate=20, dx=7, dy=-3)

    assert result == approx_points(rotated_rectangle((507, 497), 200, 40, 30))


def test_adjusting_an_irregular_polygon_keeps_its_vertices_in_proportion() -> None:
    polygon = [
        (100.0, 100.0),
        (200.0, 100.0),
        (300.0, 100.0),
        (300.0, 140.0),
        (200.0, 120.0),
        (100.0, 140.0),
    ]

    result = adjust(polygon, right=200, top=40)

    assert result == approx_points(
        [(100, 60), (300, 60), (500, 60), (500, 140), (300, 100), (100, 140)]
    )


def test_adjust_rejects_shrinking_past_the_opposite_edge() -> None:
    polygon = rotated_rectangle((500, 500), 200, 40, 15)

    with pytest.raises(RegionGeometryError):
        adjust(polygon, top=-30, bottom=-30)


def test_adjust_clamps_at_the_page_edge() -> None:
    polygon = [(10.0, 10.0), (110.0, 10.0), (110.0, 40.0), (10.0, 40.0)]

    result = adjust(polygon, dx=-50)

    assert result == approx_points([(0, 10), (60, 10), (60, 40), (0, 40)])


def test_adjust_rejects_a_move_off_the_page() -> None:
    polygon = [(10.0, 10.0), (110.0, 10.0), (110.0, 40.0), (10.0, 40.0)]

    with pytest.raises(RegionGeometryError):
        adjust(polygon, dx=-200)


@pytest.mark.parametrize(
    "polygon",
    [
        pytest.param([(1.0, 1.0), (5.0, 5.0), (9.0, 9.0)], id="collinear"),
        pytest.param([(1.0, 1.0), (5.0, 5.0), (1.0, 1.0)], id="two-points"),
        pytest.param([(1.0, 1.0), (1.5, 1.0), (1.5, 1.5)], id="under-one-pixel"),
        pytest.param(
            [(-90.0, 10.0), (-10.0, 10.0), (-10.0, 50.0)], id="left-of-the-page"
        ),
        # Clamping alone would turn this one into a triangle in the page corner.
        pytest.param(
            [(-100.0, 50.0), (50.0, -100.0), (-100.0, -100.0)], id="past-the-corner"
        ),
        pytest.param([(1.0, 1.0), (nan, 1.0), (5.0, 5.0)], id="nan"),
        pytest.param([(1.0, 1.0), (inf, 1.0), (5.0, 5.0)], id="infinite"),
    ],
)
def test_clamp_rejects_a_shape_with_no_area_on_the_page(polygon: Points) -> None:
    with pytest.raises(RegionGeometryError):
        clamp_polygon(polygon, page_width=100, page_height=100)


def test_clamp_keeps_a_polygon_larger_than_the_page() -> None:
    polygon = [(-10.0, -10.0), (110.0, -10.0), (110.0, 90.0), (-10.0, 90.0)]

    result = clamp_polygon(polygon, page_width=100, page_height=80)

    assert result == [(0.0, 0.0), (100.0, 0.0), (100.0, 80.0), (0.0, 80.0)]


@pytest.mark.parametrize("degrees", [0.0, 35.0, -60.0, 90.0])
def test_merge_encloses_the_words_and_orders_them_along_the_text(
    degrees: float,
) -> None:
    c, s = cos(radians(degrees)), sin(radians(degrees))
    first, second, third = (
        rotated_rectangle((800 + u * c, 800 + u * s), 80, 30, degrees)
        for u in (-100, 0, 100)
    )

    merged, order = merge_polygons(
        [third, first, second], page_width=PAGE, page_height=PAGE
    )

    assert order == [1, 2, 0]
    assert merged == approx_points(rotated_rectangle((800, 800), 280, 30, degrees))


def test_merge_orders_stacked_lines_from_top_to_bottom() -> None:
    upper = [(100.0, 100.0), (400.0, 100.0), (400.0, 130.0), (100.0, 130.0)]
    lower = [(100.0, 140.0), (400.0, 140.0), (400.0, 170.0), (100.0, 170.0)]

    merged, order = merge_polygons([lower, upper], page_width=PAGE, page_height=PAGE)

    assert order == [1, 0]
    assert polygon_bbox(merged) == near((100, 100, 400, 170))


def test_merge_keeps_the_given_order_for_identical_regions() -> None:
    polygon = [(100.0, 100.0), (400.0, 100.0), (400.0, 130.0), (100.0, 130.0)]

    _, order = merge_polygons([polygon, polygon], page_width=PAGE, page_height=PAGE)

    assert order == [0, 1]


def test_split_across_the_reading_axis_gives_left_then_right() -> None:
    degrees = 30.0
    polygon = rotated_rectangle((500, 500), 200, 40, degrees)

    first, second = split_polygon(
        polygon, axis="major", ratio=0.25, page_width=PAGE, page_height=PAGE
    )

    c, s = cos(radians(degrees)), sin(radians(degrees))
    left = (500 - 75 * c, 500 - 75 * s)
    right = (500 + 25 * c, 500 + 25 * s)
    assert first == approx_points(rotated_rectangle(left, 50, 40, degrees))
    assert second == approx_points(rotated_rectangle(right, 150, 40, degrees))


def test_split_along_the_reading_axis_gives_top_then_bottom() -> None:
    polygon = [(100.0, 100.0), (300.0, 100.0), (300.0, 200.0), (100.0, 200.0)]

    first, second = split_polygon(
        polygon, axis="minor", ratio=0.4, page_width=PAGE, page_height=PAGE
    )

    assert polygon_bbox(first) == near((100, 100, 300, 140))
    assert polygon_bbox(second) == near((100, 140, 300, 200))


@pytest.mark.parametrize("ratio", [0.1, 0.9, nan])
def test_split_rejects_a_ratio_at_the_ends(ratio: float) -> None:
    polygon = [(100.0, 100.0), (300.0, 100.0), (300.0, 200.0), (100.0, 200.0)]

    with pytest.raises(RegionGeometryError):
        split_polygon(
            polygon, axis="major", ratio=ratio, page_width=PAGE, page_height=PAGE
        )


@pytest.mark.parametrize("degrees", [0.0, 25.0, -90.0])
def test_box_turns_about_its_center(degrees: float) -> None:
    result = box_to_polygon(
        (400, 480, 600, 520), angle_deg=degrees, page_width=PAGE, page_height=PAGE
    )

    assert result == approx_points(rotated_rectangle((500, 500), 200, 40, degrees))


def test_box_rejects_reversed_corners() -> None:
    with pytest.raises(RegionGeometryError):
        box_to_polygon(
            (600, 480, 400, 520), angle_deg=0, page_width=PAGE, page_height=PAGE
        )


@pytest.mark.parametrize(
    ("bbox", "expected"),
    [
        pytest.param((110, 110, 150, 150), (True, False), id="inside"),
        pytest.param((90, 110, 150, 150), (True, True), id="cut-off"),
        pytest.param((50, 50, 400, 400), (True, True), id="around"),
        pytest.param((50, 110, 100, 150), (False, False), id="touching"),
        pytest.param((300, 300, 350, 350), (False, False), id="outside"),
    ],
)
def test_region_intersection_with_a_crop(
    bbox: tuple[float, float, float, float], expected: tuple[bool, bool]
) -> None:
    result = region_intersects_crop(bbox, 100, 100, 200, 200)

    assert result == expected


def test_tiles_overlap_and_stay_inside_the_window() -> None:
    window = TiffPixelWindow(page=0, col=300, row=50, width=2500, height=1200)

    tiles, truncated = suggest_tiles(window, [(0.0, 0.0, 5000.0, 5000.0)])

    placed = [(tile.x, tile.y, tile.width, tile.height) for tile in tiles]
    assert placed == [
        (300, 50, 1000, 1000),
        (1175, 50, 1000, 1000),
        (2050, 50, 750, 1000),
        (300, 925, 1000, 325),
        (1175, 925, 1000, 325),
        (2050, 925, 750, 325),
    ]
    assert all(tile.width * tile.height <= 1_000_000 for tile in tiles)
    assert truncated is False


def test_tiles_without_regions_are_left_out() -> None:
    window = TiffPixelWindow(page=0, col=0, row=0, width=5000, height=5000)
    in_first = (10.0, 10.0, 60.0, 40.0)
    in_overlap = (900.0, 10.0, 950.0, 40.0)

    tiles, truncated = suggest_tiles(window, [in_first, in_overlap])

    counts = [(tile.x, tile.y, tile.region_count) for tile in tiles]
    assert counts == [(0, 0, 2), (875, 0, 1)]
    assert truncated is False


@pytest.mark.parametrize(("max_tiles", "truncated"), [(3, True), (4, False)])
def test_tiles_stop_at_the_limit(max_tiles: int, truncated: bool) -> None:
    window = TiffPixelWindow(page=0, col=0, row=0, width=1500, height=1500)

    tiles, was_truncated = suggest_tiles(
        window, [(0.0, 0.0, 1500.0, 1500.0)], max_tiles=max_tiles
    )

    positions = [(tile.x, tile.y) for tile in tiles]
    assert positions == [(0, 0), (875, 0), (0, 875), (875, 875)][:max_tiles]
    assert was_truncated is truncated


def test_tiles_larger_than_the_native_window_limit_are_refused() -> None:
    window = TiffPixelWindow(page=0, col=0, row=0, width=1500, height=1500)

    with pytest.raises(ValueError, match="must not exceed"):
        suggest_tiles(window, [], tile_size=1001)
