"""Fetch tiles and thumbnails and apply display transforms and masks."""

import asyncio
import math
from collections.abc import Mapping
from io import BytesIO
from typing import Any

from PIL import Image

from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.raster.transforms import (
    RasterTransform,
    total_halo_px,
)

from grafy_api.features.artifacts.geo.raster_masks import (
    CompiledPixelMaskEntry,
    empty_transparent_png,
    solid_fill_jpeg,
)
from grafy_api.features.artifacts.images.contracts import ImageRead
from grafy_api.features.artifacts.images.masking import (
    mask_rendered_image,
    mask_thumbnail_png,
)
from grafy_api.features.artifacts.images.targeting import ResolvedTiffTarget
from grafy_api.ports.tiler import (
    ImageFrame,
    ImageInfoResponse,
    ImageProxyError,
    TileExtension,
    TilerPort,
)

from grafy_api.features.artifacts.images.transforms import (
    is_png_fully_transparent,
    render_display_image,
)


class DisplayRenderer:
    """Read tiler images and apply virtual-raster and pixel-mask rendering."""

    def __init__(
        self,
        tiler: TilerPort,
        raster_transforms: Mapping[tuple[str, int], RasterTransform[Any]],
    ) -> None:
        self._tiler = tiler
        self._raster_transforms = raster_transforms

    async def tile(
        self,
        target: ResolvedTiffTarget,
        *,
        z: int,
        x: int,
        y: int,
        extension: TileExtension,
        mask_entry: CompiledPixelMaskEntry | None,
        etag: str,
        info: ImageInfoResponse | None = None,
    ) -> ImageRead:
        source_extension = extension
        relation = None
        mask_geometry: tuple[float, float, float, float, int, int] | None = None
        if mask_entry is not None:
            if info is None:
                info = await self._tiler.info(target.source)
            source_extension = info.tile_format
            downsample = 1 << max(0, info.max_level - z)
            level_w = max(1, math.ceil(info.width / downsample))
            level_h = max(1, math.ceil(info.height / downsample))
            out_x = x * info.tile_size
            out_y = y * info.tile_size
            if (
                z < 0
                or z > info.max_level
                or x < 0
                or y < 0
                or out_x >= level_w
                or out_y >= level_h
            ):
                raise ImageProxyError(404, "Tile not found")
            out_w = min(info.tile_size, level_w - out_x)
            out_h = min(info.tile_size, level_h - out_y)
            src_x0 = float(out_x * downsample)
            src_y0 = float(out_y * downsample)
            src_x1 = float(min(info.width, (out_x + out_w) * downsample))
            src_y1 = float(min(info.height, (out_y + out_h) * downsample))
            relation = mask_entry.mask.classify_rect(src_x0, src_y0, src_x1, src_y1)
            mask_geometry = (src_x0, src_y0, src_x1, src_y1, out_w, out_h)
            if relation == "disjoint":
                if extension == "jpg":
                    return ImageRead(
                        solid_fill_jpeg(out_w, out_h, fill=mask_entry.mask.fill),
                        "image/jpeg",
                        etag,
                    )
                return ImageRead(
                    empty_transparent_png(out_w, out_h, fill=mask_entry.mask.fill),
                    "image/png",
                    etag,
                )

        center = await self._tiler.tile(
            target.source, z=z, x=x, y=y, extension=source_extension
        )
        if mask_entry is None and not target.steps:
            return ImageRead(center.body, center.content_type, etag)
        if relation == "inside" and not target.steps:
            return ImageRead(center.body, center.content_type, etag)

        if mask_entry is None and source_extension == "png":
            try:
                center_empty = await asyncio.to_thread(
                    is_png_fully_transparent, center.body
                )
            except UserFacingNodeError as exc:
                raise ImageProxyError(422, str(exc)) from exc
            if center_empty:
                return ImageRead(center.body, center.content_type, etag)

        if info is None:
            info = await self._tiler.info(target.source)
        downsample = 1 << max(0, info.max_level - z)
        scale = 1.0 / downsample
        halo = min(
            info.tile_size,
            total_halo_px(target.steps, self._raster_transforms, scale=scale)
            if target.steps
            else 0,
        )

        neighbors: dict[tuple[int, int], bytes] = {}
        if halo > 0:
            level_w = max(1, math.ceil(info.width / downsample))
            level_h = max(1, math.ceil(info.height / downsample))
            max_x = max(0, math.ceil(level_w / info.tile_size) - 1)
            max_y = max(0, math.ceil(level_h / info.tile_size) - 1)
            coords = [
                (dx, dy)
                for dy in (-1, 0, 1)
                for dx in (-1, 0, 1)
                if (dx != 0 or dy != 0)
                and 0 <= x + dx <= max_x
                and 0 <= y + dy <= max_y
            ]

            async def _fetch_neighbor(
                dx: int, dy: int
            ) -> tuple[tuple[int, int], bytes | None]:
                try:
                    fetched = await self._tiler.tile(
                        target.source,
                        z=z,
                        x=x + dx,
                        y=y + dy,
                        extension=source_extension,
                    )
                except ImageProxyError as exc:
                    if exc.status == 404:
                        return (dx, dy), None
                    raise
                return (dx, dy), fetched.body

            if coords:
                fetched_neighbors = await asyncio.gather(
                    *(_fetch_neighbor(dx, dy) for dx, dy in coords)
                )
                for offset, raw in fetched_neighbors:
                    if raw is not None:
                        neighbors[offset] = raw

        if target.steps:
            try:
                rendered = await asyncio.to_thread(
                    render_display_image,
                    center.body,
                    neighbors,
                    halo=halo,
                    steps=target.steps,
                    transforms=self._raster_transforms,
                    scale=scale,
                    extension=extension,
                )
            except UserFacingNodeError as exc:
                raise ImageProxyError(422, str(exc)) from exc
        else:
            rendered = center.body

        if relation == "intersects":
            if mask_entry is None or mask_geometry is None:
                raise AssertionError("intersecting mask requires an entry")
            src_x0, src_y0, src_x1, src_y1, out_w, out_h = mask_geometry
            try:
                mask_alpha = await asyncio.to_thread(
                    mask_entry.mask.rasterize_alpha,
                    origin_x=src_x0,
                    origin_y=src_y0,
                    width=out_w,
                    height=out_h,
                    scale_x=out_w / max(1e-9, src_x1 - src_x0),
                    scale_y=out_h / max(1e-9, src_y1 - src_y0),
                )
                rendered = await asyncio.to_thread(
                    mask_rendered_image,
                    rendered,
                    mask_alpha,
                    fill=mask_entry.mask.fill,
                    extension=extension,
                )
            except UserFacingNodeError as exc:
                raise ImageProxyError(422, str(exc)) from exc

        content_type = "image/jpeg" if extension == "jpg" else "image/png"
        return ImageRead(rendered, content_type, etag)

    async def framed_card(
        self,
        target: ResolvedTiffTarget,
        *,
        edge: int,
        info: ImageInfoResponse,
        frame: ImageFrame | None,
        mask_entry: CompiledPixelMaskEntry | None,
        etag: str,
    ) -> bytes:
        """Render exactly ``frame`` at card resolution without decoding the page."""
        if frame is None:
            return await asyncio.to_thread(
                _card_webp, 1, 1, [], box=(0, 0, 1, 1), size=(1, 1)
            )
        left, top = frame.col, frame.row
        right, bottom = left + frame.width, top + frame.height
        longest = max(frame.width, frame.height)
        factor = min(1.0, edge / longest)
        size = (
            max(1, round(frame.width * factor)),
            max(1, round(frame.height * factor)),
        )
        if mask_entry is None and (frame.width, frame.height) == (
            info.width,
            info.height,
        ):
            page = await self.thumbnail(target, edge=edge, mask_entry=None, etag=etag)
            return await asyncio.to_thread(_page_webp, page.body, edge)
        down = max(0, math.floor(math.log2(longest / edge)))
        z = max(info.min_level, info.max_level - down)
        if z > info.max_level:
            raise ImageProxyError(502, "Invalid thumbnail pyramid levels")
        scale = 1 << (info.max_level - z)
        x0, y0 = left // scale, top // scale
        x1, y1 = math.ceil(right / scale), math.ceil(bottom / scale)
        if max(x1 - x0, y1 - y0) > 2050:
            raise ImageProxyError(502, "Thumbnail pyramid has no suitable overview")
        tile_size = info.tile_size
        tiles: list[tuple[int, int, bytes]] = []
        for y in range(y0 // tile_size, (y1 - 1) // tile_size + 1):
            for x in range(x0 // tile_size, (x1 - 1) // tile_size + 1):
                tile = await self.tile(
                    target,
                    z=z,
                    x=x,
                    y=y,
                    extension="png" if mask_entry is not None else info.tile_format,
                    mask_entry=mask_entry,
                    etag=etag,
                    info=info,
                )
                tiles.append((x * tile_size - x0, y * tile_size - y0, tile.body))
        box = (
            left / scale - x0,
            top / scale - y0,
            right / scale - x0,
            bottom / scale - y0,
        )
        return await asyncio.to_thread(
            _card_webp, x1 - x0, y1 - y0, tiles, box=box, size=size
        )

    async def thumbnail(
        self,
        target: ResolvedTiffTarget,
        *,
        edge: int,
        mask_entry: CompiledPixelMaskEntry | None,
        etag: str,
    ) -> ImageRead:
        image = await self._tiler.thumbnail(target.source, edge=edge)
        if mask_entry is None and not target.steps:
            return ImageRead(image.body, image.content_type, etag)

        extension: TileExtension = "png"
        if target.steps:
            info = await self._tiler.info(target.source)
            scale = min(1.0, edge / max(1, info.width, info.height))
            extension = (
                "png"
                if mask_entry is not None
                else "jpg"
                if "jpeg" in image.content_type.lower()
                else "png"
            )
            try:
                rendered = await asyncio.to_thread(
                    render_display_image,
                    image.body,
                    {},
                    halo=0,
                    steps=target.steps,
                    transforms=self._raster_transforms,
                    scale=scale,
                    extension=extension,
                )
            except UserFacingNodeError as exc:
                raise ImageProxyError(422, str(exc)) from exc
        else:
            rendered = image.body

        if mask_entry is not None:
            try:
                masked = await asyncio.to_thread(
                    mask_thumbnail_png, rendered, mask_entry
                )
            except UserFacingNodeError as exc:
                raise ImageProxyError(422, str(exc)) from exc
            return ImageRead(masked, "image/png", etag)

        content_type = "image/jpeg" if extension == "jpg" else "image/png"
        return ImageRead(rendered, content_type, etag)


def _page_webp(body: bytes, edge: int) -> bytes:
    buffer = BytesIO()
    try:
        with Image.open(BytesIO(body)) as page:
            if max(page.size) > edge:
                raise ImageProxyError(502, "Oversized TIFF overview")
            page.save(buffer, format="WEBP", quality=90)
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        raise ImageProxyError(502, "Unreadable TIFF overview") from exc
    return buffer.getvalue()


def _card_webp(
    width: int,
    height: int,
    tiles: list[tuple[int, int, bytes]],
    *,
    box: tuple[float, float, float, float],
    size: tuple[int, int],
) -> bytes:
    canvas = Image.new("RGBA", (width, height))
    try:
        for x, y, body in tiles:
            with Image.open(BytesIO(body)) as tile:
                canvas.paste(tile, (x, y))
    except (OSError, Image.DecompressionBombError) as exc:
        raise ImageProxyError(502, "Unreadable thumbnail tile") from exc
    canvas = canvas.resize(size, Image.Resampling.LANCZOS, box=box)
    buffer = BytesIO()
    canvas.save(buffer, format="WEBP", quality=90)
    return buffer.getvalue()
