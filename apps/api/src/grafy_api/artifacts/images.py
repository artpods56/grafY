import asyncio
import hashlib
from io import BytesIO
import json
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal, Protocol, Self, cast
from uuid import UUID

from PIL import Image
from grafy_core.artifacts import ArtifactObject, ArtifactRef
from grafy_core.contracts.ocr import TiffPage, TiffWindowEmptyChecker
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability
from grafy_core.node_context import UserFacingNodeError
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort
from grafy_core.raster_transforms import (
    RasterMask,
    RasterTransform,
    RasterTransformContext,
    RasterTransformStep,
    VirtualRaster,
    apply_raster_steps,
    derived_raster_digest,
    is_virtual_raster_artifact,
    resolve_raster_steps,
    total_halo_px,
)
from grafy_core.raster_masks import RasterMaskCompiler
from grafy_shared.config.tiler import TilerConfig
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from grafy_api.artifacts.models import ImageInfoResponse
from grafy_api.artifacts.raster_masks import (
    CompiledPixelMaskEntry,
    RasterMaskCache,
    apply_alpha_mask_to_image,
    apply_alpha_mask_to_png,
    empty_transparent_png,
    shifted_affine,
    solid_fill_jpeg,
)

IMAGE_CACHE_CONTROL = "private, max-age=300"
_TILER_WINDOW_MAX_PIXELS = 1_000_000
_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"

TileExtension = Literal["png", "jpg"]


class ImageProxyError(Exception):
    def __init__(
        self, status: int, detail: str, retry_after: str | None = None
    ) -> None:
        super().__init__(detail)
        self.status = status
        self.retry_after = retry_after


@dataclass(frozen=True, slots=True)
class ImageRead:
    body: bytes
    content_type: str
    etag: str
    not_modified: bool = False


@dataclass(frozen=True, slots=True)
class TiffSource:
    """One page of one stored TIFF the caller is already allowed to read."""

    bucket: str
    key: str
    sha256: str
    byte_size: int
    page: int

    def get_etag(
        self,
        *,
        operation: str,
        edge: int | None,
        tiler_renderer_version: str,
        digest_override: str | None = None,
    ) -> str:
        fingerprint = json.dumps(
            [
                digest_override if digest_override is not None else self.sha256,
                self.byte_size,
                self.page,
                operation,
                edge,
                tiler_renderer_version,
            ],
            separators=(",", ":"),
        )
        return '"' + hashlib.sha256(fingerprint.encode()).hexdigest() + '"'


@dataclass(frozen=True, slots=True)
class _ResolvedTiffTarget:
    """Resolved physical TIFF source plus any deferred virtual-raster steps."""

    source: TiffSource
    source_ref: ArtifactRef
    steps: tuple[RasterTransformStep, ...] = ()
    masks: tuple[RasterMask, ...] = ()
    page_masks: tuple[RasterMask, ...] = ()


@dataclass(frozen=True, slots=True)
class TilerImage:
    body: bytes
    content_type: str


