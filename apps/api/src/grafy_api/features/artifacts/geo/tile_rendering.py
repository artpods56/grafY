"""Render virtual rasters, TIFFs and mosaics as PNG tiles."""

from collections.abc import Mapping, Sequence
from hashlib import sha256
from io import BytesIO
from typing import Any, cast

from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.raster.masks import (
    CompiledGeoMask,
)
from grafy_core.raster.transforms import (
    RasterTransform,
    RasterTransformStep,
    apply_raster_steps,
)
from PIL import Image

from grafy_api.features.artifacts.geo.raster_masks import (
    apply_alpha_mask_to_image,
)
from grafy_api.ports.tiler import ImageProxyError, TiffSource, TilerPort
from grafy_api.ports.wms import GeoTileRead
from grafy_api.shared.failures import (
    WorkbenchOperationError,
)


def in_xyz_grid(z: int, x: int, y: int) -> bool:
    return 0 <= z <= 24 and 0 <= x < (1 << z) and 0 <= y < (1 << z)


def _alpha_channel(image: Image.Image) -> Image.Image | None:
    if "A" in image.getbands():
        return image.getchannel("A").copy()
    if "transparency" in image.info:
        return image.convert("RGBA").getchannel("A").copy()
    return None


def _rgb_over_white(image: Image.Image) -> Image.Image:
    if "A" in image.getbands() or "transparency" in image.info:
        rgba = image.convert("RGBA")
        white = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        return Image.alpha_composite(white, rgba).convert("RGB")
    if image.mode == "RGB":
        return image.copy()
    return image.convert("RGB")


def _is_fully_transparent(image: Image.Image) -> bool:
    alpha = _alpha_channel(image)
    if alpha is None:
        return False
    return cast(tuple[int, int], alpha.getextrema())[1] == 0


def render_virtual_tile_image(
    raw: bytes,
    *,
    steps: Sequence[RasterTransformStep],
    transforms: Mapping[tuple[str, int], RasterTransform[Any]],
    geo_mask: CompiledGeoMask | None,
    z: int,
    x: int,
    y: int,
    scale: float,
) -> bytes | None:
    try:
        with Image.open(BytesIO(raw)) as opened:
            alpha = _alpha_channel(opened)
            width, height = opened.size
            if steps:
                rgb = _rgb_over_white(opened)
                source = BytesIO()
                rgb.save(source, format="PNG")
                transformed = apply_raster_steps(
                    source.getvalue(),
                    steps,
                    transforms,
                    width=width,
                    height=height,
                    scale=scale,
                )
                with Image.open(BytesIO(transformed)) as transformed_image:
                    image = transformed_image.copy()
            else:
                image = opened.copy()
    except UserFacingNodeError:
        raise
    except (OSError, Image.DecompressionBombError) as exc:
        raise WorkbenchOperationError("Could not decode the raster tile") from exc

    if alpha is not None:
        image = image.convert("RGBA")
        image.putalpha(alpha)
    if geo_mask is not None:
        mask_alpha = geo_mask.rasterize_xyz_tile_alpha(z, x, y, size=width)
        if mask_alpha.size != (width, height):
            mask_alpha = mask_alpha.resize((width, height))
        image = apply_alpha_mask_to_image(image, mask_alpha, fill=geo_mask.fill)
    if _is_fully_transparent(image):
        return None
    output = BytesIO()
    try:
        image.save(output, format="PNG")
    except (OSError, ValueError) as exc:
        raise WorkbenchOperationError("Could not encode the raster tile") from exc
    return output.getvalue()


def composite_tiles(contents: Sequence[bytes]) -> bytes:
    """Alpha-composite equally sized tiles, bottom to top, into one PNG."""
    try:
        with Image.open(BytesIO(contents[0])) as bottom:
            canvas = bottom.convert("RGBA")
        for content in contents[1:]:
            with Image.open(BytesIO(content)) as upper:
                canvas = Image.alpha_composite(canvas, upper.convert("RGBA"))
        output = BytesIO()
        canvas.save(output, format="PNG")
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        raise WorkbenchOperationError("Could not composite the raster tiles") from exc
    return output.getvalue()


async def render_geo_tile(
    tiler: TilerPort, source: TiffSource, *, z: int, x: int, y: int
) -> GeoTileRead | None:
    if not in_xyz_grid(z, x, y):
        return None
    try:
        tile = await tiler.geo_tile(source, z=z, x=x, y=y, extension="png")
    except ImageProxyError as exc:
        if exc.status == 404:
            return None
        raise
    return GeoTileRead(
        content=tile.body,
        content_type=tile.content_type,
        etag=f'"{sha256(tile.body).hexdigest()}"',
    )


async def render_geo_mosaic_tile(
    tiler: TilerPort, sources: Sequence[TiffSource], *, z: int, x: int, y: int
) -> GeoTileRead | None:
    try:
        tile = await tiler.geo_mosaic_tile(sources, z=z, x=x, y=y, extension="png")
    except ImageProxyError as exc:
        if exc.status == 404:
            return None
        raise
    return GeoTileRead(
        content=tile.body,
        content_type=tile.content_type,
        etag=f'"{sha256(tile.body).hexdigest()}"',
    )
