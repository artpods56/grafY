"""Compatibility for polygon-mask steps stored by earlier GIS nodes.

New raster masks are reference-backed descriptors. This module keeps the old
pixel-space transform available so existing virtual raster payloads still
resolve and render.
"""

from typing import Annotated, final, override

from PIL import Image, ImageChops, ImageDraw
from pydantic import BaseModel, ConfigDict, Field

from grafy_core.node_context import UserFacingNodeError
from grafy_core.raster_codec import decode_transform_png, encode_transform_png
from grafy_core.raster_transforms import RasterTransform, RasterTransformContext

from grafy_plugin_gis.declaration import GIS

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


__all__ = ["PolygonMaskConfig", "PolygonMaskTransform"]
