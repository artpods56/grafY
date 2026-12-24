from io import BytesIO

from PIL import Image

from grafy_core.artifacts.documents import RasterImage
from grafy_core.nodes import UserFacingNodeError


_HANDLE_READ_LIMIT = 256 * 1024 * 1024


class DrawRegionsError(UserFacingNodeError):
    pass


def _normalize_kinds(value: str | None) -> str | None:
    if value is None:
        return None
    parts: list[str] = []
    for part in value.split(","):
        part = part.strip()
        if not part:
            raise ValueError(
                "kinds must be comma-separated region kinds, such as table,title"
            )
        if part not in parts:
            parts.append(part)
    return ",".join(parts)


normalize_kinds = _normalize_kinds


async def open_image(image: RasterImage) -> Image.Image:
    label = image.filename or "this image"
    try:
        data = await image.read(max_bytes=_HANDLE_READ_LIMIT)
        with Image.open(BytesIO(data)) as opened:
            return opened.copy()
    except Exception as exc:
        raise DrawRegionsError(f"Failed to read {label} as a raster image") from exc
