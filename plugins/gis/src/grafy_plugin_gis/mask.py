"""Spatial raster masks compiled from WGS84 feature collections.

The node stores a small, reference-backed mask description on a virtual raster.
The GIS plugin compiles that description into pixel or Web Mercator geometry when
a consumer needs to classify or rasterize a window.
"""

import asyncio
import json
import re
from collections.abc import Awaitable, Callable, Sequence
from typing import Annotated, Final, cast, final, override
from uuid import UUID

from PIL import Image, ImageChops, ImageDraw
from pydantic import Field, field_validator
from pyproj import CRS, Transformer
from shapely import from_geojson  # pyright: ignore[reportUnknownVariableType]
from shapely import make_valid, prepare  # pyright: ignore[reportUnknownVariableType]
from shapely.geometry import GeometryCollection, MultiPolygon, Polygon, box
from shapely.geometry.base import BaseGeometry
from shapely.ops import transform as transform_geometry
from shapely.ops import unary_union

from grafy_core.artifacts import (
    ArtifactRef,
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.nodes.config_ui import field_ui
from grafy_core.contracts.ocr import PixelAffine, TiffPageOpener
from grafy_core.artifacts.documents import TiffFile
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.nodes.ports import Ref
from grafy_core.nodes import Node, NodeExecutionContext
from grafy_core.plugins import NodeCachePolicy
from grafy_core.raster.masks import (
    CompiledGeoMask,
    CompiledPixelMask,
    MaskRelation,
)
from grafy_core.raster.transforms import (
    MAX_VIRTUAL_RASTER_MASKS,
    VIRTUAL_RASTER,
    RasterMask,
    VirtualRaster,
)
from grafy_core.spatial.bounds import GeoBounds
from grafy_core.spatial.contracts import GeoFeatureCollection

from grafy_plugin_gis.declaration import GIS

_FILL_COLOR_PATTERN: Final = re.compile(r"^#[0-9a-fA-F]{6}$")
_HALF_WORLD: Final = 20037508.342789244
_MAX_LAT: Final = 85.05112878

_parse_geojson = cast(Callable[[str], BaseGeometry], from_geojson)
_parse_crs = cast(Callable[[str], CRS], CRS.from_user_input)

type _PointMapper = Callable[[float, float], tuple[float, float]]


def _polygonal(geometry: BaseGeometry) -> BaseGeometry:
    """Keep only the polygonal parts of a geometry."""

    if isinstance(geometry, Polygon | MultiPolygon):
        return geometry
    if isinstance(geometry, GeometryCollection):
        # Shapely types GeometryCollection.geoms as a sequence of Unknown.
        children = cast(
            list[BaseGeometry],
            list(geometry.geoms),  # pyright: ignore[reportUnknownMemberType, reportUnknownArgumentType]
        )
        parts = [_polygonal(child) for child in children]
        return unary_union([part for part in parts if not part.is_empty])
    return GeometryCollection()


def _extract_polygonal(features: GeoFeatureCollection) -> BaseGeometry:
    """Read, repair, and merge all polygonal feature geometries."""

    geometries: list[BaseGeometry] = []
    for feature in features.features:
        geometry = feature.get("geometry")
        if not isinstance(geometry, dict):
            continue
        parsed = _parse_geojson(json.dumps(geometry))
        if not parsed.is_valid:
            parsed = make_valid(parsed)
        if not parsed.is_empty:
            geometries.append(parsed)
    if not geometries:
        raise UserFacingNodeError("The feature collection has no geometries")

    merged = _polygonal(unary_union(geometries))
    if merged.is_empty or not isinstance(merged, Polygon | MultiPolygon):
        raise UserFacingNodeError(
            "The feature collection contains no polygonal area to mask with"
        )
    return merged


def _polygon_parts(geometry: BaseGeometry) -> list[Polygon]:
    """Return the polygon members of a polygonal geometry."""

    if isinstance(geometry, Polygon):
        return [] if geometry.is_empty else [geometry]
    if isinstance(geometry, MultiPolygon):
        return [part for part in geometry.geoms if not part.is_empty]
    if isinstance(geometry, GeometryCollection):
        children = cast(
            list[BaseGeometry],
            list(geometry.geoms),  # pyright: ignore[reportUnknownMemberType, reportUnknownArgumentType]
        )
        parts: list[Polygon] = []
        for child in children:
            parts.extend(_polygon_parts(child))
        return parts
    return []


def _draw_polygon(
    output: Image.Image,
    polygon: Polygon,
    map_point: _PointMapper,
) -> Image.Image:
    """Draw one polygon, preserving holes when nested islands are present."""

    exterior = [map_point(float(x), float(y)) for x, y in polygon.exterior.coords]
    if not polygon.interiors:
        ImageDraw.Draw(output).polygon(exterior, fill=255)
        return output

    temporary = Image.new("L", output.size, 0)
    draw = ImageDraw.Draw(temporary)
    draw.polygon(exterior, fill=255)
    for interior in polygon.interiors:
        draw.polygon(
            [map_point(float(x), float(y)) for x, y in interior.coords],
            fill=0,
        )
    return ImageChops.lighter(output, temporary)


def _rasterize_polygonal(
    geometry: BaseGeometry,
    output: Image.Image,
    map_point: _PointMapper,
) -> Image.Image:
    for polygon in _polygon_parts(_polygonal(geometry)):
        output = _draw_polygon(output, polygon, map_point)
    return output


class ShapelyCompiledPixelMask:
    """A spatial mask in one TIFF page's pixel coordinate system."""

    def __init__(
        self,
        *,
        kept: BaseGeometry,
        fill: tuple[int, int, int],
    ) -> None:
        self._kept = kept
        self._fill = fill

    @property
    def fill(self) -> tuple[int, int, int]:
        return self._fill

    @property
    def pixel_bounds(self) -> tuple[float, float, float, float] | None:
        if self._kept.is_empty:
            return None
        min_x, min_y, max_x, max_y = self._kept.bounds
        return float(min_x), float(min_y), float(max_x), float(max_y)

    def classify_rect(
        self,
        left: float,
        top: float,
        right: float,
        bottom: float,
    ) -> MaskRelation:
        if self._kept.is_empty:
            return "disjoint"
        rect = box(left, top, right, bottom)
        if self._kept.disjoint(rect):
            return "disjoint"
        if self._kept.contains(rect):
            return "inside"
        return "intersects"

    def rasterize_alpha(
        self,
        *,
        origin_x: float,
        origin_y: float,
        width: int,
        height: int,
        scale_x: float,
        scale_y: float,
    ) -> Image.Image:
        output = Image.new("L", (width, height), 0)
        if self._kept.is_empty:
            return output

        clip = box(
            origin_x,
            origin_y,
            origin_x + width / scale_x,
            origin_y + height / scale_y,
        )
        clipped = _polygonal(self._kept.intersection(clip))

        def to_buffer(x: float, y: float) -> tuple[float, float]:
            return (x - origin_x) * scale_x, (y - origin_y) * scale_y

        return _rasterize_polygonal(clipped, output, to_buffer)


class ShapelyCompiledGeoMask:
    """A spatial mask in WGS84 and Web Mercator coordinate systems."""

    def __init__(
        self,
        *,
        kept_wgs84: BaseGeometry,
        kept_merc: BaseGeometry,
        fill: tuple[int, int, int],
    ) -> None:
        self._kept_wgs84 = kept_wgs84
        self._kept_merc = kept_merc
        self._fill = fill

    @property
    def fill(self) -> tuple[int, int, int]:
        return self._fill

    def clip_bounds_wgs84(self, source_bounds: GeoBounds) -> GeoBounds | None:
        clipped = self._kept_wgs84.intersection(box(*source_bounds))
        if clipped.is_empty:
            return None
        min_x, min_y, max_x, max_y = clipped.bounds
        return float(min_x), float(min_y), float(max_x), float(max_y)

    def classify_xyz_tile(self, z: int, x: int, y: int) -> MaskRelation:
        if self._kept_merc.is_empty:
            return "disjoint"
        min_x, min_y, max_x, max_y = _xyz_tile_bounds(z, x, y)
        tile = box(min_x, min_y, max_x, max_y)
        if self._kept_merc.disjoint(tile):
            return "disjoint"
        if self._kept_merc.contains(tile):
            return "inside"
        return "intersects"

    def rasterize_xyz_tile_alpha(
        self,
        z: int,
        x: int,
        y: int,
        *,
        size: int = 256,
    ) -> Image.Image:
        output = Image.new("L", (size, size), 0)
        if self._kept_merc.is_empty:
            return output

        min_x, min_y, max_x, max_y = _xyz_tile_bounds(z, x, y)
        tile = box(min_x, min_y, max_x, max_y)
        clipped = _polygonal(self._kept_merc.intersection(tile))
        tile_span = max_x - min_x
        pixels_per_unit = size / tile_span

        def to_tile_pixel(mx: float, my: float) -> tuple[float, float]:
            return (
                (mx - min_x) * pixels_per_unit,
                (max_y - my) * pixels_per_unit,
            )

        return _rasterize_polygonal(clipped, output, to_tile_pixel)


def _xyz_tile_bounds(z: int, x: int, y: int) -> tuple[float, float, float, float]:
    tile_span = (2.0 * _HALF_WORLD) / (1 << z)
    min_x = -_HALF_WORLD + x * tile_span
    max_x = min_x + tile_span
    max_y = _HALF_WORLD - y * tile_span
    min_y = max_y - tile_span
    return min_x, min_y, max_x, max_y


class ShapelyRasterMaskCompiler:
    """Compile WGS84 feature collections into Shapely-backed masks."""

    implementation_revision: str = "1"

    def compile_pixel_mask(
        self,
        layers: Sequence[tuple[GeoFeatureCollection, RasterMask]],
        *,
        affine: PixelAffine,
        crs: str,
        page_width: int,
        page_height: int,
    ) -> CompiledPixelMask:
        if page_width < 1 or page_height < 1:
            raise UserFacingNodeError("Raster page dimensions must be positive")
        a, b, c, d, e, f = affine
        determinant = a * e - b * d
        if determinant == 0:
            raise UserFacingNodeError("The raster georeferencing is not invertible")

        kept: BaseGeometry = box(0.0, 0.0, float(page_width), float(page_height))
        transformer = Transformer.from_crs(
            CRS.from_epsg(4326), _parse_crs(crs), always_xy=True
        )

        for features, mask in layers:
            geometry = _extract_polygonal(features)
            projected = transform_geometry(transformer.transform, geometry)

            def to_pixel(
                x: float, y: float, z: float | None = None
            ) -> tuple[float, float]:
                del z
                return (
                    (e * (x - c) - b * (y - f)) / determinant,
                    (a * (y - f) - d * (x - c)) / determinant,
                )

            pixel_geometry = transform_geometry(to_pixel, projected)
            if not pixel_geometry.is_valid:
                pixel_geometry = _polygonal(make_valid(pixel_geometry))
            if mask.simplify_tolerance_px > 0:
                pixel_geometry = pixel_geometry.simplify(
                    mask.simplify_tolerance_px, preserve_topology=True
                )
            if mask.invert:
                kept = _polygonal(kept.difference(pixel_geometry))
            else:
                kept = _polygonal(kept.intersection(pixel_geometry))

        prepare(kept)
        fill = layers[-1][1].fill if layers else (255, 255, 255)
        return ShapelyCompiledPixelMask(kept=kept, fill=fill)

    def compile_geo_mask(
        self,
        layers: Sequence[tuple[GeoFeatureCollection, RasterMask]],
    ) -> CompiledGeoMask:
        kept_wgs84: BaseGeometry = box(-180.0, -_MAX_LAT, 180.0, _MAX_LAT)
        kept_merc: BaseGeometry = box(
            -_HALF_WORLD, -_HALF_WORLD, _HALF_WORLD, _HALF_WORLD
        )
        transformer = Transformer.from_crs(
            CRS.from_epsg(4326), CRS.from_epsg(3857), always_xy=True
        )

        for features, mask in layers:
            geometry = _extract_polygonal(features)
            layer_wgs84 = _polygonal(geometry.intersection(kept_wgs84))
            layer_merc = transform_geometry(transformer.transform, layer_wgs84)
            if not layer_merc.is_valid:
                layer_merc = _polygonal(make_valid(layer_merc))

            if mask.invert:
                kept_wgs84 = _polygonal(kept_wgs84.difference(layer_wgs84))
                kept_merc = _polygonal(kept_merc.difference(layer_merc))
            else:
                kept_wgs84 = _polygonal(kept_wgs84.intersection(layer_wgs84))
                kept_merc = _polygonal(kept_merc.intersection(layer_merc))

        prepare(kept_wgs84)
        prepare(kept_merc)
        fill = layers[-1][1].fill if layers else (255, 255, 255)
        return ShapelyCompiledGeoMask(
            kept_wgs84=kept_wgs84,
            kept_merc=kept_merc,
            fill=fill,
        )


SHAPELY_RASTER_MASK_COMPILER = ShapelyRasterMaskCompiler()
GIS.register_raster_mask_compiler(SHAPELY_RASTER_MASK_COMPILER)


def _parse_fill_color(value: str) -> tuple[int, int, int]:
    return (int(value[1:3], 16), int(value[3:5], 16), int(value[5:7], 16))


class MaskRasterConfig(NodeConfig):
    page: int = Field(default=0, ge=0, title="TIFF page (zero-based)")
    invert: bool = Field(
        default=False,
        title="Mask inside instead of outside",
        json_schema_extra=field_ui(widget="switch"),
    )
    fill_color: str = Field(
        default="#ffffff",
        title="Masked RGB color",
        description=(
            "Hex color stored behind transparent masked pixels for RGB-only consumers."
        ),
        json_schema_extra=field_ui(widget="color", advanced=True),
    )
    simplify_tolerance_px: float = Field(
        default=0.0,
        ge=0.0,
        le=1_000.0,
        title="Simplify tolerance (px)",
        description=(
            "Optional boundary simplification in source pixels; 0 keeps every vertex."
        ),
        json_schema_extra=field_ui(advanced=True),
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
            description="WGS84 feature collection whose polygons bound the kept area.",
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


type ArtifactValueResolver = Callable[[ArtifactRef, UUID], Awaitable[object]]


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
    """Append a reference-backed spatial mask to a virtual raster."""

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
            upstream_masks = list(resolved_raster.masks)
        else:
            root_source = Ref[TiffFile].model_validate(inputs.raster.model_dump())
            upstream_steps = []
            upstream_masks = []

        page = await self._open_page(
            context.workspace_id, inputs.raster.artifact_id, page=config.page
        )
        if page.affine is None or page.crs is None:
            raise UserFacingNodeError(
                "The raster is not georeferenced; connect a georeferenced TIFF"
            )
        affine = page.affine
        crs = page.crs

        new_mask = RasterMask(
            features=inputs.features.plain(),
            page=config.page,
            invert=config.invert,
            simplify_tolerance_px=config.simplify_tolerance_px,
            fill=_parse_fill_color(config.fill_color),
        )
        compiled = await asyncio.to_thread(
            SHAPELY_RASTER_MASK_COMPILER.compile_pixel_mask,
            [(resolved_features, new_mask)],
            affine=affine,
            crs=crs,
            page_width=page.width,
            page_height=page.height,
        )

        combined_masks = [*upstream_masks, new_mask]
        if len(combined_masks) > MAX_VIRTUAL_RASTER_MASKS:
            raise UserFacingNodeError(
                f"Virtual raster has {len(combined_masks)} spatial masks "
                f"(maximum is {MAX_VIRTUAL_RASTER_MASKS})."
            )

        context.output_metadata["step_count"] = len(upstream_steps)
        context.output_metadata["step_kinds"] = [
            step.transform_id for step in upstream_steps
        ]
        context.output_metadata["mask_count"] = len(combined_masks)
        if compiled.pixel_bounds is not None:
            context.output_metadata["mask_pixel_bounds"] = [
                round(value, 2) for value in compiled.pixel_bounds
            ]
        return MaskRasterOutput(
            raster=VirtualRaster(
                source=root_source,
                steps=upstream_steps,
                masks=combined_masks,
            )
        )


__all__ = [
    "MaskRasterConfig",
    "MaskRasterInput",
    "MaskRasterNode",
    "MaskRasterOutput",
    "SHAPELY_RASTER_MASK_COMPILER",
    "ShapelyCompiledGeoMask",
    "ShapelyCompiledPixelMask",
    "ShapelyRasterMaskCompiler",
]
