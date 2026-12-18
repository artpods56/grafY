"""Polygon mask transform and mask node behavior."""

from __future__ import annotations

from io import BytesIO
from typing import cast
from uuid import UUID

import pytest
from PIL import Image

from grafy_core.artifacts import ArtifactRef, JsonObject
from grafy_core.contracts.ocr import TiffPage
from grafy_core.documents import TiffFile
from grafy_core.node_context import NodeExecutionContext, UserFacingNodeError
from grafy_core.node_ports import Ref
from grafy_core.raster_transforms import (
    MAX_VIRTUAL_RASTER_STEPS,
    RasterTransformContext,
    RasterTransformStep,
    VirtualRaster,
)
from grafy_core.spatial_contracts import GeoFeatureCollection
from grafy_plugin_gis.mask import (
    MaskRasterConfig,
    MaskRasterInput,
    MaskRasterNode,
    PolygonMaskConfig,
    PolygonMaskTransform,
    _project_features_to_pixel_polygons,  # pyright: ignore[reportPrivateUsage]
)

_WS = UUID(int=1)
_CONTEXT = NodeExecutionContext(workspace_id=_WS)
_SHA = "b" * 64

# Pixel-space square from (10, 10) to (30, 30) in source pixel corner coords.
_SQUARE = [[[10.0, 10.0], [30.0, 10.0], [30.0, 30.0], [10.0, 30.0], [10.0, 10.0]]]


def _png(image: Image.Image) -> bytes:
    buffer = BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _open(data: bytes) -> Image.Image:
    image = Image.open(BytesIO(data))
    image.load()  # pyright: ignore[reportUnknownMemberType]
    return image


def _rgb(image: Image.Image, x: int, y: int) -> tuple[int, int, int]:
    pixel = image.convert("RGB").getpixel((x, y))
    assert isinstance(pixel, tuple)
    return int(pixel[0]), int(pixel[1]), int(pixel[2])


def _gradient(width: int, height: int) -> Image.Image:
    image = Image.new("RGB", (width, height))
    image.putdata(  # pyright: ignore[reportUnknownMemberType]
        [(x % 256, y % 256, (x + y) % 256) for y in range(height) for x in range(width)]
    )
    return image


def _apply(
    config: PolygonMaskConfig,
    image: Image.Image,
    *,
    origin_x: float,
    origin_y: float,
    scale: float = 1.0,
) -> Image.Image:
    transform = PolygonMaskTransform()
    out = transform.apply(
        _png(image),
        config,
        width=image.width,
        height=image.height,
        scale=scale,
        context=RasterTransformContext(origin_x=origin_x, origin_y=origin_y),
    )
    return _open(out)


def test_mask_requires_the_window_position_context() -> None:
    transform = PolygonMaskTransform()
    with pytest.raises(UserFacingNodeError):
        transform.apply(
            _png(_gradient(8, 8)),
            PolygonMaskConfig(polygons=[_SQUARE]),
            width=8,
            height=8,
        )


def test_window_fully_inside_the_polygon_is_returned_unchanged() -> None:
    image = _gradient(8, 8)
    out = _apply(
        PolygonMaskConfig(polygons=[_SQUARE]),
        image,
        origin_x=12.0,
        origin_y=12.0,
    )
    assert list(out.getdata()) == list(image.getdata())  # pyright: ignore[reportUnknownMemberType, reportUnknownArgumentType]


def test_window_fully_outside_the_polygon_becomes_solid_fill() -> None:
    out = _apply(
        PolygonMaskConfig(polygons=[_SQUARE], fill=(1, 2, 3)),
        _gradient(8, 8),
        origin_x=100.0,
        origin_y=100.0,
    )
    assert out.size == (8, 8)
    for y in range(8):
        for x in range(8):
            assert _rgb(out, x, y) == (1, 2, 3)


def test_partial_overlap_fills_only_the_outside_pixels() -> None:
    # Window covers source pixels (0,0)-(8,8); the square starts at (10,10),
    # so with origin (5,5) the square covers buffer pixels (5,5)-(8,8).
    out = _apply(
        PolygonMaskConfig(polygons=[_SQUARE], fill=(255, 255, 255)),
        _gradient(8, 8),
        origin_x=5.0,
        origin_y=5.0,
    )
    assert _rgb(out, 0, 0) == (255, 255, 255)
    assert _rgb(out, 4, 4) == (255, 255, 255)
    assert _rgb(out, 6, 6) == (6, 6, 12)
    assert _rgb(out, 7, 7) == (7, 7, 14)


