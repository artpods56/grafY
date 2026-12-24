"""Page images for vision requests: read, convert and encode them as data URLs.

Registers no operator, so the operators that send images share it without joining
each other's implementation identity.
"""

import base64
from io import BytesIO
from typing import Final

from grafy_core.artifacts.documents import RasterImage
from grafy_core.nodes import UserFacingNodeError
from PIL import Image

VISION_LLM_OCR_MAX_IMAGE_BYTES: Final = 20_000_000
_DIRECT_IMAGE_TYPES: Final = frozenset(
    {
        "image/gif",
        "image/jpeg",
        "image/jpg",
        "image/png",
        "image/webp",
    }
)
_PNG_CONVERSION_TYPES: Final = frozenset({"image/bmp", "image/tiff"})


class VisionLlmOcrProviderError(UserFacingNodeError):
    """A provider failure whose message is safe to show to graph users."""


def _png_bytes(image_bytes: bytes, label: str) -> bytes:
    try:
        with Image.open(BytesIO(image_bytes)) as image:
            bands = image.getbands()
            converted = image.convert("RGBA" if "A" in bands else "RGB")
            buffer = BytesIO()
            converted.save(buffer, format="PNG")
    except Exception as exc:
        raise VisionLlmOcrProviderError(
            f"Could not convert {label} to PNG for Vision LLM OCR."
        ) from exc
    return buffer.getvalue()


def data_url(mime: str, image_bytes: bytes) -> str:
    encoded = base64.b64encode(image_bytes).decode("ascii")
    return f"data:{mime};base64,{encoded}"


async def prepare_image(image: RasterImage) -> tuple[str, bytes]:
    label = image.filename or "this image"
    try:
        image_bytes = await image.read(max_bytes=VISION_LLM_OCR_MAX_IMAGE_BYTES)
    except ValueError as exc:
        if "over the limit" in str(exc):
            raise VisionLlmOcrProviderError(
                f"{label} exceeds the {VISION_LLM_OCR_MAX_IMAGE_BYTES}-byte limit"
            ) from exc
        raise VisionLlmOcrProviderError(f"Failed to read {label}") from exc
    except Exception as exc:
        raise VisionLlmOcrProviderError(f"Failed to read {label}") from exc

    content_type = image.content_type
    if content_type in _DIRECT_IMAGE_TYPES:
        # image/jpg is not an IANA type. Vision APIs expect image/jpeg.
        mime = "image/jpeg" if content_type == "image/jpg" else content_type
        return mime, image_bytes
    if content_type in _PNG_CONVERSION_TYPES:
        return "image/png", _png_bytes(image_bytes, label)
    raise VisionLlmOcrProviderError(
        f"{label} has unsupported content type {content_type!r}"
    )
