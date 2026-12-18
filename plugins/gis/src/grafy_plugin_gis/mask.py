"""Polygon mask transform and node for georeferenced virtual rasters.

The node projects a WGS84 feature collection into the source TIFF's pixel
space once, and the transform then paints every window pixel outside the
polygons with a fill color, lazily per tile and window. No derived raster is
materialized: the mask lives as one more step on ``image.virtual_raster@1``.
"""

import asyncio
import json
import re
from collections.abc import Awaitable, Callable
from typing import Annotated, Final, cast, final, override
from uuid import UUID

from PIL import Image, ImageChops, ImageDraw
from pydantic import BaseModel, ConfigDict, Field, field_validator
from pyproj import CRS, Transformer
from shapely import from_geojson  # pyright: ignore[reportUnknownVariableType]
from shapely.geometry import GeometryCollection, MultiPolygon, Polygon
from shapely.geometry.base import BaseGeometry
from shapely.ops import transform as transform_geometry
from shapely.ops import unary_union

from grafy_core.artifacts import (
    ArtifactRef,
    JsonObject,
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.config_ui import field_ui
from grafy_core.contracts.ocr import TiffPage, TiffPageOpener
from grafy_core.documents import TiffFile
from grafy_core.node_context import UserFacingNodeError
from grafy_core.node_ports import Ref
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.plugins import NodeCachePolicy
from grafy_core.raster_codec import decode_transform_png, encode_transform_png
from grafy_core.raster_transforms import (
    MAX_VIRTUAL_RASTER_STEPS,
    VIRTUAL_RASTER,
    RasterTransform,
    RasterTransformContext,
    RasterTransformStep,
    VirtualRaster,
)
from grafy_core.spatial_contracts import GeoFeatureCollection

from grafy_plugin_gis.declaration import GIS

_MAX_MASK_POINTS: Final = 200_000
_FILL_COLOR_PATTERN: Final = re.compile(r"^#[0-9a-fA-F]{6}$")

_parse_geojson = cast(Callable[[str], BaseGeometry], from_geojson)
_parse_crs = cast(Callable[[str], CRS], CRS.from_user_input)

_Point = Annotated[list[float], Field(min_length=2, max_length=2)]
_Ring = Annotated[list[_Point], Field(min_length=4)]
_PolygonRings = Annotated[list[_Ring], Field(min_length=1)]
_Channel = Annotated[int, Field(ge=0, le=255)]


class PolygonMaskConfig(BaseModel):
    """Pixel-space polygons plus the fill painted outside them.

    ``polygons`` holds source-pixel corner coordinates: polygons, then rings
    (first ring is the outer boundary, the rest are holes), then ``[x, y]``
    points. Rings combine with the even-odd rule, so holes and nested islands
    behave like GeoJSON polygons.
    """

    model_config = ConfigDict(extra="forbid")

    polygons: Annotated[list[_PolygonRings], Field(min_length=1)]
    fill: tuple[_Channel, _Channel, _Channel] = (255, 255, 255)
    invert: bool = False


def _ring_points_in_buffer(
    ring: list[list[float]],
    *,
    context: RasterTransformContext,
    scale: float,
) -> list[tuple[float, float]]:
    return [
        ((point[0] - context.origin_x) * scale, (point[1] - context.origin_y) * scale)
        for point in ring
    ]


def _rasterize_fill_mask(
    config: PolygonMaskConfig,
    *,
    width: int,
    height: int,
    scale: float,
    context: RasterTransformContext,
) -> Image.Image:
    """Mode ``L`` mask, 255 exactly where the fill color must be painted."""

    inside = Image.new("1", (width, height), 0)
    for polygon in config.polygons:
        for ring in polygon:
            points = _ring_points_in_buffer(ring, context=context, scale=scale)
            xs = [point[0] for point in points]
            ys = [point[1] for point in points]
            if max(xs) < 0 or min(xs) > width or max(ys) < 0 or min(ys) > height:
                continue
            layer = Image.new("1", (width, height), 0)
            ImageDraw.Draw(layer).polygon(points, fill=1)
            inside = ImageChops.logical_xor(inside, layer)
    inside_mask = inside.convert("L")
    if config.invert:
        return inside_mask
    return ImageChops.invert(inside_mask)


@final
class PolygonMaskTransform(RasterTransform[PolygonMaskConfig]):
    """Paints window pixels outside the configured polygons with a fill color."""

    transform_id = "gis.polygon_mask"
    version = 1
    implementation_revision = "1"
    config_model = PolygonMaskConfig

    @override
    def apply(
        self,
        png: bytes,
        config: PolygonMaskConfig,
        *,
        width: int,
        height: int,
        scale: float = 1.0,
        context: RasterTransformContext | None = None,
    ) -> bytes:
        if context is None:
            raise UserFacingNodeError(
                "Polygon mask transform requires the window position context"
            )
        fill_mask = _rasterize_fill_mask(
            config,
            width=width,
            height=height,
            scale=scale,
            context=context,
        )
        low, high = fill_mask.getextrema()
        if high == 0:
            return png
        if low == 255:
            fill_only = Image.new("RGB", (width, height), config.fill)
            return encode_transform_png(fill_only, width=width, height=height)
        image = decode_transform_png(png, width=width, height=height)
        fill_image = Image.new("RGB", (width, height), config.fill)
        masked = Image.composite(fill_image, image, fill_mask)
        return encode_transform_png(masked, width=width, height=height)


GIS.register_raster_transform(PolygonMaskTransform())


type ArtifactValueResolver = Callable[[ArtifactRef, UUID], Awaitable[object]]


def _parse_fill_color(value: str) -> tuple[int, int, int]:
    return (int(value[1:3], 16), int(value[3:5], 16), int(value[5:7], 16))


class MaskRasterConfig(NodeConfig):
    page: int = Field(default=0, ge=0, title="TIFF page (zero-based)")
    fill_color: str = Field(
        default="#ffffff",
        title="Fill color",
        description="Hex color painted over the masked-out area.",
        json_schema_extra=field_ui(widget="color"),
    )
    simplify_tolerance_px: float = Field(
        default=8.0,
        ge=0.0,
        le=1_000.0,
        title="Simplify tolerance (px)",
        description=(
            "Boundary simplification in source pixels before the mask is stored; "
            "0 keeps every vertex. At 1:126,000 one pixel is about 5 m on the "
            "ground, so the default stays far below print and OCR window scale."
        ),
    )
    invert: bool = Field(
        default=False,
        title="Mask inside instead of outside",
        json_schema_extra=field_ui(widget="switch"),
    )

    @field_validator("fill_color")
    @classmethod
    def validate_fill_color(cls, value: str) -> str:
        if _FILL_COLOR_PATTERN.fullmatch(value) is None:
            raise ValueError("fill_color must be a hex color like #ffffff")
        return value


class MaskRasterInput(NodeInput):
    raster: Annotated[
        Ref[TiffFile] | Ref[VirtualRaster],
        Field(
            title="TIFF",
            description="Georeferenced TIFF or virtual raster to mask lazily.",
        ),
    ]
    features: Annotated[
        Ref[GeoFeatureCollection],
        Field(
            title="Features",
            description=(
                "WGS84 feature collection whose polygons bound the kept area."
            ),
        ),
    ]


class MaskRasterOutput(NodeOutput):
    raster: Annotated[
        VirtualRaster,
        Field(
            title="Masked virtual raster",
            description=(
                "Lazy virtual raster with the polygon mask appended; previewed in "
                "the TIFF viewer and applied on demand to detector and OCR windows."
            ),
        ),
    ]


def _polygonal(geometry: BaseGeometry) -> BaseGeometry:
    """Keep only the polygonal parts of a geometry."""

    if isinstance(geometry, Polygon | MultiPolygon):
        return geometry
    if isinstance(geometry, GeometryCollection):
        # shapely types GeometryCollection.geoms as a sequence of Unknown.
        children = cast(
            list[BaseGeometry],
            list(geometry.geoms),  # pyright: ignore[reportUnknownMemberType, reportUnknownArgumentType]
        )
        parts = [_polygonal(child) for child in children]
        return unary_union([part for part in parts if not part.is_empty])
    return GeometryCollection()


def _project_features_to_pixel_polygons(
    features: GeoFeatureCollection,
    *,
    page: TiffPage,
    tolerance_px: float,
) -> list[list[list[list[float]]]]:
    """Project WGS84 feature polygons into source-pixel corner coordinates."""

    if page.affine is None or page.crs is None:
        raise UserFacingNodeError(
            "The raster is not georeferenced; connect a georeferenced TIFF"
        )
    geometries: list[BaseGeometry] = []
    for feature in features.features:
        geometry = feature.get("geometry")
        if not isinstance(geometry, dict):
            continue
        parsed = _parse_geojson(json.dumps(geometry))
        if not parsed.is_empty:
            geometries.append(parsed)
    if not geometries:
        raise UserFacingNodeError("The feature collection has no geometries")
    merged = _polygonal(unary_union(geometries))
    if isinstance(merged, GeometryCollection) or merged.is_empty:
        raise UserFacingNodeError(
            "The feature collection contains no polygonal area to mask with"
        )

    transformer = Transformer.from_crs(
        CRS.from_epsg(4326), _parse_crs(page.crs), always_xy=True
    )
    projected = transform_geometry(transformer.transform, merged)

    a, b, c, d, e, f = page.affine
    determinant = a * e - b * d
    if determinant == 0:
        raise UserFacingNodeError("The raster georeferencing is not invertible")

    def to_pixel(x: float, y: float, z: float | None = None) -> tuple[float, float]:
        del z
        return (
            (e * (x - c) - b * (y - f)) / determinant,
            (a * (y - f) - d * (x - c)) / determinant,
        )

    pixel_geometry = transform_geometry(to_pixel, projected)
    if tolerance_px > 0:
        pixel_geometry = pixel_geometry.simplify(tolerance_px, preserve_topology=True)

    polygons: list[list[list[list[float]]]] = []
    parts: list[BaseGeometry] = (
        list(pixel_geometry.geoms)
        if isinstance(pixel_geometry, MultiPolygon)
        else [pixel_geometry]
    )
    point_count = 0
    for part in parts:
        if not isinstance(part, Polygon) or part.is_empty:
            continue
        rings: list[list[list[float]]] = []
        for ring in (part.exterior, *part.interiors):
            coordinates = [
                [round(float(x), 2), round(float(y), 2)] for x, y in ring.coords
            ]
            point_count += len(coordinates)
            rings.append(coordinates)
        if rings:
            polygons.append(rings)
    if not polygons:
        raise UserFacingNodeError("The projected boundary has no polygon rings")
    if point_count > _MAX_MASK_POINTS:
        raise UserFacingNodeError(
            f"The mask boundary has {point_count:,} points (maximum is "
            f"{_MAX_MASK_POINTS:,}); increase the simplify tolerance"
        )
    return polygons


@GIS.node(
    operator_id="gis.raster.mask",
    version=1,
    title="Mask raster by features",
    factory=lambda context: MaskRasterNode(
        resolve_artifact=(
            context.values.resolve if context.values is not None else None
        ),
        open_page=context.open_tiff_page,
    ),
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class MaskRasterNode(Node[MaskRasterConfig, MaskRasterInput, MaskRasterOutput]):
    """Masks a georeferenced raster to a feature collection, lazily per window."""

    def __init__(
        self,
        *,
        resolve_artifact: ArtifactValueResolver | None,
        open_page: TiffPageOpener | None,
    ) -> None:
        self._resolve_artifact = resolve_artifact
        self._open_page = open_page

    @override
    async def run(
        self,
        context: NodeExecutionContext,
        config: MaskRasterConfig,
        inputs: MaskRasterInput,
        /,
    ) -> MaskRasterOutput:
        if self._resolve_artifact is None:
            raise UserFacingNodeError(
                "Cannot read input artifacts without an artifact resolver"
            )
        if self._open_page is None:
            raise UserFacingNodeError("TIFF window reading is unavailable")

        resolved_features = await self._resolve_artifact(
            inputs.features, context.workspace_id
        )
        if not isinstance(resolved_features, GeoFeatureCollection):
            raise UserFacingNodeError("Features input is not a feature collection")

        if inputs.raster.key() == VIRTUAL_RASTER.key:
            resolved_raster = await self._resolve_artifact(
                inputs.raster, context.workspace_id
            )
            if not isinstance(resolved_raster, VirtualRaster):
                raise UserFacingNodeError("Input artifact is not a virtual raster")
            root_source = resolved_raster.source
            upstream_steps = list(resolved_raster.steps)
        else:
            root_source = Ref[TiffFile].model_validate(inputs.raster.model_dump())
            upstream_steps = []

        page = await self._open_page(
            context.workspace_id, inputs.raster.artifact_id, page=config.page
        )
        polygons = await asyncio.to_thread(
            _project_features_to_pixel_polygons,
            resolved_features,
            page=page,
            tolerance_px=config.simplify_tolerance_px,
        )

        mask_config = PolygonMaskConfig(
            polygons=polygons,
            fill=_parse_fill_color(config.fill_color),
            invert=config.invert,
        )
        mask_step = RasterTransformStep(
            transform_id=PolygonMaskTransform.transform_id,
            version=PolygonMaskTransform.version,
            config=cast(JsonObject, mask_config.model_dump(mode="json")),
        )
        combined = [*upstream_steps, mask_step]
        if len(combined) > MAX_VIRTUAL_RASTER_STEPS:
            raise UserFacingNodeError(
                f"Virtual raster has {len(combined)} transform steps "
                f"(maximum is {MAX_VIRTUAL_RASTER_STEPS})."
            )
        context.output_metadata["step_count"] = len(combined)
        context.output_metadata["step_kinds"] = [step.transform_id for step in combined]
        context.output_metadata["mask_polygon_count"] = len(polygons)
        context.output_metadata["mask_point_count"] = sum(
            len(ring) for polygon in polygons for ring in polygon
        )
        return MaskRasterOutput(
            raster=VirtualRaster(source=root_source, steps=combined)
        )


__all__ = [
    "MaskRasterConfig",
    "MaskRasterInput",
    "MaskRasterNode",
    "MaskRasterOutput",
    "PolygonMaskConfig",
    "PolygonMaskTransform",
]
