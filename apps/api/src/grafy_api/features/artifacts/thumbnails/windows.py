"""Draw the selected native pixels on a bounded whole-page overview."""

import asyncio
from collections.abc import Awaitable, Callable
from hashlib import sha256
from io import BytesIO
from math import ceil

from grafy_core.artifacts import ArtifactObject
from grafy_core.raster.windows import TiffPixelWindow
from grafy_core.raster.transforms import VirtualRaster
from PIL import Image, ImageDraw
from pydantic import ValidationError

from grafy_api.features.artifacts.images.contracts import ImageRead
from grafy_api.features.artifacts.images.service import (
    ArtifactImageService,
    matches_current_etag,
)
from grafy_api.ports.tiler import ImageInfoResponse, ImageProxyError

WINDOW_RENDERER_VERSION = "2"


def window_value(artifact: ArtifactObject) -> VirtualRaster:
    try:
        return VirtualRaster.model_validate(artifact.inline_payload)
    except ValidationError as exc:
        raise ImageProxyError(422, "Invalid TIFF window descriptor") from exc


def _highlight(
    body: bytes, info: ImageInfoResponse, area: TiffPixelWindow, edge: int
) -> bytes:
    try:
        with Image.open(BytesIO(body)) as overview:
            if max(overview.size) > edge:
                raise ImageProxyError(502, "Oversized TIFF overview")
            image = overview.convert("RGBA")
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        raise ImageProxyError(502, "Unreadable TIFF overview") from exc
    box = (
        area.col * image.width // info.width,
        area.row * image.height // info.height,
        ceil((area.col + area.width) * image.width / info.width) - 1,
        ceil((area.row + area.height) * image.height / info.height) - 1,
    )
    overlay = Image.new("RGBA", image.size)
    ImageDraw.Draw(overlay).rectangle(
        box,
        fill=(255, 180, 0, 48),
        outline=(255, 128, 0, 255),
        width=max(1, edge // 128),
    )
    image.alpha_composite(overlay)
    buffer = BytesIO()
    image.save(buffer, format="WEBP", quality=85)
    return buffer.getvalue()


async def window_thumbnail(
    images: ArtifactImageService,
    artifact: ArtifactObject,
    *,
    edge: int,
    page: int,
    if_none_match: str | None,
    cached: Callable[[str, Callable[[], Awaitable[bytes]]], Awaitable[bytes]],
) -> ImageRead:
    if page != 0:
        raise ImageProxyError(404, "TIFF window has no such page")
    value = window_value(artifact)
    area = value.window
    if area is None:
        raise ImageProxyError(422, "Missing TIFF window")
    digest = sha256(value.model_dump_json().encode()).hexdigest()
    etag, read = await images.window_overview(
        artifact.workspace_id,
        artifact,
        value,
        edge=edge,
        operation=f"tiff-window:{WINDOW_RENDERER_VERSION}:{artifact.workspace_id}:{digest}",
    )
    if matches_current_etag(if_none_match, etag):
        return ImageRead(b"", "", etag, not_modified=True)

    async def render() -> bytes:
        info, body = await read()
        return await asyncio.to_thread(_highlight, body, info, area, edge)

    return ImageRead(await cached(etag, render), "image/webp", etag)
