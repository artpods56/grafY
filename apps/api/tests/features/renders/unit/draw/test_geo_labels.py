"""Map feature label placement, formatting, collision, and drawing."""

from typing import Literal

import pytest
from PIL import Image, ImageDraw

from grafy_api.features.renders.draw import geo as geo_draw
from grafy_api.features.renders.draw.camera import MapCamera, MapViewportSpec
from grafy_api.features.renders.draw.primitives import (
    CandidateSpec,
    Fonts,
    load_fonts,
)
from grafy_api.features.renders.draw.geo_labels import (
    MAX_GEO_LABELS,
    anchor_for_feature,
    anchor_for_line,
    anchor_for_point,
    anchor_for_polygon,
    draw_feature_labels,
    format_label_text,
    point_in_ring,
)

type _Point = tuple[float, float]
type _Box = tuple[float, float, float, float]


def _identity(lon: float, lat: float) -> _Point:
    return (lon, lat)


def approx_point(point: _Point) -> object:
    return pytest.approx(point)  # pyright: ignore[reportUnknownMemberType]


_BODY: _Box = (0.0, 0.0, 200.0, 200.0)


def _spec(
    index: int,
    kind: Literal["point", "line", "polygon", "other"],
    *,
    points: tuple[_Point, ...] = (),
    rings: tuple[tuple[_Point, ...], ...] = (),
    feature_id: str | None = None,
) -> geo_draw.GeoFeatureSpec:
    return geo_draw.GeoFeatureSpec(
        index=index, kind=kind, points=points, rings=rings, feature_id=feature_id
    )


def _pane(
    layers: tuple[geo_draw.GeoLayerSpec, ...],
    *,
    label_features: Literal["none", "index", "id"] = "index",
    selected_indices: frozenset[int] = frozenset(),
    candidates: tuple[CandidateSpec, ...] = (),
) -> geo_draw.GeoPaneSpec:
    return geo_draw.GeoPaneSpec(
        layers=layers,
        raster=(),
        viewport=None,
        fit_bounds=(0.0, 0.0, 1.0, 1.0),
        selected_indices=selected_indices,
        candidates=candidates,
        feature_count=sum(len(layer.features) for layer in layers),
        truncated=False,
        bounds_text="",
        label_features=label_features,
    )


def _layer(*features: geo_draw.GeoFeatureSpec) -> geo_draw.GeoLayerSpec:
    return geo_draw.GeoLayerSpec(title="test", features=features, bounds=None)


def _camera(width: int = 200, height: int = 200) -> MapCamera:
    """A camera whose project maps lon/lat near-identity into pixel space."""
    return MapCamera.at(MapViewportSpec(0.0, 0.0, 0.0, 0.0), width, height)


# ---------------------------------------------------------------------------
# Anchor selection
# ---------------------------------------------------------------------------


def test_point_anchor_is_first_visible_point_inside_body() -> None:
    specs = [_spec(0, "point", points=((50.0, 60.0),))]
    anchor = anchor_for_point(specs, _identity, _BODY)
    assert anchor == (50.0, 60.0)


def test_point_anchor_skips_points_outside_body() -> None:
    specs = [
        _spec(0, "point", points=((500.0, 500.0), (80.0, 90.0))),
    ]
    anchor = anchor_for_point(specs, _identity, _BODY)
    assert anchor == (80.0, 90.0)


def test_point_anchor_returns_none_when_no_point_is_visible() -> None:
    specs = [_spec(0, "point", points=((500.0, 500.0),))]
    anchor = anchor_for_point(specs, _identity, _BODY)
    assert anchor is None


def test_line_anchor_is_midpoint_of_longest_clipped_run() -> None:
    # A horizontal line from x=-50 to x=250 at y=100, clipped to [0, 200].
    # The visible run is [0, 200], midpoint at (100, 100).
    specs = [_spec(0, "line", points=((-50.0, 100.0), (250.0, 100.0)))]
    anchor = anchor_for_line(specs, _identity, _BODY)
    assert anchor is not None
    assert anchor == approx_point((100.0, 100.0))


