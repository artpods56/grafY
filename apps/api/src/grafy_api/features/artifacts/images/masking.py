"""Apply compiled spatial raster masks to rendered images and TIFF windows."""

from io import BytesIO

from grafy_core.contracts.ocr import TiffWindowEmptyChecker
from grafy_core.nodes.context import UserFacingNodeError
from PIL import Image

from grafy_api.features.artifacts.geo.raster_masks import (
    CompiledPixelMaskEntry,
    apply_alpha_mask_to_image,
    apply_alpha_mask_to_png,
)
from grafy_api.ports.tiler import TileExtension


def mask_rendered_image(
    raw: bytes,
    mask_alpha: Image.Image,
    *,
    fill: tuple[int, int, int],
    extension: TileExtension,
) -> bytes:
    try:
        with Image.open(BytesIO(raw)) as opened:
            masked = apply_alpha_mask_to_image(opened, mask_alpha, fill=fill)
            buffer = BytesIO()
            if extension == "jpg":
                background = Image.new("RGBA", masked.size, (*fill, 255))
                output = Image.alpha_composite(background, masked).convert("RGB")
                output.save(buffer, format="JPEG", quality=90)
            else:
                masked.save(buffer, format="PNG")
            return buffer.getvalue()
    except (OSError, Image.DecompressionBombError):
        raise UserFacingNodeError(
            "Could not apply the spatial raster mask to the image"
        ) from None


def mask_thumbnail_png(raw: bytes, entry: CompiledPixelMaskEntry) -> bytes:
    try:
        with Image.open(BytesIO(raw)) as opened:
            width, height = opened.size
            mask_alpha = entry.mask.rasterize_alpha(
                origin_x=0.0,
                origin_y=0.0,
                width=width,
                height=height,
                scale_x=width / entry.page_width,
                scale_y=height / entry.page_height,
            )
            masked = apply_alpha_mask_to_image(opened, mask_alpha, fill=entry.mask.fill)
            buffer = BytesIO()
            masked.save(buffer, format="PNG")
            return buffer.getvalue()
    except (OSError, Image.DecompressionBombError):
        raise UserFacingNodeError(
            "Could not apply the spatial raster mask to the thumbnail"
        ) from None


def masked_window_is_empty(
    entry: CompiledPixelMaskEntry,
) -> TiffWindowEmptyChecker:
    def check(*, col: int, row: int, width: int, height: int) -> bool:
        return (
            entry.mask.classify_rect(
                float(col), float(row), float(col + width), float(row + height)
            )
            == "disjoint"
        )

    return check


def mask_window_png(
    raw: bytes,
    entry: CompiledPixelMaskEntry,
    *,
    col: int,
    row: int,
    width: int,
    height: int,
) -> bytes:
    mask_alpha = entry.mask.rasterize_alpha(
        origin_x=float(col),
        origin_y=float(row),
        width=width,
        height=height,
        scale_x=1.0,
        scale_y=1.0,
    )
    return apply_alpha_mask_to_png(raw, mask_alpha, fill=entry.mask.fill)
