"""Canonical PNG codec shared by plugin-owned raster transforms.

Transforms receive one PNG window and must return one PNG window of the exact
same geometry. These helpers decode any window the pipeline can produce
(16-bit gray, palette, alpha) into an RGB-over-white image and encode the
result back, so every plugin transform shares one interpretation of the
pixels instead of reimplementing it.
"""

import zlib
from io import BytesIO
from pathlib import Path
from typing import Any

from PIL import Image, ImageMath

from grafy_core.nodes.context import UserFacingNodeError


MAX_STAGED_PNG_PIXELS = 100_000_000


_PNG_BLOCK = 64 * 1024


def _verify_idat(path: Path, width: int, height: int, *, interlaced: bool) -> None:
    # At most 16 bits per RGBA channel, plus one filter byte per scanline.
    filters = height
    if interlaced:
        # Adam7 splits rows across passes at successive horizontal resolutions.
        for spacing in (2, 4, 8):
            if width > spacing // 2:
                filters += (height + spacing - 1) // spacing
    remaining = width * height * 8 + filters
    decoder = zlib.decompressobj()
    seen_idat = False
    finished_idat = False
    size = path.stat().st_size
    with path.open("rb") as stream:
        stream.seek(8)  # Pillow checked the signature and IHDR.
        while True:
            header = stream.read(8)
            if len(header) != 8:
                raise ValueError
            length = int.from_bytes(header[:4], "big")
            kind = header[4:]
            if length > 0x7FFFFFFF or stream.tell() + length + 4 > size:
                raise ValueError
            if kind == b"IEND":
                if (
                    length
                    or not decoder.eof
                    or stream.read(5) != zlib.crc32(kind).to_bytes(4, "big")
                ):
                    raise ValueError
                return
            if kind != b"IDAT":
                finished_idat = seen_idat
                stream.seek(length + 4, 1)
                continue
            if finished_idat:
                raise ValueError
            seen_idat = True
            while length:
                data = stream.read(min(_PNG_BLOCK, length))
                if not data:
                    raise ValueError
                length -= len(data)
                while data:
                    decoded = decoder.decompress(data, min(_PNG_BLOCK, remaining + 1))
                    remaining -= len(decoded)
                    if remaining < 0 or decoder.unused_data:
                        raise ValueError
                    data = decoder.unconsumed_tail
            stream.seek(4, 1)  # Pillow verifies the CRC.


def verify_staged_png(path: Path) -> None:
    """Check a single, bounded PNG before accepting it as a raster artifact."""
    try:
        with Image.open(path, formats=("PNG",)) as image:
            if getattr(image, "is_animated", False):
                raise UserFacingNodeError("Expected a single PNG image.")
            if image.width * image.height > MAX_STAGED_PNG_PIXELS:
                raise UserFacingNodeError("The PNG image is too large.")
            _verify_idat(
                path,
                image.width,
                image.height,
                interlaced=bool(image.info.get("interlace")),
            )
            image.verify()
        with Image.open(path, formats=("PNG",)) as image:
            image.load()  # pyright: ignore[reportUnknownMemberType]
    except (OSError, SyntaxError, ValueError, zlib.error, Image.DecompressionBombError):
        raise UserFacingNodeError("The PNG image is malformed or too large.") from None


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
    "verify_staged_png",
]
