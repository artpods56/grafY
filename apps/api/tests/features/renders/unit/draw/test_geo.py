"""Geo pane drawing with raster and vector layers."""

from grafy_api.features.renders.draw import geo as geo_draw
from grafy_api.features.renders.draw import primitives as draw_primitives

from apps.api.tests.features.renders.integration.render_support import (
    non_uniform,
    png_bytes,
)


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
            geo_draw.RasterSpec(png=png_bytes(60, 40), bounds=(2.0, 48.0, 2.2, 48.2)),
        ),
        viewport=None,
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
        raster=(raster,),
        viewport=geo_draw.MapViewportSpec(20, 54, 12, 0),
        selected_indices=frozenset(),
        candidates=(),
        feature_count=0,
        truncated=False,
        bounds_text="",
    )

    image = geo_draw.draw_geo_pane(spec, 320, 256, draw_primitives.load_fonts())

    assert image.getpixel((80, 100)) == (234, 240, 246)
    assert image.getpixel((240, 100)) == (200, 30, 30)
