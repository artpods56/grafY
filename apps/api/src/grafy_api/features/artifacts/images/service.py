"""Workspace-scoped TIFF image operations composed from focused helpers."""

from collections.abc import Awaitable, Callable, Mapping
from typing import Any
from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from grafy_core.contracts.ocr import TiffPage
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.storage import FileStoragePort
from grafy_core.raster.masks import RasterMaskCompiler
from grafy_core.raster.transforms import RasterTransform, derived_raster_digest
from grafy_core.raster.windows import TiffWindow
from grafy_shared.config.tiler import TilerConfig

from grafy_api.features.artifacts.geo.raster_masks import (
    CompiledPixelMaskEntry,
    RasterMaskCache,
)
from grafy_api.features.artifacts.images.contracts import ImageRead
from grafy_api.features.artifacts.images.masking import masked_window_is_empty
from grafy_api.features.artifacts.images.rendering import DisplayRenderer
from grafy_api.features.artifacts.images.targeting import (
    ResolvedTiffTarget,
    TiffTargetResolver,
)
from grafy_api.features.artifacts.images.windows import TiffWindowReader
from grafy_api.ports.tiler import (
    ImageInfoResponse,
    ImageProxyError,
    TileExtension,
    TilerPort,
    TilerWindow,
)

IMAGE_CACHE_CONTROL = "private, max-age=300"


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
        self._targets = TiffTargetResolver(
            uow,
            config,
            self._raster_transforms,
            masking_available=self._mask_cache is not None,
        )
        self._windows = TiffWindowReader(tiler, self._raster_transforms)
        self._renderer = DisplayRenderer(tiler, self._raster_transforms)

    @property
    def _mask_revision(self) -> str | None:
        return self._mask_cache.revision if self._mask_cache is not None else None

    async def _load_pixel_mask(
        self, workspace_id: UUID, target: ResolvedTiffTarget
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
        artifact_id: UUID | ArtifactObject,
        *,
        col: int,
        row: int,
        width: int,
        height: int,
        page: int = 0,
    ) -> TilerWindow:
        """Read a native window. Acquire access via VIEW_ARTIFACTS authorization."""
        access.require(WorkspaceCapability.VIEW_ARTIFACTS)
        target = await self._targets.resolve(
            access.workspace_id,
            artifact_id,
            page=page,
            unsupported_detail="Pixel windows require a TIFF artifact",
        )
        mask_entry = (
            await self._load_pixel_mask(access.workspace_id, target)
            if target.page_masks
            else None
        )
        return await self._windows.read(
            target,
            col=col,
            row=row,
            width=width,
            height=height,
            mask_entry=mask_entry,
        )

    async def open_run_tiff_page(
        self, workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        """Resolve a Run input once before issuing concurrent native reads."""
        mask_entry: CompiledPixelMaskEntry | None = None
        try:
            target = await self._targets.resolve(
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
            halo = self._windows.halo(target)
        except (ImageProxyError, UserFacingNodeError) as exc:
            raise UserFacingNodeError(f"Could not open the TIFF page: {exc}") from exc

        async def read(*, col: int, row: int, width: int, height: int) -> bytes:
            try:
                window = await self._windows.read_transformed_window(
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
            masked_window_is_empty(mask_entry) if mask_entry is not None else None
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

    async def info(
        self,
        workspace_id: UUID,
        artifact_id: UUID | ArtifactObject,
        *,
        page: int,
        if_none_match: str | None,
    ) -> ImageRead:
        target = await self._targets.resolve(
            workspace_id,
            artifact_id,
            page=page,
            unsupported_detail="Image tiles require a TIFF artifact",
        )
        etag = target.source.get_etag(
            operation="info:georeference",
            edge=None,
            tiler_renderer_version=self._config.tiler_renderer_version,
            digest_override=self._targets.digest(
                target, mask_revision=self._mask_revision
            ),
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
        target = await self._targets.resolve(
            workspace_id,
            artifact_id,
            page=page,
            unsupported_detail="Image tiles require a TIFF artifact",
        )
        etag = target.source.get_etag(
            operation=f"tiles/{z}/{x}/{y}.{extension}",
            edge=None,
            tiler_renderer_version=self._config.tiler_renderer_version,
            digest_override=self._targets.digest(
                target, mask_revision=self._mask_revision
            ),
        )

        if matches_current_etag(if_none_match, etag):
            return ImageRead(b"", "", etag, not_modified=True)

        mask_entry = (
            await self._load_pixel_mask(workspace_id, target)
            if target.page_masks
            else None
        )
        return await self._renderer.tile(
            target,
            z=z,
            x=x,
            y=y,
            extension=extension,
            mask_entry=mask_entry,
            etag=etag,
        )

    async def window_overview(
        self,
        workspace_id: UUID,
        value: TiffWindow,
        *,
        edge: int,
        operation: str,
    ) -> tuple[str, Callable[[], Awaitable[tuple[ImageInfoResponse, bytes]]]]:
        """Resolve the page and cache identity before reading any overview pixels."""
        ref = value.raster or value.source
        async with self._uow as uow:
            artifact = await uow.artifacts.get(workspace_id, ref.artifact_id)
        if artifact is None:
            raise ImageProxyError(404, "TIFF window target not found")
        if artifact.ref().key() != ref.key() or ref.content_hash not in (
            None,
            artifact.sha256,
        ):
            raise ImageProxyError(422, "Invalid TIFF window target")
        target = await self._targets.resolve(
            workspace_id,
            artifact,
            page=value.window.page,
            unsupported_detail="TIFF windows require a TIFF artifact",
        )
        try:
            value.validate_source(target.source_ref)
        except UserFacingNodeError as exc:
            raise ImageProxyError(422, str(exc)) from exc
        etag = target.source.get_etag(
            operation=operation,
            edge=edge,
            tiler_renderer_version=self._config.tiler_renderer_version,
            digest_override=self._targets.digest(
                target, mask_revision=self._mask_revision
            ),
        )

        async def read() -> tuple[ImageInfoResponse, bytes]:
            info = await self._tiler.info(target.source)
            try:
                value.validate_page(
                    width=info.width, height=info.height, source_ref=target.source_ref
                )
            except UserFacingNodeError as exc:
                raise ImageProxyError(422, str(exc)) from exc
            mask = (
                await self._load_pixel_mask(workspace_id, target)
                if target.page_masks
                else None
            )
            # The full page, including transparent margins, is the coordinate frame.
            overview = await self._renderer.thumbnail(
                target, edge=edge, mask_entry=mask, etag=etag
            )
            return info, overview.body

        return etag, read

    async def thumbnail(
        self,
        workspace_id: UUID,
        artifact_id: UUID | ArtifactObject,
        *,
        edge: int,
        page: int,
        if_none_match: str | None,
        cache_card: Callable[[str, Callable[[], Awaitable[bytes]]], Awaitable[bytes]]
        | None = None,
    ) -> ImageRead:
        target = await self._targets.resolve(
            workspace_id,
            artifact_id,
            page=page,
            unsupported_detail="Image tiles require a TIFF artifact",
        )
        fit_mask = bool(target.page_masks) and cache_card is not None
        etag = target.source.get_etag(
            operation="masked-card-webp-v1" if fit_mask else "thumbnail",
            edge=edge,
            tiler_renderer_version=self._config.tiler_renderer_version,
            digest_override=self._targets.digest(
                target, mask_revision=self._mask_revision
            ),
        )

        if matches_current_etag(if_none_match, etag):
            return ImageRead(b"", "", etag, not_modified=True)

        if fit_mask and cache_card is not None:

            async def render_card() -> bytes:
                entry = await self._load_pixel_mask(workspace_id, target)
                return await self._renderer.masked_card(
                    target, edge=edge, mask_entry=entry, etag=etag
                )

            body = await cache_card(f"{workspace_id}:{etag}", render_card)
            return ImageRead(body, "image/webp", etag)

        mask_entry = (
            await self._load_pixel_mask(workspace_id, target)
            if target.page_masks
            else None
        )
        return await self._renderer.thumbnail(
            target,
            edge=edge,
            mask_entry=mask_entry,
            etag=etag,
        )


def matches_current_etag(if_none_match: str | None, etag: str) -> bool:
    # check if have this resource
    if if_none_match is None:
        return False

    for candidate in if_none_match.split(","):
        if candidate.strip().removeprefix("W/") in {etag, "*"}:
            return True

    return False
