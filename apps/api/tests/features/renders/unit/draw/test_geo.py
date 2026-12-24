"""Geo pane drawing with raster and vector layers."""

from io import BytesIO

import pytest
from PIL import Image

from grafy_api.features.renders.draw import geo as geo_draw
from grafy_api.features.renders.draw import primitives as draw_primitives
from grafy_api.features.renders.draw.camera import MapCamera, MapViewportSpec
from grafy_api.features.renders.resolution.wms import tile_bounds

from apps.api.tests.features.renders.integration.render_support import (
    non_uniform,
    png_bytes,
)

_MAP_BG = (234, 240, 246)
_SOLID_RED = (200, 30, 30)


def _solid_png(width: int, height: int, color: tuple[int, int, int]) -> bytes:
    image = Image.new("RGB", (width, height), color)
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def test_geo_draw_with_raster_underlay_and_truncation_footer() -> None:
    spec = geo_draw.GeoPaneSpec(
        layers=(
            geo_draw.GeoLayerSpec(
                title="points",
                features=(
                    geo_draw.GeoFeatureSpec(
                        index=0, kind="point", points=((2.0, 48.0),), rings=()
                    ),
                    geo_draw.GeoFeatureSpec(
                        index=1,
                        kind="polygon",
                        points=(),
                        rings=(((2.1, 48.1), (2.2, 48.1), (2.2, 48.2), (2.1, 48.1)),),
                    ),
                ),
                bounds=(2.0, 48.0, 2.2, 48.2),
            ),
        ),
        raster=(
            geo_draw.RasterLayerSpec(
                pictures=(
                    geo_draw.RasterSpec(
                        png=png_bytes(60, 40), bounds=(2.0, 48.0, 2.2, 48.2)
                    ),
                )
            ),
        ),
        viewport=None,
        fit_bounds=(2.0, 48.0, 2.2, 48.2),
        selected_indices=frozenset({0}),
        candidates=(
            draw_primitives.CandidateSpec(label="c", lon=2.15, lat=48.15, score=None),
        ),
        feature_count=2,
        truncated=True,
        bounds_text="lon 2.00000..2.20000 lat 48.00000..48.20000",
    )
    image = geo_draw.draw_geo_pane(spec, 320, 256, draw_primitives.load_fonts())
    assert image.size == (320, 256)
    assert non_uniform(image.convert("RGB"))


def test_zoomed_raster_covers_only_the_visible_side_of_the_sheet_edge() -> None:
    raster = geo_draw.RasterSpec(png=png_bytes(), bounds=(20, 45, 40, 60))
    spec = geo_draw.GeoPaneSpec(
        layers=(),
        raster=(geo_draw.RasterLayerSpec(pictures=(raster,)),),
        viewport=MapViewportSpec(20, 54, 12, 0),
        fit_bounds=None,
        selected_indices=frozenset(),
        candidates=(),
        feature_count=0,
        truncated=False,
        bounds_text="",
    )

    image = geo_draw.draw_geo_pane(spec, 320, 256, draw_primitives.load_fonts())

    assert image.getpixel((80, 100)) == (234, 240, 246)
    assert image.getpixel((240, 100)) == (200, 30, 30)


def test_raster_sheet_edge_at_negative_fractional_pixel_aligns_without_shift() -> None:
    # Viewport centered at lon=100, zoom=0 projects the raster west edge
    # (lon=-127) to x=-1.42 and the east edge (lon=-102) to x=16.36.
    # floor(-1.42)=-2 and ceil(16.36)=17, so the sheet must paint pane
    # columns [0, 17). int() truncation would paint only [0, 16), shifting
    # the right edge one pixel short.
    raster = geo_draw.RasterSpec(
        png=_solid_png(64, 64, _SOLID_RED),
        bounds=(-127.0, -20.0, -102.0, 20.0),
    )
    spec = geo_draw.GeoPaneSpec(
        layers=(),
        raster=(geo_draw.RasterLayerSpec(pictures=(raster,)),),
        viewport=MapViewportSpec(100.0, 0.0, 0.0, 0.0),
        fit_bounds=None,
        selected_indices=frozenset(),
        candidates=(),
        feature_count=0,
        truncated=False,
        bounds_text="",
    )

    image = geo_draw.draw_geo_pane(spec, 320, 256, draw_primitives.load_fonts())

    assert image.getpixel((0, 117)) == _SOLID_RED
    assert image.getpixel((15, 117)) == _SOLID_RED
    assert image.getpixel((16, 117)) == _SOLID_RED
    assert image.getpixel((17, 117)) == _MAP_BG


def test_half_opacity_raster_blends_with_the_map_background() -> None:
    raster = geo_draw.RasterSpec(
        png=_solid_png(64, 64, _SOLID_RED),
        bounds=(-127.0, -20.0, -102.0, 20.0),
    )
    spec = geo_draw.GeoPaneSpec(
        layers=(),
        raster=(geo_draw.RasterLayerSpec(pictures=(raster,), opacity=0.5),),
        viewport=MapViewportSpec(100.0, 0.0, 0.0, 0.0),
        fit_bounds=None,
        selected_indices=frozenset(),
        candidates=(),
        feature_count=0,
        truncated=False,
        bounds_text="",
    )

    image = geo_draw.draw_geo_pane(spec, 320, 256, draw_primitives.load_fonts())

    pixel = image.getpixel((8, 117))
    assert isinstance(pixel, tuple)
    assert pixel != _SOLID_RED
    assert pixel != _MAP_BG
    for channel, low, high in zip(pixel, _SOLID_RED, _MAP_BG, strict=True):
        assert low < channel < high