def test_negative_origin_from_halo_padding_shifts_the_mask() -> None:
    # Halo padding puts the buffer origin before the image corner; the square
    # at source (10,10)-(30,30) then starts at buffer pixel (12,12).
    out = _apply(
        PolygonMaskConfig(polygons=[_SQUARE], fill=(0, 0, 0)),
        _gradient(16, 16),
        origin_x=-2.0,
        origin_y=-2.0,
    )
    assert _rgb(out, 0, 0) == (0, 0, 0)
    assert _rgb(out, 11, 11) == (0, 0, 0)
    assert _rgb(out, 12, 12) == (12, 12, 24)


def test_scale_maps_source_pixels_into_the_buffer() -> None:
    # scale 0.5: buffer pixel i covers source pixels 2i..2i+2, so the square
    # at source (10,10) starts at buffer pixel (5,5) with origin (0,0).
    out = _apply(
        PolygonMaskConfig(polygons=[_SQUARE], fill=(9, 9, 9)),
        _gradient(8, 8),
        origin_x=0.0,
        origin_y=0.0,
        scale=0.5,
    )
    assert _rgb(out, 4, 4) == (9, 9, 9)
    assert _rgb(out, 5, 5) == (5, 5, 10)


def test_holes_are_filled_under_the_even_odd_rule() -> None:
    outer = [[0.0, 0.0], [20.0, 0.0], [20.0, 20.0], [0.0, 20.0], [0.0, 0.0]]
    hole = [[5.0, 5.0], [15.0, 5.0], [15.0, 15.0], [5.0, 15.0], [5.0, 5.0]]
    out = _apply(
        PolygonMaskConfig(polygons=[[outer, hole]], fill=(7, 7, 7)),
        _gradient(20, 20),
        origin_x=0.0,
        origin_y=0.0,
    )
    assert _rgb(out, 2, 2) == (2, 2, 4)
    assert _rgb(out, 10, 10) == (7, 7, 7)
    assert _rgb(out, 18, 18) == (18, 18, 36)


def test_invert_fills_the_inside_instead() -> None:
    out = _apply(
        PolygonMaskConfig(polygons=[_SQUARE], fill=(4, 5, 6), invert=True),
        _gradient(40, 40),
        origin_x=0.0,
        origin_y=0.0,
    )
    assert _rgb(out, 5, 5) == (5, 5, 10)
    assert _rgb(out, 20, 20) == (4, 5, 6)
    assert _rgb(out, 35, 35) == (35, 35, 70)


def _page(
    *,
    affine: tuple[float, float, float, float, float, float] | None,
    crs: str | None,
) -> TiffPage:
    async def read(*, col: int, row: int, width: int, height: int) -> bytes:
        del col, row, width, height
        return b""

    return TiffPage(
        100,
        100,
        read,
        source_sha256=_SHA,
        page=0,
        affine=affine,
        crs=crs,
    )


def _features(ring: list[list[float]]) -> GeoFeatureCollection:
    return GeoFeatureCollection.from_features(
        [
            {
                "type": "Feature",
                "properties": {},
                "geometry": {"type": "Polygon", "coordinates": [ring]},
            }
        ],
        "test",
    )


def test_projection_maps_wgs84_through_the_crs_and_inverse_affine() -> None:
    # Page CRS is WGS84 itself and the affine maps pixel (col, row) corners to
    # (lon, lat) = (col / 10, 50 - row / 10): a WGS84 square around (2, 49)
    # must land on pixel corners (20, 10)-(40, 30).
    page = _page(affine=(0.1, 0.0, 0.0, 0.0, -0.1, 50.0), crs="EPSG:4326")
    ring = [[1.0, 48.0], [3.0, 48.0], [3.0, 50.0], [1.0, 50.0], [1.0, 48.0]]
    polygons = _project_features_to_pixel_polygons(
        _features(ring), page=page, tolerance_px=0.0
    )
    assert len(polygons) == 1
    points = polygons[0][0]
    xs = [point[0] for point in points]
    ys = [point[1] for point in points]
    assert abs(min(xs) - 10.0) < 1e-6
    assert abs(max(xs) - 30.0) < 1e-6
    assert abs(min(ys) - 0.0) < 1e-6
    assert abs(max(ys) - 20.0) < 1e-6


def test_projection_rejects_a_page_without_georeferencing() -> None:
    page = _page(affine=None, crs=None)
    with pytest.raises(UserFacingNodeError):
        _project_features_to_pixel_polygons(
            _features([[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 0.0]]),
            page=page,
            tolerance_px=0.0,
        )


def test_projection_rejects_a_collection_without_polygons() -> None:
    page = _page(affine=(0.1, 0.0, 0.0, 0.0, -0.1, 50.0), crs="EPSG:4326")
    features = GeoFeatureCollection.from_features(
        [
            {
                "type": "Feature",
                "properties": {},
                "geometry": {"type": "Point", "coordinates": [2.0, 49.0]},
            }
        ],
        "test",
    )
    with pytest.raises(UserFacingNodeError):
        _project_features_to_pixel_polygons(features, page=page, tolerance_px=0.0)


