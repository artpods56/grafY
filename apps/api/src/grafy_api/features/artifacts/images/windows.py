"""Native TIFF window reads, including padding, transforms, and pixel masks."""

import asyncio
from collections.abc import Mapping
from typing import Any

from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.raster.transforms import RasterTransform, total_halo_px

from grafy_api.features.artifacts.geo.raster_masks import (
    CompiledPixelMaskEntry,
    empty_transparent_png,
    shifted_affine,
)
from grafy_api.features.artifacts.images.masking import mask_window_png
from grafy_api.features.artifacts.images.targeting import ResolvedTiffTarget
from grafy_api.features.artifacts.images.transforms import (
    shift_placement,
    stitch_window_strips,
    transform_native_window,
)
from grafy_api.ports.tiler import (
    ImageProxyError,
    TiffSource,
    TilerPort,
    TilerWindow,
    WindowPlacement,
)

_TILER_WINDOW_MAX_PIXELS = 1_000_000


class TiffWindowReader:
    """Read native windows and apply any deferred raster operations."""

    def __init__(
        self,
        tiler: TilerPort,
        raster_transforms: Mapping[tuple[str, int], RasterTransform[Any]],
    ) -> None:
        self._tiler = tiler
        self._raster_transforms = raster_transforms

    def halo(self, target: ResolvedTiffTarget, *, scale: float = 1.0) -> int:
        return (
            total_halo_px(target.steps, self._raster_transforms, scale=scale)
            if target.steps
            else 0
        )

    async def read(
        self,
        target: ResolvedTiffTarget,
        *,
        col: int,
        row: int,
        width: int,
        height: int,
        mask_entry: CompiledPixelMaskEntry | None = None,
    ) -> TilerWindow:
        if not target.steps and mask_entry is None:
            return await self._tiler.read_window(
                target.source, col=col, row=row, width=width, height=height
            )

        if mask_entry is not None:
            page_width = mask_entry.page_width
            page_height = mask_entry.page_height
        else:
            info = await self._tiler.info(target.source)
            page_width = info.width
            page_height = info.height
        return await self.read_transformed_window(
            target,
            page_width=page_width,
            page_height=page_height,
            halo=self.halo(target),
            col=col,
            row=row,
            width=width,
            height=height,
            mask_entry=mask_entry,
        )

    async def read_padded_source_window(
        self,
        source: TiffSource,
        *,
        col: int,
        row: int,
        width: int,
        height: int,
    ) -> TilerWindow:
        """Read ``(width, height)`` from ``source``, splitting into strips if padded past 1M px."""
        if width * height <= _TILER_WINDOW_MAX_PIXELS:
            return await self._tiler.read_window(
                source, col=col, row=row, width=width, height=height
            )

        # Split into abutting strips/chunks that each stay within the tiler's
        # 1,000,000-pixel read limit so padded 1000x1000 detection windows keep
        # their full spatial halo instead of silently falling back to unclamped edges.
        if height <= _TILER_WINDOW_MAX_PIXELS:
            strip_h = height
            strip_w = max(1, _TILER_WINDOW_MAX_PIXELS // strip_h)
        else:
            strip_h = 1000
            strip_w = max(1, _TILER_WINDOW_MAX_PIXELS // strip_h)

        rects: list[tuple[int, int, int, int]] = []
        y = 0
        while y < height:
            chunk_h = min(strip_h, height - y)
            x = 0
            while x < width:
                chunk_w = min(strip_w, width - x)
                rects.append((x, y, chunk_w, chunk_h))
                x += chunk_w
            y += chunk_h

        sub_windows = await asyncio.gather(
            *(
                self._tiler.read_window(
                    source,
                    col=col + rx,
                    row=row + ry,
                    width=rw,
                    height=rh,
                )
                for rx, ry, rw, rh in rects
            )
        )
        strips = [
            (rx, ry, sub.body)
            for (rx, ry, _, _), sub in zip(rects, sub_windows, strict=True)
        ]
        try:
            body = await asyncio.to_thread(
                stitch_window_strips, strips, width=width, height=height
            )
        except UserFacingNodeError as exc:
            raise ImageProxyError(422, str(exc)) from exc
        origin = sub_windows[0].placement
        return TilerWindow(
            body=body,
            placement=WindowPlacement(
                col=col,
                row=row,
                width=width,
                height=height,
                affine=origin.affine,
                crs=origin.crs,
            ),
        )

    async def read_transformed_window(
        self,
        target: ResolvedTiffTarget,
        *,
        page_width: int,
        page_height: int,
        halo: int,
        col: int,
        row: int,
        width: int,
        height: int,
        mask_entry: CompiledPixelMaskEntry | None = None,
    ) -> TilerWindow:
        relation = None
        if mask_entry is not None:
            relation = mask_entry.mask.classify_rect(
                float(col), float(row), float(col + width), float(row + height)
            )
            if relation == "disjoint":
                return TilerWindow(
                    body=empty_transparent_png(
                        width, height, fill=mask_entry.mask.fill
                    ),
                    placement=WindowPlacement(
                        col=col,
                        row=row,
                        width=width,
                        height=height,
                        affine=shifted_affine(mask_entry.affine, col=col, row=row),
                        crs=mask_entry.crs,
                    ),
                )
            if relation == "inside" and not target.steps:
                return await self._tiler.read_window(
                    target.source, col=col, row=row, width=width, height=height
                )
        elif not target.steps:
            return await self._tiler.read_window(
                target.source, col=col, row=row, width=width, height=height
            )

        pad_left = min(halo, col) if halo > 0 else 0
        pad_top = min(halo, row) if halo > 0 else 0
        pad_right = min(halo, max(0, page_width - (col + width))) if halo > 0 else 0
        pad_bottom = min(halo, max(0, page_height - (row + height))) if halo > 0 else 0
        read_w = width + pad_left + pad_right
        read_h = height + pad_top + pad_bottom

        window = await self.read_padded_source_window(
            target.source,
            col=col - pad_left,
            row=row - pad_top,
            width=read_w,
            height=read_h,
        )
        try:
            if target.steps:
                body = await asyncio.to_thread(
                    transform_native_window,
                    window.body,
                    read_width=read_w,
                    read_height=read_h,
                    crop_left=pad_left,
                    crop_top=pad_top,
                    crop_width=width,
                    crop_height=height,
                    steps=target.steps,
                    transforms=self._raster_transforms,
                )
            else:
                body = window.body
            if relation == "intersects":
                if mask_entry is None:
                    raise AssertionError("intersecting mask requires an entry")
                body = await asyncio.to_thread(
                    mask_window_png,
                    body,
                    mask_entry,
                    col=col,
                    row=row,
                    width=width,
                    height=height,
                )
        except UserFacingNodeError as exc:
            raise ImageProxyError(422, str(exc)) from exc
        placement = shift_placement(
            window.placement,
            col=col,
            row=row,
            width=width,
            height=height,
            pad_left=pad_left,
            pad_top=pad_top,
        )
        return TilerWindow(body=body, placement=placement)
