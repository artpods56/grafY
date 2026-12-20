"""Canonical PNG codec shared by plugin-owned raster transforms.

Transforms receive one PNG window and must return one PNG window of the exact
same geometry. These helpers decode any window the pipeline can produce
(16-bit gray, palette, alpha) into an RGB-over-white image and encode the
result back, so every plugin transform shares one interpretation of the
pixels instead of reimplementing it.
"""

from io import BytesIO
from typing import Any

from PIL import Image, ImageMath

from grafy_core.nodes.context import UserFacingNodeError


def _scale_16bit_to_8bit(value: Any) -> Any:
    return value * (1.0 / 256.0)


def _decode_16bit_gray(opened: Image.Image) -> Image.Image:
    scaled = opened.point(_scale_16bit_to_8bit).convert("L")
    transparent_value = opened.info.get("transparency")
    if isinstance(transparent_value, int) and not isinstance(transparent_value, bool):
        mask = ImageMath.lambda_eval(
            lambda d: (d["a"] == transparent_value) * 255,
            a=opened.convert("I"),
        ).convert("L")
        white = Image.new("L", scaled.size, 255)
        scaled = Image.composite(white, scaled, mask)
    return scaled.convert("RGB")


def decode_transform_png(png: bytes, *, width: int, height: int) -> Image.Image:
    """Decode one PNG buffer for pixel transforms, validating exact geometry."""

    try:
        with Image.open(BytesIO(png)) as opened:
            if getattr(opened, "is_animated", False):
                raise UserFacingNodeError(
                    "Raster transform expects a single-frame image"
                )
            if opened.size != (width, height):
                raise UserFacingNodeError(
                    "Image dimensions do not match the requested window"
                )
            if opened.mode == "I;16":
                return _decode_16bit_gray(opened)
            if "A" in opened.getbands() or "transparency" in opened.info:
                rgba = opened.convert("RGBA")
                white = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
                return Image.alpha_composite(white, rgba).convert("RGB")
            if opened.mode in ("L", "RGB"):
                return opened.copy()
            return opened.convert("RGB")
    except UserFacingNodeError:
        raise
    except (OSError, Image.DecompressionBombError) as exc:
        raise UserFacingNodeError(
            "Raster transform received a malformed or oversized image"
        ) from exc


def encode_transform_png(image: Image.Image, *, width: int, height: int) -> bytes:
    """Encode a transformed PIL image as RGB PNG while enforcing exact geometry."""

    if image.size != (width, height):
        raise UserFacingNodeError("Raster transform changed the image dimensions")
    output = image.convert("RGB") if image.mode not in ("L", "RGB") else image
    buffer = BytesIO()
    output.save(buffer, format="PNG")
    return buffer.getvalue()


__all__ = [
    "decode_transform_png",
    "encode_transform_png",
]