def _tiff_ref() -> Ref[TiffFile]:
    return Ref[TiffFile](
        artifact_id=UUID(int=7),
        artifact_type="file.tiff",
        schema_version=1,
        content_hash=_SHA,
    )


def _features_ref() -> Ref[GeoFeatureCollection]:
    return Ref[GeoFeatureCollection](
        artifact_id=UUID(int=9),
        artifact_type="geo.feature_collection",
        schema_version=1,
        content_hash=_SHA,
    )


def _virtual_ref(
    steps: list[RasterTransformStep],
) -> tuple[Ref[VirtualRaster], VirtualRaster]:
    model = VirtualRaster(source=_tiff_ref(), steps=steps)
    ref = Ref[VirtualRaster](
        artifact_id=UUID(int=8),
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_hash=_SHA,
    )
    return ref, model


def _mask_step() -> RasterTransformStep:
    return RasterTransformStep(
        transform_id="gis.polygon_mask",
        version=1,
        config=cast(
            JsonObject,
            PolygonMaskConfig(polygons=[_SQUARE]).model_dump(mode="json"),
        ),
    )


def _square_features() -> GeoFeatureCollection:
    return _features([[1.0, 48.0], [3.0, 48.0], [3.0, 50.0], [1.0, 50.0], [1.0, 48.0]])


def _wgs84_page() -> TiffPage:
    return _page(affine=(0.1, 0.0, 0.0, 0.0, -0.1, 50.0), crs="EPSG:4326")


async def test_node_appends_the_mask_step_onto_a_plain_tiff() -> None:
    features = _square_features()
    tiff_page = _wgs84_page()

    async def resolve(ref: ArtifactRef, workspace_id: UUID) -> object:
        del ref, workspace_id
        return features

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id, artifact_id, page
        return tiff_page

    node = MaskRasterNode(resolve_artifact=resolve, open_page=open_page)
    context = NodeExecutionContext(workspace_id=_WS)
    out = await node.run(
        context,
        MaskRasterConfig(simplify_tolerance_px=0.0),
        MaskRasterInput(raster=_tiff_ref(), features=_features_ref()),
    )
    assert out.raster.source.artifact_id == UUID(int=7)
    assert len(out.raster.steps) == 1
    assert out.raster.steps[0].transform_id == "gis.polygon_mask"
    assert context.output_metadata["step_kinds"] == ["gis.polygon_mask"]


async def test_node_flattens_onto_the_root_tiff_of_a_virtual_raster() -> None:
    features = _square_features()
    tiff_page = _wgs84_page()
    ref, model = _virtual_ref([_mask_step()])

    async def resolve(artifact: ArtifactRef, workspace_id: UUID) -> object:
        del workspace_id
        if artifact.artifact_id == UUID(int=8):
            return model
        return features

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id, artifact_id, page
        return tiff_page

    node = MaskRasterNode(resolve_artifact=resolve, open_page=open_page)
    out = await node.run(
        NodeExecutionContext(workspace_id=_WS),
        MaskRasterConfig(simplify_tolerance_px=0.0),
        MaskRasterInput(raster=ref, features=_features_ref()),
    )
    assert out.raster.source.artifact_id == UUID(int=7)
    assert [step.transform_id for step in out.raster.steps] == [
        "gis.polygon_mask",
        "gis.polygon_mask",
    ]


async def test_node_refuses_to_exceed_the_step_cap() -> None:
    features = _square_features()
    tiff_page = _wgs84_page()
    ref, model = _virtual_ref([_mask_step()] * MAX_VIRTUAL_RASTER_STEPS)

    async def resolve(artifact: ArtifactRef, workspace_id: UUID) -> object:
        del workspace_id
        if artifact.artifact_id == UUID(int=8):
            return model
        return features

    async def open_page(
        workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        del workspace_id, artifact_id, page
        return tiff_page

    node = MaskRasterNode(resolve_artifact=resolve, open_page=open_page)
    with pytest.raises(UserFacingNodeError):
        await node.run(
            NodeExecutionContext(workspace_id=_WS),
            MaskRasterConfig(simplify_tolerance_px=0.0),
            MaskRasterInput(raster=ref, features=_features_ref()),
        )


async def test_node_requires_an_artifact_resolver() -> None:
    node = MaskRasterNode(resolve_artifact=None, open_page=None)
    with pytest.raises(UserFacingNodeError):
        await node.run(
            NodeExecutionContext(workspace_id=_WS),
            MaskRasterConfig(),
            MaskRasterInput(raster=_tiff_ref(), features=_features_ref()),
        )


def test_fill_color_validation() -> None:
    with pytest.raises(ValueError):
        MaskRasterConfig(fill_color="white")
    assert MaskRasterConfig(fill_color="#FF8800").fill_color == "#FF8800"
