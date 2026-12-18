"""Shapely raster mask compilers and virtual-raster mask node behavior."""

from __future__ import annotations

import math
from io import BytesIO
from pathlib import Path
from uuid import UUID

import pytest
from PIL import Image

from grafy_core.artifacts import ArtifactRef
from grafy_core.contracts.ocr import PixelAffine, TiffPage
from grafy_core.documents import TiffFile
from grafy_core.node_context import NodeExecutionContext, UserFacingNodeError
from grafy_core.node_ports import Ref
from grafy_core.raster_transforms import (
    MAX_VIRTUAL_RASTER_MASKS,
    VIRTUAL_RASTER,
    VIRTUAL_RASTER_ARTIFACT,
    RasterMask,
    RasterTransformContext,
    RasterTransformStep,
    VirtualRaster,
    apply_raster_steps,
    resolve_raster_steps,
)
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.materialization import MaterializationProvenance
from grafy_core.runtime.persistence import ArtifactWriteContext
from grafy_core.spatial_contracts import GeoFeatureCollection
from grafy_plugin_gis.artifacts import GEO_FEATURE_COLLECTION
from grafy_plugin_gis.mask import (
    MaskRasterConfig,
    MaskRasterInput,
    MaskRasterNode,
    ShapelyRasterMaskCompiler,
)
from grafy_plugin_gis.legacy_mask import PolygonMaskConfig, PolygonMaskTransform
from grafy_plugin_gis.persistence import feature_collection_artifact
from grafy_plugin_gis.plugin import GIS
from grafy_storage import LocalFileObjectStore

_WS = UUID(int=1)
_SHA = "b" * 64
_AFFINE: PixelAffine = (0.1, 0.0, 0.0, 0.0, -0.1, 50.0)


def _feature_ref() -> ArtifactRef:
    return ArtifactRef(
        artifact_id=UUID(int=9),
        artifact_type="geo.feature_collection",
        schema_version=1,
        content_hash=_SHA,
    )


def _mask(
    *,
    invert: bool = False,
    tolerance: float = 0.0,
    fill: tuple[int, int, int] = (255, 255, 255),
) -> RasterMask:
    return RasterMask(
        features=_feature_ref(),
        invert=invert,
        simplify_tolerance_px=tolerance,
        fill=fill,
    )


def _features(*geometries: dict[str, object]) -> GeoFeatureCollection:
    return GeoFeatureCollection.from_features(
        [
            {
                "type": "Feature",
                "properties": {},
                "geometry": geometry,
            }
            for geometry in geometries
        ],
        "test",
    )


def _polygon(ring: list[list[float]], *holes: list[list[float]]) -> dict[str, object]:
    return {
        "type": "Polygon",
        "coordinates": [ring, *holes],
    }


def _pixel_ring(
    left: float,
    top: float,
    right: float,
    bottom: float,
) -> list[list[float]]:
    """Convert a pixel rectangle through the test page's inverse affine."""

    return [
        [left * 0.1, 50.0 - bottom * 0.1],
        [right * 0.1, 50.0 - bottom * 0.1],
        [right * 0.1, 50.0 - top * 0.1],
        [left * 0.1, 50.0 - top * 0.1],
        [left * 0.1, 50.0 - bottom * 0.1],
    ]


def _pixel_rect_features(
    left: float,
    top: float,
    right: float,
    bottom: float,
) -> GeoFeatureCollection:
    return _features(_polygon(_pixel_ring(left, top, right, bottom)))


def _geo_rect(
    west: float,
    south: float,
    east: float,
    north: float,
) -> GeoFeatureCollection:
    return _features(
        _polygon(
            [
                [west, south],
                [east, south],
                [east, north],
                [west, north],
                [west, south],
            ]
        )
    )


def _compile_pixel(
    layers: list[tuple[GeoFeatureCollection, RasterMask]],
    *,
    affine: PixelAffine = _AFFINE,
    page_width: int = 100,
    page_height: int = 100,
):
    return ShapelyRasterMaskCompiler().compile_pixel_mask(
        layers,
        affine=affine,
        crs="EPSG:4326",
        page_width=page_width,
        page_height=page_height,
    )


def _alpha_at(image: Image.Image, x: int, y: int) -> int:
    value = image.getpixel((x, y))
    assert isinstance(value, int)
    return value