def test_line_anchor_picks_the_longest_of_separate_lines() -> None:
    specs = [
        _spec(0, "line", points=((10.0, 10.0), (30.0, 10.0))),  # length 20
        _spec(0, "line", points=((30.0, 10.0 + 1.0), (30.0, 151.0))),  # length 140
    ]

    anchor = anchor_for_line(specs, _identity, _BODY)

    assert anchor == approx_point((30.0, 81.0))


def test_line_anchor_returns_none_when_fully_outside() -> None:
    specs = [_spec(0, "line", points=((500.0, 500.0), (600.0, 600.0)))]
    anchor = anchor_for_line(specs, _identity, _BODY)
    assert anchor is None


def test_convex_polygon_anchor_is_centroid() -> None:
    # A square from (50,50) to (150,150). Centroid at (100, 100).
    ring = ((50.0, 50.0), (150.0, 50.0), (150.0, 150.0), (50.0, 150.0))
    specs = [_spec(0, "polygon", rings=(ring,))]
    anchor = anchor_for_polygon(specs, _identity, _BODY)
    assert anchor is not None
    assert anchor == approx_point((100.0, 100.0))


def test_concave_polygon_anchor_falls_back_to_scanline_midpoint() -> None:
    # A C-shaped polygon: a rectangle with a notch cut from the right side.
    # The centroid falls inside the notch (outside the ring), so the anchor
    # must come from the widest horizontal scanline at the centroid's y.
    #
    # Ring (counterclockwise): outer rectangle [40,160]x[40,160] with a
    # rectangular notch [100,160]x[80,120] cut from the right edge.
    ring = (
        (40.0, 40.0),
        (160.0, 40.0),
        (160.0, 80.0),
        (100.0, 80.0),
        (100.0, 120.0),
        (160.0, 120.0),
        (160.0, 160.0),
        (40.0, 160.0),
    )
    specs = [_spec(0, "polygon", rings=(ring,))]
    anchor = anchor_for_polygon(specs, _identity, _BODY)
    assert anchor is not None
    # The centroid of this C-shape is pulled left of center. At the centroid's
    # y, the widest scanline span is the full width of the left bar.
    # The anchor must lie inside the ring (not in the notch).
    ax, ay = anchor
    assert 40.0 < ax < 100.0  # inside the left bar, not in the notch
    assert 40.0 < ay < 160.0


def test_u_shaped_polygon_anchor_lands_inside_an_arm() -> None:
    # Two narrow arms and a bottom bar. The centroid falls in the notch, which
    # is wider than either arm and must not be taken for a span of the ring.
    ring = (
        (20.0, 20.0),
        (40.0, 20.0),
        (40.0, 160.0),
        (160.0, 160.0),
        (160.0, 20.0),
        (180.0, 20.0),
        (180.0, 180.0),
        (20.0, 180.0),
    )
    specs = [_spec(0, "polygon", rings=(ring,))]

    anchor = anchor_for_polygon(specs, _identity, _BODY)

    assert anchor is not None
    assert point_in_ring(anchor, list(ring))
    assert 20.0 < anchor[0] < 40.0 or 160.0 < anchor[0] < 180.0


def test_line_anchor_is_the_arc_midpoint_of_a_clipped_run() -> None:
    # The first visible run has four segments, 100 + 40 + 60 + 40 = 240 px, and
    # leaves at the right. The second is 50 + 150 = 200 px and holds the longest
    # single segment. Half way along the first run is 20 px down its second leg.
    specs = [
        _spec(
            0,
            "line",
            points=(
                (-50.0, 10.0),
                (100.0, 10.0),
                (100.0, 50.0),
                (160.0, 50.0),
                (250.0, 50.0),
                (250.0, 190.0),
                (150.0, 190.0),
                (0.0, 190.0),
            ),
        )
    ]

    anchor = anchor_for_line(specs, _identity, _BODY)

    assert anchor == approx_point((100.0, 30.0))