class WindowCoordinates(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid", frozen=True)

    col: int = Field(ge=0)
    row: int = Field(ge=0)
    width: int = Field(gt=0)
    height: int = Field(gt=0)


class WindowPlacement(WindowCoordinates):
    """Source window and optional crop-local pixel-corner to CRS affine."""

    model_config = ConfigDict(allow_inf_nan=False)

    affine: tuple[float, float, float, float, float, float] | None
    crs: str | None = Field(min_length=1)

    @model_validator(mode="after")
    def _check_georeference(self) -> Self:
        if (self.affine is None) != (self.crs is None):
            raise ValueError("affine and CRS must be present together")
        return self


@dataclass(frozen=True, slots=True)
class TilerWindow:
    body: bytes  # image/png
    placement: WindowPlacement


class TilerPort(Protocol):
    """Renders stored TIFFs. Failures are raised as ImageProxyError."""

    async def info(self, source: TiffSource) -> ImageInfoResponse: ...

    async def tile(
        self, source: TiffSource, *, z: int, x: int, y: int, extension: TileExtension
    ) -> TilerImage: ...

    async def geo_tile(
        self, source: TiffSource, *, z: int, x: int, y: int, extension: TileExtension
    ) -> TilerImage: ...

    async def geo_mosaic_tile(
        self,
        sources: Sequence[TiffSource],
        *,
        z: int,
        x: int,
        y: int,
        extension: TileExtension,
    ) -> TilerImage:
        """Composite overlapping sources, given bottom to top, into one tile."""
        ...

    async def thumbnail(self, source: TiffSource, *, edge: int) -> TilerImage: ...

    async def read_window(
        self, source: TiffSource, *, col: int, row: int, width: int, height: int
    ) -> TilerWindow: ...

    async def close(self) -> None: ...


def _media_type(artifact: ArtifactObject) -> str:
    return artifact.content_type.partition(";")[0].strip().lower()


def _to_rgb_over_white(image: Image.Image) -> Image.Image:
    if "A" in image.getbands() or "transparency" in image.info:
        rgba = image.convert("RGBA")
        white = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        return Image.alpha_composite(white, rgba).convert("RGB")
    if image.mode == "RGB":
        return image.copy()
    return image.convert("RGB")


def _extract_alpha(image: Image.Image) -> Image.Image | None:
    if "A" in image.getbands():
        return image.getchannel("A").copy()
    if "transparency" in image.info:
        return image.convert("RGBA").getchannel("A").copy()
    return None


def _is_alpha_empty(alpha: Image.Image | None) -> bool:
    if alpha is None:
        return False
    extrema = alpha.getextrema()
    _, maximum = cast(tuple[int, int], extrema)
    return maximum == 0


def _clamp_horizontal_fill(
    canvas: Image.Image,
    *,
    src_x: int,
    dst_x0: int,
    dst_x1: int,
    y0: int,
    y1: int,
) -> None:
    if dst_x1 <= dst_x0 or y1 <= y0:
        return
    col = canvas.crop((src_x, y0, src_x + 1, y1)).resize((dst_x1 - dst_x0, y1 - y0))
    canvas.paste(col, (dst_x0, y0))


def _clamp_vertical_fill(
    canvas: Image.Image,
    *,
    src_y: int,
    dst_y0: int,
    dst_y1: int,
    x0: int,
    x1: int,
) -> None:
    if dst_y1 <= dst_y0 or x1 <= x0:
        return
    row = canvas.crop((x0, src_y, x1, src_y + 1)).resize((x1 - x0, dst_y1 - dst_y0))
    canvas.paste(row, (x0, dst_y0))


def _fill_horizontal_band(
    canvas: Image.Image,
    *,
    left: Image.Image | None,
    right: Image.Image | None,
    y0: int,
    y1: int,
    cw: int,
    halo: int,
    from_bottom: bool,
) -> None:
    band_h = y1 - y0
    full_w = cw + 2 * halo
    if left is not None:
        take_w = min(halo, left.width)
        take_h = min(band_h, left.height)
        src_y0 = left.height - take_h if from_bottom else 0
        dst_y = y1 - take_h if from_bottom else y0
        strip = left.crop((left.width - take_w, src_y0, left.width, src_y0 + take_h))
        canvas.paste(strip, (halo - take_w, dst_y))
        _clamp_horizontal_fill(
            canvas,
            src_x=halo - take_w,
            dst_x0=0,
            dst_x1=halo - take_w,
            y0=dst_y,
            y1=dst_y + take_h,
        )
    else:
        _clamp_horizontal_fill(canvas, src_x=halo, dst_x0=0, dst_x1=halo, y0=y0, y1=y1)

    if right is not None:
        take_w = min(halo, right.width)
        take_h = min(band_h, right.height)
        src_y0 = right.height - take_h if from_bottom else 0
        dst_y = y1 - take_h if from_bottom else y0
        strip = right.crop((0, src_y0, take_w, src_y0 + take_h))
        canvas.paste(strip, (halo + cw, dst_y))
        _clamp_horizontal_fill(
            canvas,
            src_x=halo + cw + take_w - 1,
            dst_x0=halo + cw + take_w,
            dst_x1=full_w,
            y0=dst_y,
            y1=dst_y + take_h,
        )
    else:
        _clamp_horizontal_fill(
            canvas,
            src_x=halo + cw - 1,
            dst_x0=halo + cw,
            dst_x1=full_w,
            y0=y0,
            y1=y1,
        )


def _assemble_padded_canvas(
    center: Image.Image,
    neighbors: Mapping[tuple[int, int], Image.Image],
    *,
    halo: int,
) -> Image.Image:
    """Build a ``(cw + 2*halo, ch + 2*halo)`` canvas matching full-frame edge clamping."""
    cw, ch = center.size
    full_w = cw + 2 * halo
    full_h = ch + 2 * halo
    canvas = Image.new("RGB", (full_w, full_h))
    canvas.paste(center, (halo, halo))

    # Middle band: center plus left/right neighbors (or edge clamping when absent).
    _fill_horizontal_band(
        canvas,
        left=neighbors.get((-1, 0)),
        right=neighbors.get((1, 0)),
        y0=halo,
        y1=halo + ch,
        cw=cw,
        halo=halo,
        from_bottom=False,
    )

    # Top band: either stitch the top row of neighbors or clamp the full middle top row.
    top = neighbors.get((0, -1))
    if top is None:
        _clamp_vertical_fill(canvas, src_y=halo, dst_y0=0, dst_y1=halo, x0=0, x1=full_w)
    else:
        take_h = min(halo, top.height)
        take_w = min(cw, top.width)
        canvas.paste(
            top.crop((0, top.height - take_h, take_w, top.height)),
            (halo, halo - take_h),
        )
        _fill_horizontal_band(
            canvas,
            left=neighbors.get((-1, -1)),
            right=neighbors.get((1, -1)),
            y0=halo - take_h,
            y1=halo,
            cw=cw,
            halo=halo,
            from_bottom=True,
        )
        _clamp_vertical_fill(
            canvas,
            src_y=halo - take_h,
            dst_y0=0,
            dst_y1=halo - take_h,
            x0=0,
            x1=full_w,
        )

    # Bottom band: either stitch the bottom row of neighbors or clamp the full middle bottom row.
    bottom = neighbors.get((0, 1))
    if bottom is None:
        _clamp_vertical_fill(
            canvas,
            src_y=halo + ch - 1,
            dst_y0=halo + ch,
            dst_y1=full_h,
            x0=0,
            x1=full_w,
        )
    else:
        take_h = min(halo, bottom.height)
        take_w = min(cw, bottom.width)
        canvas.paste(bottom.crop((0, 0, take_w, take_h)), (halo, halo + ch))
        _fill_horizontal_band(
            canvas,
            left=neighbors.get((-1, 1)),
            right=neighbors.get((1, 1)),
            y0=halo + ch,
            y1=halo + ch + take_h,
            cw=cw,
            halo=halo,
            from_bottom=False,
        )
        _clamp_vertical_fill(
            canvas,
            src_y=halo + ch + take_h - 1,
            dst_y0=halo + ch + take_h,
            dst_y1=full_h,
            x0=0,
            x1=full_w,
        )

    return canvas


def _is_png_fully_transparent(raw: bytes) -> bool:
    if not raw.startswith(_PNG_SIGNATURE):
        return False
    try:
        with Image.open(BytesIO(raw)) as opened:
            return _is_alpha_empty(_extract_alpha(opened))
    except (OSError, Image.DecompressionBombError):
        raise UserFacingNodeError(
            "Could not decode the TIFF tile for raster transform"
        ) from None


def _stitch_window_strips(
    strips: Sequence[tuple[int, int, bytes]],
    *,
    width: int,
    height: int,
) -> bytes:
    """Stitch abutting sub-window PNGs into one ``(width, height)`` PNG."""
    decoded: list[tuple[int, int, Image.Image]] = []
    has_alpha = False
    try:
        for offset_x, offset_y, raw in strips:
            with Image.open(BytesIO(raw)) as opened:
                if "A" in opened.getbands() or "transparency" in opened.info:
                    has_alpha = True
                    decoded.append((offset_x, offset_y, opened.convert("RGBA")))
                else:
                    decoded.append((offset_x, offset_y, opened.convert("RGB")))
    except (OSError, Image.DecompressionBombError):
        raise UserFacingNodeError(
            "Could not decode the TIFF window for raster transform"
        ) from None

    mode = "RGBA" if has_alpha else "RGB"
    fill: tuple[int, ...] = (0, 0, 0, 0) if has_alpha else (255, 255, 255)
    canvas = Image.new(mode, (width, height), fill)
    for offset_x, offset_y, tile in decoded:
        chunk = tile.convert("RGBA") if has_alpha and tile.mode != "RGBA" else tile
        canvas.paste(chunk, (offset_x, offset_y))
    buf = BytesIO()
    canvas.save(buf, format="PNG")
    return buf.getvalue()


def _render_display_image(
    center_bytes: bytes,
    neighbors: Mapping[tuple[int, int], bytes],
    *,
    halo: int,
    steps: Sequence[RasterTransformStep],
    transforms: Mapping[tuple[str, int], RasterTransform[Any]],
    scale: float,
    extension: TileExtension,
    origin_x: float,
    origin_y: float,
) -> bytes:
    try:
        with Image.open(BytesIO(center_bytes)) as opened:
            alpha = _extract_alpha(opened)
            if _is_alpha_empty(alpha):
                return center_bytes
            center_rgb = _to_rgb_over_white(opened)

        cw, ch = center_rgb.size
        if halo > 0:
            padded_w = cw + 2 * halo
            padded_h = ch + 2 * halo
            decoded_neighbors: dict[tuple[int, int], Image.Image] = {}
            for offset, raw_neighbor in neighbors.items():
                with Image.open(BytesIO(raw_neighbor)) as opened_neighbor:
                    decoded_neighbors[offset] = _to_rgb_over_white(opened_neighbor)
            canvas = _assemble_padded_canvas(center_rgb, decoded_neighbors, halo=halo)
        else:
            padded_w, padded_h = cw, ch
            canvas = center_rgb
    except (OSError, Image.DecompressionBombError):
        raise UserFacingNodeError(
            "Could not decode the TIFF image for raster transform"
        ) from None

    raw_buf = BytesIO()
    canvas.save(raw_buf, format="PNG")
    transformed_png = apply_raster_steps(
        raw_buf.getvalue(),
        steps,
        transforms,
        width=padded_w,
        height=padded_h,
        scale=scale,
        context=RasterTransformContext(origin_x=origin_x, origin_y=origin_y),
    )

    try:
        with Image.open(BytesIO(transformed_png)) as transformed:
            cropped = (
                transformed.crop((halo, halo, halo + cw, halo + ch))
                if halo > 0
                else transformed.copy()
            )
            if alpha is not None and extension == "png":
                output = cropped.convert("RGBA")
                output.putalpha(alpha)
            else:
                output = cropped.convert("RGB")
    except (OSError, Image.DecompressionBombError):
        raise UserFacingNodeError(
            "Could not encode the transformed TIFF image"
        ) from None

    out_buf = BytesIO()
    if extension == "jpg":
        output.convert("RGB").save(out_buf, format="JPEG", quality=90)
    else:
        output.save(out_buf, format="PNG")
    return out_buf.getvalue()


def _transform_native_window(
    raw_png: bytes,
    *,
    read_width: int,
    read_height: int,
    crop_left: int,
    crop_top: int,
    crop_width: int,
    crop_height: int,
    steps: Sequence[RasterTransformStep],
    transforms: Mapping[tuple[str, int], RasterTransform[Any]],
    origin_x: float,
    origin_y: float,
) -> bytes:
    """Apply virtual-raster steps to a native window, preserving transparent skips."""
    target_alpha: Image.Image | None = None
    if raw_png.startswith(_PNG_SIGNATURE):
        try:
            with Image.open(BytesIO(raw_png)) as opened:
                alpha = _extract_alpha(opened)
                if alpha is not None:
                    target_alpha = (
                        alpha.crop(
                            (
                                crop_left,
                                crop_top,
                                crop_left + crop_width,
                                crop_top + crop_height,
                            )
                        )
                        if (
                            crop_left
                            or crop_top
                            or read_width != crop_width
                            or read_height != crop_height
                        )
                        else alpha
                    )
                    if _is_alpha_empty(target_alpha):
                        if (
                            crop_left == 0
                            and crop_top == 0
                            and read_width == crop_width
                            and read_height == crop_height
                        ):
                            return raw_png
                        cropped_empty = opened.crop(
                            (
                                crop_left,
                                crop_top,
                                crop_left + crop_width,
                                crop_top + crop_height,
                            )
                        )
                        buf = BytesIO()
                        cropped_empty.save(buf, format="PNG")
                        return buf.getvalue()
        except (OSError, Image.DecompressionBombError):
            raise UserFacingNodeError(
                "Could not decode the TIFF window for raster transform"
            ) from None

    transformed_png = apply_raster_steps(
        raw_png,
        steps,
        transforms,
        width=read_width,
        height=read_height,
        scale=1.0,
        context=RasterTransformContext(origin_x=origin_x, origin_y=origin_y),
    )
    no_crop = (
        crop_left == 0
        and crop_top == 0
        and read_width == crop_width
        and read_height == crop_height
    )
    if target_alpha is None and no_crop:
        return transformed_png
    try:
        with Image.open(BytesIO(transformed_png)) as transformed:
            cropped = (
                transformed.crop(
                    (
                        crop_left,
                        crop_top,
                        crop_left + crop_width,
                        crop_top + crop_height,
                    )
                )
                if not no_crop
                else transformed.copy()
            )
            if target_alpha is not None:
                output = cropped.convert("RGBA")
                output.putalpha(target_alpha)
            else:
                output = cropped
            buf = BytesIO()
            output.save(buf, format="PNG")
            return buf.getvalue()
    except (OSError, Image.DecompressionBombError):
        raise UserFacingNodeError(
            "Could not encode the transformed TIFF window"
        ) from None


def _shift_placement(
    placement: WindowPlacement,
    *,
    col: int,
    row: int,
    width: int,
    height: int,
    pad_left: int,
    pad_top: int,
) -> WindowPlacement:
    if pad_left == 0 and pad_top == 0:
        return placement
    affine = placement.affine
    if affine is not None:
        a, b, c, d, e, f = affine
        affine = (
            a,
            b,
            a * pad_left + b * pad_top + c,
            d,
            e,
            d * pad_left + e * pad_top + f,
        )
    return WindowPlacement(
        col=col,
        row=row,
        width=width,
        height=height,
        affine=affine,
        crs=placement.crs,
    )


def _mask_rendered_image(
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


def _mask_thumbnail_png(raw: bytes, entry: CompiledPixelMaskEntry) -> bytes:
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


def _masked_window_is_empty(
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


def _mask_window_png(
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


class ArtifactImageService:
    def __init__(
        self,
        uow: UnitOfWorkPort,
        config: TilerConfig,
        tiler: TilerPort,
        *,
        raster_transforms: Mapping[tuple[str, int], RasterTransform[Any]] | None = None,
        storage: FileStoragePort | None = None,
        raster_mask_compiler: RasterMaskCompiler | None = None,
        mask_cache: RasterMaskCache | None = None,
    ) -> None:
        self._uow = uow
        self._config = config
        self._tiler = tiler
        self._raster_transforms: Mapping[tuple[str, int], RasterTransform[Any]] = (
            dict(raster_transforms) if raster_transforms is not None else {}
        )
        if mask_cache is not None:
            self._mask_cache = mask_cache
        elif storage is not None or raster_mask_compiler is not None:
            self._mask_cache = RasterMaskCache(uow, storage, raster_mask_compiler)
        else:
            self._mask_cache = None

    @property
    def _mask_revision(self) -> str | None:
        return self._mask_cache.revision if self._mask_cache is not None else None

    async def _load_pixel_mask(
        self, workspace_id: UUID, target: _ResolvedTiffTarget
    ) -> CompiledPixelMaskEntry:
        if self._mask_cache is None:
            raise ImageProxyError(422, "Spatial raster masking is unavailable")
        try:
            return await self._mask_cache.pixel_mask(
                workspace_id=workspace_id,
                source=target.source,
                masks=target.page_masks,
                tiler=self._tiler,
            )
        except UserFacingNodeError as exc:
            raise ImageProxyError(422, str(exc)) from exc

    async def close(self) -> None:
        await self._tiler.close()

    async def read_window(
        self,
        access: WorkspaceAccess,
        artifact_id: UUID,
        *,
        col: int,
        row: int,
        width: int,
        height: int,
        page: int = 0,
    ) -> TilerWindow:
        """Read a native window. Acquire access via VIEW_ARTIFACTS authorization."""
        access.require(WorkspaceCapability.VIEW_ARTIFACTS)
        return await self._read_window(
            access.workspace_id,
            artifact_id,
            page=page,
            col=col,
            row=row,
            width=width,
            height=height,
        )

    async def open_run_tiff_page(
        self, workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        """Resolve a Run input once before issuing concurrent native reads."""
        mask_entry: CompiledPixelMaskEntry | None = None
        try:
            target = await self._resolve_target(
                workspace_id,
                artifact_id,
                page=page,
                unsupported_detail="Pixel windows require a TIFF artifact",
            )
            info = await self._tiler.info(target.source)
            if target.page_masks:
                mask_entry = await self._load_pixel_mask(workspace_id, target)
            # A window's affine is local to its corner, so the one at (0, 0)
            # is the page's own pixel-to-CRS transform.
            origin = await self._tiler.read_window(
                target.source, col=0, row=0, width=1, height=1
            )
            source_sha256 = derived_raster_digest(
                target.source.sha256,
                target.steps,
                self._raster_transforms,
                masks=target.masks,
                mask_revision=self._mask_revision,
            )
            halo = (
                total_halo_px(target.steps, self._raster_transforms, scale=1.0)
                if target.steps
                else 0
            )
        except (ImageProxyError, UserFacingNodeError) as exc:
            raise UserFacingNodeError(f"Could not open the TIFF page: {exc}") from exc

        async def read(*, col: int, row: int, width: int, height: int) -> bytes:
            try:
                window = await self._read_transformed_window(
                    target,
                    page_width=info.width,
                    page_height=info.height,
                    halo=halo,
                    col=col,
                    row=row,
                    width=width,
                    height=height,
                    mask_entry=mask_entry,
                )
                return window.body
            except ImageProxyError as exc:
                raise UserFacingNodeError(
                    f"Could not read the TIFF window at ({col}, {row}): {exc}"
                ) from exc

        async def read_thumbnail(*, edge: int) -> bytes:
            # Always read raw source overview so skip_empty alpha checks stay faithful.
            try:
                thumb = await self._tiler.thumbnail(target.source, edge=edge)
            except ImageProxyError as exc:
                raise UserFacingNodeError(
                    f"Could not read the TIFF overview thumbnail: {exc}"
                ) from exc
            return thumb.body

        window_is_empty = (
            _masked_window_is_empty(mask_entry) if mask_entry is not None else None
        )
        return TiffPage(
            info.width,
            info.height,
            read,
            source_sha256=source_sha256,
            page=page,
            affine=origin.placement.affine,
            crs=origin.placement.crs,
            read_thumbnail=read_thumbnail,
            source_ref=target.source_ref,
            window_is_empty=window_is_empty,
        )

    async def _resolve_target(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        page: int,
        unsupported_detail: str,
    ) -> _ResolvedTiffTarget:
        async with self._uow as uow:
            artifact = await uow.artifacts.get(workspace_id, artifact_id)
            if artifact is None:
                raise ImageProxyError(404, "Artifact not found")
            if is_virtual_raster_artifact(artifact):
                if artifact.inline_payload is None:
                    raise ImageProxyError(422, "Virtual raster has no payload")
                try:
                    virtual = VirtualRaster.model_validate(artifact.inline_payload)
                except ValidationError as exc:
                    raise ImageProxyError(
                        422, f"Invalid virtual raster payload: {exc}"
                    ) from exc
                root = await uow.artifacts.get(workspace_id, virtual.source.artifact_id)
                if root is None:
                    raise ImageProxyError(404, "Source TIFF artifact not found")
                if _media_type(root) != "image/tiff":
                    raise ImageProxyError(
                        415, "Virtual raster source must be a TIFF artifact"
                    )
                try:
                    resolve_raster_steps(virtual.steps, self._raster_transforms)
                except UserFacingNodeError as exc:
                    raise ImageProxyError(422, str(exc)) from exc
                target = _ResolvedTiffTarget(
                    source=stored_tiff_source(root, page=page),
                    source_ref=root.ref(),
                    steps=tuple(virtual.steps),
                    masks=tuple(virtual.masks),
                    page_masks=tuple(m for m in virtual.masks if m.page == page),
                )
                if target.page_masks and self._mask_cache is None:
                    raise ImageProxyError(422, "Spatial raster masking is unavailable")
            elif _media_type(artifact) == "image/tiff":
                target = _ResolvedTiffTarget(
                    source=stored_tiff_source(artifact, page=page),
                    source_ref=artifact.ref(),
                    steps=(),
                )
            else:
                raise ImageProxyError(415, unsupported_detail)

        if self._config.tiler_url is None:
            raise ImageProxyError(501, "TIFF rendering is disabled")
        return target

    def _target_digest(self, target: _ResolvedTiffTarget) -> str:
        try:
            return derived_raster_digest(
                target.source.sha256,
                target.steps,
                self._raster_transforms,
                masks=target.masks,
                mask_revision=self._mask_revision,
            )
        except UserFacingNodeError as exc:
            raise ImageProxyError(422, str(exc)) from exc

    async def _read_padded_source_window(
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
                _stitch_window_strips, strips, width=width, height=height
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

    async def _read_transformed_window(
        self,
        target: _ResolvedTiffTarget,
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

        window = await self._read_padded_source_window(
            target.source,
            col=col - pad_left,
            row=row - pad_top,
            width=read_w,
            height=read_h,
        )
        try:
            if target.steps:
                body = await asyncio.to_thread(
                    _transform_native_window,
                    window.body,
                    read_width=read_w,
                    read_height=read_h,
                    crop_left=pad_left,
                    crop_top=pad_top,
                    crop_width=width,
                    crop_height=height,
                    steps=target.steps,
                    transforms=self._raster_transforms,
                    origin_x=float(col - pad_left),
                    origin_y=float(row - pad_top),
                )
            else:
                body = window.body
            if relation == "intersects":
                if mask_entry is None:
                    raise AssertionError("intersecting mask requires an entry")
                body = await asyncio.to_thread(
                    _mask_window_png,
                    body,
                    mask_entry,
                    col=col,
                    row=row,
                    width=width,
                    height=height,
                )
        except UserFacingNodeError as exc:
            raise ImageProxyError(422, str(exc)) from exc
        placement = _shift_placement(
            window.placement,
            col=col,
            row=row,
            width=width,
            height=height,
            pad_left=pad_left,
            pad_top=pad_top,
        )
        return TilerWindow(body=body, placement=placement)

    async def _read_window(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        page: int,
        col: int,
        row: int,
        width: int,
        height: int,
        mask_entry: CompiledPixelMaskEntry | None = None,
    ) -> TilerWindow:
        target = await self._resolve_target(
            workspace_id,
            artifact_id,
            page=page,
            unsupported_detail="Pixel windows require a TIFF artifact",
        )
        if mask_entry is None and target.page_masks:
            mask_entry = await self._load_pixel_mask(workspace_id, target)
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
        halo = (
            total_halo_px(target.steps, self._raster_transforms, scale=1.0)
            if target.steps
            else 0
        )
        return await self._read_transformed_window(
            target,
            page_width=page_width,
            page_height=page_height,
            halo=halo,
            col=col,
            row=row,
            width=width,
            height=height,
            mask_entry=mask_entry,
        )

    async def info(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        page: int,
        if_none_match: str | None,
    ) -> ImageRead:
        target = await self._resolve_target(
            workspace_id,
            artifact_id,
            page=page,
            unsupported_detail="Image tiles require a TIFF artifact",
        )
        etag = target.source.get_etag(
            operation="info:georeference",
            edge=None,
            tiler_renderer_version=self._config.tiler_renderer_version,
            digest_override=self._target_digest(target),
        )

        if matches_current_etag(if_none_match, etag):
            return ImageRead(b"", "", etag, not_modified=True)

        if target.page_masks:
            await self._load_pixel_mask(workspace_id, target)
        info = await self._tiler.info(target.source)
        if target.page_masks:
            info = info.model_copy(update={"has_alpha": True, "tile_format": "png"})

        return ImageRead(info.model_dump_json().encode(), "application/json", etag)

    async def tile(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        z: int,
        x: int,
        y: int,
        extension: TileExtension,
        page: int,
        if_none_match: str | None,
    ) -> ImageRead:
        target = await self._resolve_target(
            workspace_id,
            artifact_id,
            page=page,
            unsupported_detail="Image tiles require a TIFF artifact",
        )
        etag = target.source.get_etag(
            operation=f"tiles/{z}/{x}/{y}.{extension}",
            edge=None,
            tiler_renderer_version=self._config.tiler_renderer_version,
            digest_override=self._target_digest(target),
        )

        if matches_current_etag(if_none_match, etag):
            return ImageRead(b"", "", etag, not_modified=True)

        mask_entry = (
            await self._load_pixel_mask(workspace_id, target)
            if target.page_masks
            else None
        )
        info: ImageInfoResponse | None = None
        relation = None
        mask_geometry: tuple[float, float, float, float, int, int] | None = None
        if mask_entry is not None:
            info = await self._tiler.info(target.source)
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
            target.source, z=z, x=x, y=y, extension=extension
        )
        if mask_entry is None and not target.steps:
            return ImageRead(center.body, center.content_type, etag)
        if relation == "inside" and not target.steps:
            return ImageRead(center.body, center.content_type, etag)

        if mask_entry is None and extension == "png":
            try:
                center_empty = await asyncio.to_thread(
                    _is_png_fully_transparent, center.body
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
                        extension=extension,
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
                    _render_display_image,
                    center.body,
                    neighbors,
                    halo=halo,
                    steps=target.steps,
                    transforms=self._raster_transforms,
                    origin_x=(x * info.tile_size - halo) / scale,
                    origin_y=(y * info.tile_size - halo) / scale,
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
                    _mask_rendered_image,
                    rendered,
                    mask_alpha,
                    fill=mask_entry.mask.fill,
                    extension=extension,
                )
            except UserFacingNodeError as exc:
                raise ImageProxyError(422, str(exc)) from exc

        content_type = "image/jpeg" if extension == "jpg" else "image/png"
        return ImageRead(rendered, content_type, etag)

    async def thumbnail(
        self,
        workspace_id: UUID,
        artifact_id: UUID,
        *,
        edge: int,
        page: int,
        if_none_match: str | None,
    ) -> ImageRead:
        target = await self._resolve_target(
            workspace_id,
            artifact_id,
            page=page,
            unsupported_detail="Image tiles require a TIFF artifact",
        )
        etag = target.source.get_etag(
            operation="thumbnail",
            edge=edge,
            tiler_renderer_version=self._config.tiler_renderer_version,
            digest_override=self._target_digest(target),
        )

        if matches_current_etag(if_none_match, etag):
            return ImageRead(b"", "", etag, not_modified=True)

        mask_entry = (
            await self._load_pixel_mask(workspace_id, target)
            if target.page_masks
            else None
        )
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
                    _render_display_image,
                    image.body,
                    {},
                    halo=0,
                    steps=target.steps,
                    transforms=self._raster_transforms,
                    origin_x=0.0,
                    origin_y=0.0,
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
                    _mask_thumbnail_png, rendered, mask_entry
                )
            except UserFacingNodeError as exc:
                raise ImageProxyError(422, str(exc)) from exc
            return ImageRead(masked, "image/png", etag)

        content_type = "image/jpeg" if extension == "jpg" else "image/png"
        return ImageRead(rendered, content_type, etag)


def matches_current_etag(if_none_match: str | None, etag: str) -> bool:
    # check if have this resource
    if if_none_match is None:
        return False

    for candidate in if_none_match.split(","):
        if candidate.strip().removeprefix("W/") in {etag, "*"}:
            return True

    return False


def stored_tiff_source(artifact: ArtifactObject, *, page: int) -> TiffSource:
    if (
        not artifact.bucket
        or not artifact.object_key
        or not artifact.sha256
        or artifact.byte_size is None
        or artifact.byte_size < 1
    ):
        raise ImageProxyError(422, "TIFF artifact has no stored source")

    return TiffSource(
        bucket=artifact.bucket,
        key=artifact.object_key,
        sha256=artifact.sha256,
        byte_size=artifact.byte_size,
        page=page,
    )