def _assert_bounds(
    actual: tuple[float, float, float, float] | None,
    expected: tuple[float, float, float, float],
) -> None:
    assert actual is not None
    assert all(
        math.isclose(observed, wanted, abs_tol=1e-6)
        for observed, wanted in zip(actual, expected, strict=True)
    )


def _rgb_at(image: Image.Image, x: int, y: int) -> tuple[int, int, int]:
    value = image.getpixel((x, y))
    assert isinstance(value, tuple)
    return int(value[0]), int(value[1]), int(value[2])


def _page(
    *,
    affine: PixelAffine | None = _AFFINE,
    crs: str | None = "EPSG:4326",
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


def _tiff_ref() -> Ref[TiffFile]:
    return Ref[TiffFile](
        artifact_id=UUID(int=7),
        artifact_type="file.tiff",
        schema_version=1,
        content_hash=_SHA,
    )


def _features_ref() -> Ref[GeoFeatureCollection]:
    return Ref[GeoFeatureCollection].model_validate(_feature_ref().model_dump())


def _virtual_ref(artifact_id: UUID) -> Ref[VirtualRaster]:
    return Ref[VirtualRaster](
        artifact_id=artifact_id,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_hash=_SHA,
    )


def _write_context(workspace_id: UUID, node_id: str) -> ArtifactWriteContext:
    return ArtifactWriteContext(
        node_context=NodeExecutionContext(
            workspace_id=workspace_id,
            node_id=node_id,
        ),
        provenance=MaterializationProvenance(refs_by_input={}),
    )


def test_pixel_mask_classifies_and_rasterizes_a_rectangle() -> None:
    compiled = _compile_pixel(
        [(_pixel_rect_features(10, 10, 30, 30), _mask(fill=(1, 2, 3)))]
    )

    assert compiled.fill == (1, 2, 3)
    _assert_bounds(compiled.pixel_bounds, (10, 10, 30, 30))
    assert compiled.classify_rect(12, 12, 20, 20) == "inside"
    assert compiled.classify_rect(40, 40, 50, 50) == "disjoint"
    assert compiled.classify_rect(20, 20, 40, 40) == "intersects"

    alpha = compiled.rasterize_alpha(
        origin_x=0,
        origin_y=0,
        width=40,
        height=40,
        scale_x=1,
        scale_y=1,
    )
    assert alpha.mode == "L"
    assert alpha.size == (40, 40)
    assert _alpha_at(alpha, 5, 5) == 0
    assert _alpha_at(alpha, 15, 15) == 255
    assert _alpha_at(alpha, 35, 35) == 0


def test_pixel_mask_invert_and_chained_masks() -> None:
    inverted = _compile_pixel(
        [(_pixel_rect_features(10, 10, 30, 30), _mask(invert=True))]
    )
    alpha = inverted.rasterize_alpha(
        origin_x=0,
        origin_y=0,
        width=40,
        height=40,
        scale_x=1,
        scale_y=1,
    )
    assert _alpha_at(alpha, 20, 20) == 0
    assert _alpha_at(alpha, 5, 5) == 255

    chained = _compile_pixel(
        [
            (_pixel_rect_features(10, 10, 60, 60), _mask()),
            (_pixel_rect_features(20, 20, 80, 80), _mask()),
        ]
    )
    _assert_bounds(chained.pixel_bounds, (20, 20, 60, 60))

    frame = _compile_pixel(
        [
            (_pixel_rect_features(10, 10, 30, 30), _mask()),
            (_pixel_rect_features(15, 15, 25, 25), _mask(invert=True)),
        ]
    )
    frame_alpha = frame.rasterize_alpha(
        origin_x=0,
        origin_y=0,
        width=40,
        height=40,
        scale_x=1,
        scale_y=1,
    )
    assert _alpha_at(frame_alpha, 12, 12) == 255
    assert _alpha_at(frame_alpha, 20, 20) == 0
    assert frame.classify_rect(18, 18, 22, 22) == "disjoint"


def test_pixel_mask_preserves_holes_and_islands_inside_holes() -> None:
    outer = _pixel_ring(0, 0, 40, 40)
    hole = _pixel_ring(10, 10, 30, 30)
    island = _pixel_ring(15, 15, 25, 25)
    features = _features(_polygon(outer, hole), _polygon(island))
    compiled = _compile_pixel([(features, _mask())])

    alpha = compiled.rasterize_alpha(
        origin_x=0,
        origin_y=0,
        width=40,
        height=40,
        scale_x=1,
        scale_y=1,
    )
    assert _alpha_at(alpha, 5, 5) == 255
    assert _alpha_at(alpha, 12, 12) == 0
    assert _alpha_at(alpha, 20, 20) == 255
    assert _alpha_at(alpha, 35, 35) == 255
    assert compiled.classify_rect(18, 18, 22, 22) == "inside"
    assert compiled.classify_rect(11, 11, 14, 14) == "disjoint"


def test_pixel_mask_repairs_self_intersecting_polygons() -> None:
    # Use an explicit bow-tie in pixel coordinates, converted to WGS84.
    bow_tie = _features(
        _polygon(
            [
                [1.0, 49.0],
                [3.0, 47.0],
                [1.0, 47.0],
                [3.0, 49.0],
                [1.0, 49.0],
            ]
        )
    )
    compiled = _compile_pixel([(bow_tie, _mask())])
    _assert_bounds(compiled.pixel_bounds, (10, 10, 30, 30))
    alpha = compiled.rasterize_alpha(
        origin_x=0,
        origin_y=0,
        width=40,
        height=40,
        scale_x=1,
        scale_y=1,
    )
    assert _alpha_at(alpha, 15, 15) == 255
    assert _alpha_at(alpha, 5, 5) == 0


def test_pixel_mask_supports_non_square_buffer_scales() -> None:
    compiled = _compile_pixel([(_pixel_rect_features(10, 10, 30, 30), _mask())])
    alpha = compiled.rasterize_alpha(
        origin_x=0,
        origin_y=0,
        width=80,
        height=40,
        scale_x=2,
        scale_y=1,
    )
    assert alpha.size == (80, 40)
    assert _alpha_at(alpha, 30, 20) == 255
    assert _alpha_at(alpha, 10, 20) == 0
    assert _alpha_at(alpha, 30, 5) == 0


def test_pixel_mask_validates_page_and_georeferencing() -> None:
    features = _pixel_rect_features(10, 10, 30, 30)
    with pytest.raises(UserFacingNodeError, match="dimensions"):
        _compile_pixel([(features, _mask())], page_width=0)
    with pytest.raises(UserFacingNodeError, match="not invertible"):
        _compile_pixel(
            [(features, _mask())],
            affine=(0.0, 0.0, 0.0, 0.0, 0.0, 50.0),
        )


def test_mask_extraction_rejects_empty_and_non_polygonal_collections() -> None:
    with pytest.raises(UserFacingNodeError, match="no geometries"):
        _compile_pixel([(_features(), _mask())])
    points = _features({"type": "Point", "coordinates": [1.0, 49.0]})
    with pytest.raises(UserFacingNodeError, match="no polygonal area"):
        _compile_pixel([(points, _mask())])


def test_geo_mask_clips_bounds_and_classifies_xyz_tiles() -> None:
    compiled = ShapelyRasterMaskCompiler().compile_geo_mask(
        [(_geo_rect(-180, -85.05112878, -10, 85.05112878), _mask())]
    )
    assert compiled.clip_bounds_wgs84((0, 0, 10, 10)) is None
    _assert_bounds(
        compiled.clip_bounds_wgs84((-100, -20, -20, 20)),
        (-100, -20, -20, 20),
    )
    assert compiled.classify_xyz_tile(2, 0, 0) == "inside"
    assert compiled.classify_xyz_tile(2, 3, 0) == "disjoint"

    partial = ShapelyRasterMaskCompiler().compile_geo_mask(
        [(_geo_rect(-10, -10, 10, 10), _mask())]
    )
    assert partial.classify_xyz_tile(1, 0, 0) == "intersects"
    assert partial.classify_xyz_tile(1, 1, 1) == "intersects"
    assert partial.classify_xyz_tile(2, 0, 3) == "disjoint"


def test_geo_mask_rasterizes_xyz_tiles_with_exact_alpha() -> None:
    compiled = ShapelyRasterMaskCompiler().compile_geo_mask(
        [(_geo_rect(-180, -85.05112878, -90, 85.05112878), _mask())]
    )
    alpha = compiled.rasterize_xyz_tile_alpha(1, 0, 0, size=32)
    assert alpha.mode == "L"
    assert alpha.size == (32, 32)
    assert _alpha_at(alpha, 8, 16) == 255
    assert _alpha_at(alpha, 24, 16) == 0

    empty = compiled.rasterize_xyz_tile_alpha(1, 1, 0, size=32)
    assert all(_alpha_at(empty, x, y) == 0 for y in range(32) for x in range(32))


def test_geo_mask_invert_and_chained_masks() -> None:
    inverted = ShapelyRasterMaskCompiler().compile_geo_mask(
        [(_geo_rect(-10, -10, 10, 10), _mask(invert=True))]
    )
    assert inverted.clip_bounds_wgs84((0, 0, 5, 5)) is None
    assert inverted.clip_bounds_wgs84((20, 20, 30, 30)) is not None

    chained = ShapelyRasterMaskCompiler().compile_geo_mask(
        [
            (_geo_rect(-180, -85.05112878, 0, 85.05112878), _mask()),
            (_geo_rect(-90, -85.05112878, -45, 85.05112878), _mask()),
        ]
    )
    _assert_bounds(
        chained.clip_bounds_wgs84((-180, -85, 180, 85)),
        (-90, -85, -45, 85),
    )


async def test_node_resolves_stored_features_and_chains_virtual_rasters(
    tmp_path: Path,
) -> None:
    features = _pixel_rect_features(10, 10, 30, 30)
    uow = InMemoryUnitOfWork()
    values = ArtifactValues(
        (feature_collection_artifact(), VIRTUAL_RASTER_ARTIFACT),
        uow=uow,
        storage=LocalFileObjectStore(tmp_path / "objects"),
        bucket="test",
        storage_backend="local",
    )
    stored_features = await values.write(
        GEO_FEATURE_COLLECTION.key,
        features,
        _write_context(_WS, "features"),
    )
    features_input = Ref[GeoFeatureCollection].model_validate(
        stored_features.model_dump()
    )
    opened: list[tuple[UUID, int]] = []

    async def open_page(
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        page: int,
    ) -> TiffPage:
        del workspace_id
        opened.append((artifact_id, page))
        return _page()

    node = MaskRasterNode(resolve_artifact=values.resolve, open_page=open_page)
    first_context = NodeExecutionContext(workspace_id=_WS)
    first = await node.run(
        first_context,
        MaskRasterConfig(fill_color="#123456"),
        MaskRasterInput(raster=_tiff_ref(), features=features_input),
    )
    assert first.raster.source.artifact_id == UUID(int=7)
    assert first.raster.steps == []
    assert len(first.raster.masks) == 1
    assert first.raster.masks[0].fill == (0x12, 0x34, 0x56)
    assert type(first.raster.masks[0].features) is ArtifactRef
    assert first_context.output_metadata["step_count"] == 0
    assert first_context.output_metadata["step_kinds"] == []
    assert first_context.output_metadata["mask_count"] == 1
    assert first_context.output_metadata["mask_pixel_bounds"] == [
        10.0,
        10.0,
        30.0,
        30.0,
    ]

    upstream_step = RasterTransformStep(
        transform_id="existing.transform",
        version=1,
        config={},
    )
    stored_virtual = VirtualRaster(
        source=first.raster.source,
        steps=[upstream_step],
        masks=first.raster.masks,
    )
    virtual_ref = await values.write(
        VIRTUAL_RASTER.key,
        stored_virtual,
        _write_context(_WS, "virtual"),
    )
    virtual_input = Ref[VirtualRaster].model_validate(virtual_ref.model_dump())
    second_context = NodeExecutionContext(workspace_id=_WS)
    second = await node.run(
        second_context,
        MaskRasterConfig(),
        MaskRasterInput(raster=virtual_input, features=features_input),
    )
    assert second.raster.source.artifact_id == UUID(int=7)
    assert [step.transform_id for step in second.raster.steps] == ["existing.transform"]
    assert len(second.raster.masks) == 2
    assert second_context.output_metadata["step_count"] == 1
    assert second_context.output_metadata["step_kinds"] == ["existing.transform"]
    assert second_context.output_metadata["mask_count"] == 2
    assert opened == [
        (UUID(int=7), 0),
        (virtual_ref.artifact_id, 0),
    ]


async def test_node_enforces_the_mask_cap() -> None:
    features = _pixel_rect_features(10, 10, 30, 30)
    virtual = VirtualRaster(
        source=_tiff_ref(),
        masks=[_mask() for _ in range(MAX_VIRTUAL_RASTER_MASKS)],
    )
    virtual_id = UUID(int=8)

    async def resolve(artifact: ArtifactRef, workspace_id: UUID) -> object:
        del workspace_id
        if artifact.artifact_id == virtual_id:
            return virtual
        return features

    async def open_page(
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        page: int,
    ) -> TiffPage:
        del workspace_id, artifact_id, page
        return _page()

    node = MaskRasterNode(resolve_artifact=resolve, open_page=open_page)
    with pytest.raises(UserFacingNodeError, match="maximum"):
        await node.run(
            NodeExecutionContext(workspace_id=_WS),
            MaskRasterConfig(),
            MaskRasterInput(
                raster=_virtual_ref(virtual_id),
                features=_features_ref(),
            ),
        )


async def test_node_requires_georeferencing_and_dependencies() -> None:
    features = _pixel_rect_features(10, 10, 30, 30)

    async def resolve(artifact: ArtifactRef, workspace_id: UUID) -> object:
        del artifact, workspace_id
        return features

    async def open_page(
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        page: int,
    ) -> TiffPage:
        del workspace_id, artifact_id, page
        return _page(affine=None, crs=None)

    node = MaskRasterNode(resolve_artifact=resolve, open_page=open_page)
    with pytest.raises(UserFacingNodeError, match="not georeferenced"):
        await node.run(
            NodeExecutionContext(workspace_id=_WS),
            MaskRasterConfig(),
            MaskRasterInput(raster=_tiff_ref(), features=_features_ref()),
        )

    missing = MaskRasterNode(resolve_artifact=None, open_page=None)
    with pytest.raises(UserFacingNodeError, match="artifact resolver"):
        await missing.run(
            NodeExecutionContext(workspace_id=_WS),
            MaskRasterConfig(),
            MaskRasterInput(raster=_tiff_ref(), features=_features_ref()),
        )


def test_fill_color_validation() -> None:
    with pytest.raises(ValueError):
        MaskRasterConfig(fill_color="white")
    assert MaskRasterConfig(fill_color="#FF8800").fill_color == "#FF8800"


def test_legacy_polygon_mask_descriptor_resolves_and_renders_at_nonzero_origin() -> (
    None
):
    source = Image.new("RGB", (8, 8), (10, 20, 30))
    buffer = BytesIO()
    source.save(buffer, format="PNG")
    source_png = buffer.getvalue()
    config = PolygonMaskConfig(
        polygons=[
            [
                [
                    [4.0, 4.0],
                    [8.0, 4.0],
                    [8.0, 8.0],
                    [4.0, 8.0],
                    [4.0, 4.0],
                ]
            ]
        ],
        fill=(1, 2, 3),
    )
    step = RasterTransformStep(
        transform_id="gis.polygon_mask",
        version=1,
        config=config.model_dump(mode="json"),
    )
    transforms = {transform.key: transform for transform in GIS.raster_transforms}

    resolved = resolve_raster_steps([step], transforms)
    assert len(resolved) == 1
    assert isinstance(resolved[0][1], PolygonMaskConfig)

    rendered = apply_raster_steps(
        source_png,
        [step],
        transforms,
        width=8,
        height=8,
        context=RasterTransformContext(origin_x=2, origin_y=3),
    )
    with Image.open(BytesIO(rendered)) as opened:
        image = opened.convert("RGB")
    assert _rgb_at(image, 1, 1) == (1, 2, 3)
    assert _rgb_at(image, 3, 3) == (10, 20, 30)
    assert _rgb_at(image, 7, 7) == (1, 2, 3)

    with pytest.raises(UserFacingNodeError, match="window position context"):
        PolygonMaskTransform().apply(
            source_png,
            config,
            width=8,
            height=8,
        )