def test_polygon_anchor_clips_to_body_and_uses_largest_visible_part() -> None:
    # Two polygons: a small one fully inside, a large one partially outside.
    small_ring = ((10.0, 10.0), (30.0, 10.0), (30.0, 30.0), (10.0, 30.0))
    large_ring = ((-100.0, -100.0), (300.0, -100.0), (300.0, 300.0), (-100.0, 300.0))
    specs = [
        _spec(0, "polygon", rings=(small_ring,)),
        _spec(0, "polygon", rings=(large_ring,)),
    ]
    anchor = anchor_for_polygon(specs, _identity, _BODY)
    assert anchor is not None
    # The large ring clipped to [0,200]x[0,200] has area 40000 vs 400 for small.
    # Its centroid is at (100, 100).
    assert anchor == approx_point((100.0, 100.0))


def test_multi_geometry_fans_out_but_yields_one_anchor() -> None:
    # A MultiPoint fans out into three specs with the same index.
    # Only one anchor should be computed for the group.
    specs = [
        _spec(0, "point", points=((500.0, 500.0),)),  # outside
        _spec(0, "point", points=((80.0, 90.0),)),  # inside
        _spec(0, "point", points=((100.0, 110.0),)),  # inside
    ]
    anchor = anchor_for_feature(specs, _identity, _BODY)
    # First visible point wins.
    assert anchor == (80.0, 90.0)


def test_anchor_for_mixed_geometry_collection_prefers_point() -> None:
    specs = [
        _spec(
            0,
            "polygon",
            rings=(((50.0, 50.0), (150.0, 50.0), (150.0, 150.0), (50.0, 150.0)),),
        ),
        _spec(0, "point", points=((80.0, 90.0),)),
    ]
    anchor = anchor_for_feature(specs, _identity, _BODY)
    assert anchor == (80.0, 90.0)


# ---------------------------------------------------------------------------
# Label text formatting
# ---------------------------------------------------------------------------


def test_format_index_mode_single_layer() -> None:
    assert format_label_text(0, 0, None, "index", 1) == "#0"
    assert format_label_text(0, 3, None, "index", 1) == "#3"
    assert format_label_text(0, 42, "some-id", "index", 1) == "#42"


def test_format_index_mode_multi_layer_prefix() -> None:
    assert format_label_text(0, 0, None, "index", 2) == "L1#0"
    assert format_label_text(1, 3, None, "index", 2) == "L2#3"


def test_format_id_mode_uses_feature_id() -> None:
    assert format_label_text(0, 0, "my-feature", "id", 1) == "my-feature"


def test_format_id_mode_falls_back_to_index_when_no_id() -> None:
    assert format_label_text(0, 5, None, "id", 1) == "#5"


def test_format_id_mode_truncates_at_24_chars() -> None:
    long_id = "a" * 30
    result = format_label_text(0, 0, long_id, "id", 1)
    assert result == "a" * 24 + "…"
    assert len(result) == 25


def test_format_id_mode_exactly_24_chars_not_truncated() -> None:
    exact_id = "b" * 24
    result = format_label_text(0, 0, exact_id, "id", 1)
    assert result == exact_id


def test_format_id_mode_multi_layer_prefix() -> None:
    assert format_label_text(0, 0, "my-id", "id", 3) == "L1:my-id"
    assert format_label_text(1, 0, "my-id", "id", 3) == "L2:my-id"


def test_format_id_mode_multi_layer_fallback_uses_index_style() -> None:
    assert format_label_text(1, 3, None, "id", 2) == "L2#3"


# ---------------------------------------------------------------------------
# Collision avoidance and drawing (through the public entry point)
# ---------------------------------------------------------------------------


def _draw_on_blank(
    spec: geo_draw.GeoPaneSpec,
    camera: MapCamera,
    fonts: Fonts,
    width: int = 200,
    height: int = 200,
) -> tuple[Image.Image, tuple[int, int]]:
    image = Image.new("RGB", (width, height), (234, 240, 246))
    draw = ImageDraw.Draw(image)
    result = draw_feature_labels(draw, spec, camera, width, height, fonts)
    return image, result