def _raster_pane(
    *layers: geo_draw.RasterLayerSpec, viewport: MapViewportSpec
) -> geo_draw.GeoPaneSpec:
    return geo_draw.GeoPaneSpec(
        layers=(),
        raster=layers,
        viewport=viewport,
        fit_bounds=None,
        selected_indices=frozenset(),
        candidates=(),
        feature_count=0,
        truncated=False,
        bounds_text="",
    )


def test_transparent_tile_pixels_keep_the_raster_underneath() -> None:
    bounds = tile_bounds(1, 1, 0)
    overlay = Image.new("RGBA", (256, 256), (0, 0, 0, 0))
    overlay.paste((20, 60, 200, 255), (0, 0, 128, 256))
    red_sheet = geo_draw.RasterLayerSpec(
        pictures=(
            geo_draw.RasterSpec(png=_solid_png(64, 64, _SOLID_RED), bounds=bounds),
        )
    )
    half_transparent_tile = geo_draw.RasterLayerSpec(
        pictures=(
            geo_draw.RasterSpec(png=draw_primitives.encode_png(overlay), bounds=bounds),
        )
    )
    spec = _raster_pane(
        red_sheet,
        half_transparent_tile,
        viewport=MapViewportSpec(90.0, 45.0, 1.0, 0.0),
    )

    image = geo_draw.draw_geo_pane(spec, 200, 200, draw_primitives.load_fonts())

    assert image.getpixel((20, 90)) == (20, 60, 200)
    assert image.getpixel((180, 90)) == _SOLID_RED


@pytest.mark.parametrize("zoom", [2.0, 2.3, 2.5, 2.77])
def test_half_opacity_tiles_blend_once_along_their_shared_edges(zoom: float) -> None:
    tiles = tuple(
        geo_draw.RasterSpec(
            png=_solid_png(256, 256, _SOLID_RED), bounds=tile_bounds(2, x, y)
        )
        for y in range(4)
        for x in range(4)
    )
    spec = _raster_pane(
        geo_draw.RasterLayerSpec(pictures=tiles, opacity=0.5),
        viewport=MapViewportSpec(1.7, 3.1, zoom, 0.0),
    )

    image = geo_draw.draw_geo_pane(spec, 640, 480, draw_primitives.load_fonts())

    map_area = image.crop((0, 0, 640, 458))
    colors = map_area.getcolors()
    assert colors is not None
    assert len(colors) == 1
    blended = colors[0][1]
    assert blended != _SOLID_RED
    assert blended != _MAP_BG


@pytest.mark.parametrize("bearing", [30.0, 90.0, 200.0])
def test_a_rotated_raster_stays_under_the_places_it_shows(bearing: float) -> None:
    bounds = (0.0, 0.0, 20.0, 20.0)
    viewport = MapViewportSpec(10.0, 10.0, 4.0, bearing)
    picture = Image.new("RGB", (100, 100), _SOLID_RED)
    picture.paste((20, 60, 200), (50, 0, 100, 100))
    spec = _raster_pane(
        geo_draw.RasterLayerSpec(
            pictures=(
                geo_draw.RasterSpec(
                    png=draw_primitives.encode_png(picture), bounds=bounds
                ),
            )
        ),
        viewport=viewport,
    )
    camera = geo_draw.geo_camera(viewport, None, 400, 400)
    west_x, west_y = camera.project(5.0, 10.0)
    east_x, east_y = camera.project(15.0, 10.0)

    image = geo_draw.draw_geo_pane(spec, 400, 400, draw_primitives.load_fonts())

    assert image.getpixel((round(west_x), round(west_y))) == _SOLID_RED
    assert image.getpixel((round(east_x), round(east_y))) == (20, 60, 200)


def test_fit_bounds_frame_the_map_when_a_raster_covers_the_whole_world() -> None:
    fit = (2.0, 48.0, 2.2, 48.2)

    camera = geo_draw.geo_camera(None, fit, 640, 480)

    left, top = camera.project(2.0, 48.2)
    right, bottom = camera.project(2.2, 48.0)
    assert min(left, top) >= 27.9
    assert max(right - left, bottom - top) > 350


def test_visible_bounds_are_the_corners_the_camera_projects_to() -> None:
    camera = MapCamera.at(MapViewportSpec(19.0, 52.0, 9.0, 0.0), 640, 480)

    west, south, east, north = camera.visible_bounds()

    assert camera.project(west, north) == pytest.approx((0.0, 0.0), abs=1e-3)  # pyright: ignore[reportUnknownMemberType]
    assert camera.project(east, south) == pytest.approx((640.0, 480.0), abs=1e-3)  # pyright: ignore[reportUnknownMemberType]


def test_fitting_a_single_point_does_not_zoom_past_the_fit_limit() -> None:
    camera = MapCamera.fitting((2.0, 48.0, 2.0, 48.0), 640, 480)

    assert camera.zoom == 15.0