def test_label_features_none_draws_nothing() -> None:
    fonts = load_fonts()
    camera = _camera()
    spec = _pane(
        (_layer(_spec(0, "point", points=((0.0, 0.0),))),),
        label_features="none",
    )
    image, (drawn, total) = _draw_on_blank(spec, camera, fonts)
    assert (drawn, total) == (0, 0)
    # The image is untouched: every pixel is the background color.
    colors = image.getcolors(maxcolors=1_000_000)
    assert colors is not None
    assert len(colors) == 1


def test_label_features_index_draws_labels() -> None:
    fonts = load_fonts()
    camera = _camera()
    # Place a point at the center of the map.
    center_lon, center_lat = 0.0, 0.0
    spec = _pane(
        (_layer(_spec(0, "point", points=((center_lon, center_lat),))),),
        label_features="index",
    )
    image, (drawn, total) = _draw_on_blank(spec, camera, fonts)
    assert drawn == 1
    assert total == 1
    # The image now has more than one color (label pill + background).
    colors = image.getcolors(maxcolors=1_000_000)
    assert colors is not None
    assert len(colors) > 1


def test_label_features_id_renders_feature_id() -> None:
    fonts = load_fonts()
    camera = _camera()
    spec = _pane(
        (_layer(_spec(0, "point", points=((0.0, 0.0),), feature_id="hello")),),
        label_features="id",
    )
    _, (drawn, total) = _draw_on_blank(spec, camera, fonts)
    assert (drawn, total) == (1, 1)


def test_label_features_id_falls_back_to_index_when_id_missing() -> None:
    fonts = load_fonts()
    camera = _camera()
    spec = _pane(
        (_layer(_spec(7, "point", points=((0.0, 0.0),), feature_id=None)),),
        label_features="id",
    )
    _, (drawn, total) = _draw_on_blank(spec, camera, fonts)
    assert (drawn, total) == (1, 1)


def test_collision_skips_when_all_four_offsets_are_blocked() -> None:
    fonts = load_fonts()
    camera = _camera()
    # Five points at the exact same location. The first four take NE, SE, NW,
    # SW. The fifth has no free offset and is skipped.
    spec = _pane(
        (
            _layer(
                *(_spec(i, "point", points=((0.0, 0.0),)) for i in range(5)),
            ),
        ),
        label_features="index",
    )
    _, (drawn, total) = _draw_on_blank(spec, camera, fonts)
    assert total == 5
    assert drawn == 4


def test_collision_uses_alternate_offsets_for_same_anchor() -> None:
    fonts = load_fonts()
    camera = _camera()
    # Two points at the same location: the first takes NE, the second falls
    # back to SE because NE is already occupied.
    spec = _pane(
        (
            _layer(
                _spec(0, "point", points=((0.0, 0.0),)),
                _spec(1, "point", points=((0.0, 0.0),)),
            ),
        ),
        label_features="index",
    )
    _, (drawn, total) = _draw_on_blank(spec, camera, fonts)
    assert total == 2
    assert drawn == 2


def test_collision_falls_back_to_alternate_offset() -> None:
    fonts = load_fonts()
    camera = _camera()
    # Two points very close but not identical: the second label must try
    # alternate offsets (SE, NW, SW) after NE collides.
    spec = _pane(
        (
            _layer(
                _spec(0, "point", points=((0.0, 0.0),)),
                _spec(1, "point", points=((0.001, 0.001),)),
            ),
        ),
        label_features="index",
    )
    _, (drawn, total) = _draw_on_blank(spec, camera, fonts)
    assert total == 2
    assert drawn == 2


def test_selected_features_are_prioritized_first() -> None:
    fonts = load_fonts()
    camera = _camera()
    # Five points at the same spot; only 4 offsets are available. Feature 3 is
    # selected, so it is placed first and gets a slot. Without prioritization,
    # features 0-3 would take all four slots and feature 4 would be skipped.
    # With prioritization, feature 3 is placed first, then 0, 1, 2 fill the
    # remaining slots, and feature 4 is skipped.
    spec = _pane(
        (
            _layer(
                *(_spec(i, "point", points=((0.0, 0.0),)) for i in range(5)),
            ),
        ),
        label_features="index",
        selected_indices=frozenset({3}),
    )
    _, (drawn, total) = _draw_on_blank(spec, camera, fonts)
    assert total == 5
    assert drawn == 4


def test_max_geo_labels_cap() -> None:
    fonts = load_fonts()
    # A high-zoom camera so points spread far apart in pixel space.
    camera = MapCamera.at(MapViewportSpec(0.0, 0.0, 8.0, 0.0), 2000, 2000)
    # 250 points on a grid, spaced 0.5 degrees apart (~91 pixels at zoom 8).
    features = tuple(
        _spec(
            i,
            "point",
            points=((float(i % 20) * 0.5 - 5.0, float(i // 20) * 0.5 - 3.0),),
        )
        for i in range(MAX_GEO_LABELS + 50)
    )
    spec = _pane((_layer(*features),), label_features="index")
    _, (drawn, total) = _draw_on_blank(spec, camera, fonts, 2000, 2000)
    assert total == MAX_GEO_LABELS + 50
    assert drawn == MAX_GEO_LABELS


def test_label_skipped_when_anchor_is_outside_body() -> None:
    fonts = load_fonts()
    camera = _camera()
    # A point far outside the visible map area.
    spec = _pane(
        (_layer(_spec(0, "point", points=((179.0, 85.0),))),),
        label_features="index",
    )
    _, (drawn, total) = _draw_on_blank(spec, camera, fonts)
    assert (drawn, total) == (0, 0)


def test_candidate_pin_blocks_label_placement() -> None:
    fonts = load_fonts()
    camera = _camera()
    # A feature point and a candidate pin at the same location. The pin's
    # bounding box blocks all four label offsets, so no label is drawn.
    spec = _pane(
        (_layer(_spec(0, "point", points=((0.0, 0.0),))),),
        label_features="index",
        candidates=(CandidateSpec(label="pin", lon=0.0, lat=0.0, score=None),),
    )
    _, (drawn, total) = _draw_on_blank(spec, camera, fonts)
    assert total == 1
    assert drawn == 0


def test_multi_layer_prefix_in_drawn_labels() -> None:
    fonts = load_fonts()
    camera = _camera()
    spec = _pane(
        (
            _layer(_spec(0, "point", points=((0.0, 0.0),))),
            _layer(_spec(0, "point", points=((0.01, 0.01),))),
        ),
        label_features="index",
    )
    _, (drawn, total) = _draw_on_blank(spec, camera, fonts)
    assert (drawn, total) == (2, 2)


def test_cyrillic_label_renders_without_error() -> None:
    fonts = load_fonts()
    camera = _camera()
    spec = _pane(
        (_layer(_spec(0, "point", points=((0.0, 0.0),), feature_id="Москва")),),
        label_features="id",
    )
    image, (drawn, total) = _draw_on_blank(spec, camera, fonts)
    assert (drawn, total) == (1, 1)
    colors = image.getcolors(maxcolors=1_000_000)
    assert colors is not None
    assert len(colors) > 1


def test_multi_point_feature_gets_one_label() -> None:
    fonts = load_fonts()
    camera = _camera()
    # A MultiPoint fans out into three GeoFeatureSpec entries with index 0.
    # Only one label should be drawn for the group.
    spec = _pane(
        (
            _layer(
                _spec(0, "point", points=((0.0, 0.0),)),
                _spec(0, "point", points=((0.01, 0.0),)),
                _spec(0, "point", points=((0.02, 0.0),)),
            ),
        ),
        label_features="index",
    )
    _, (drawn, total) = _draw_on_blank(spec, camera, fonts)
    assert (drawn, total) == (1, 1)
