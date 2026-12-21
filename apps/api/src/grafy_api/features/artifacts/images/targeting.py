"""Resolve Workspace-scoped artifacts to physical or virtual TIFF targets."""

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from grafy_core.artifacts import ArtifactObject, ArtifactRef
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.raster.transforms import (
    RasterMask,
    RasterTransform,
    RasterTransformStep,
    VirtualRaster,
    derived_raster_digest,
    is_virtual_raster_artifact,
    resolve_raster_steps,
)
from grafy_core.raster.windows import TiffPixelWindow
from grafy_shared.config.tiler import TilerConfig
from pydantic import ValidationError

from grafy_api.ports.tiler import ImageProxyError, TiffSource


@dataclass(frozen=True, slots=True)
class ResolvedTiffTarget:
    """Resolved physical TIFF source plus any deferred virtual-raster steps."""

    source: TiffSource
    source_ref: ArtifactRef
    steps: tuple[RasterTransformStep, ...] = ()
    masks: tuple[RasterMask, ...] = ()
    page_masks: tuple[RasterMask, ...] = ()
    descriptor: VirtualRaster | None = None

    @property
    def window(self) -> TiffPixelWindow | None:
        window = self.descriptor.window if self.descriptor else None
        return window if window and window.page == self.source.page else None


def workspace_image(workspace_id: UUID, artifact: ArtifactObject) -> ArtifactObject:
    """A render may supply an immutable row already fetched for this Workspace."""
    if artifact.workspace_id != workspace_id:
        raise ImageProxyError(404, "Artifact not found")
    return artifact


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


def _media_type(artifact: ArtifactObject) -> str:
    return artifact.content_type.partition(";")[0].strip().lower()


class TiffTargetResolver:
    """Resolve artifact rows and virtual-raster payloads without rendering them."""

    def __init__(
        self,
        uow: UnitOfWorkPort,
        config: TilerConfig,
        raster_transforms: Mapping[tuple[str, int], RasterTransform[Any]],
        *,
        masking_available: bool,
    ) -> None:
        self._uow = uow
        self._config = config
        self._raster_transforms = raster_transforms
        self._masking_available = masking_available

    def _physical(
        self, artifact: ArtifactObject, *, page: int, unsupported_detail: str
    ) -> ResolvedTiffTarget:
        if _media_type(artifact) != "image/tiff":
            raise ImageProxyError(415, unsupported_detail)
        source = stored_tiff_source(artifact, page=page)
        if self._config.tiler_url is None:
            raise ImageProxyError(501, "TIFF rendering is disabled")
        return ResolvedTiffTarget(source=source, source_ref=artifact.ref())

    async def resolve(
        self,
        workspace_id: UUID,
        artifact_id: UUID | ArtifactObject,
        *,
        page: int,
        unsupported_detail: str,
    ) -> ResolvedTiffTarget:
        if isinstance(artifact_id, ArtifactObject):
            artifact = workspace_image(workspace_id, artifact_id)
            if not is_virtual_raster_artifact(artifact):
                return self._physical(
                    artifact, page=page, unsupported_detail=unsupported_detail
                )

        # A virtual raster still resolves its root inside the Workspace.
        async with self._uow as uow:
            if isinstance(artifact_id, UUID):
                artifact = await uow.artifacts.get(workspace_id, artifact_id)
                if artifact is None:
                    raise ImageProxyError(404, "Artifact not found")
                if not is_virtual_raster_artifact(artifact):
                    return self._physical(
                        artifact, page=page, unsupported_detail=unsupported_detail
                    )
            else:
                artifact = artifact_id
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
            target = ResolvedTiffTarget(
                source=stored_tiff_source(root, page=page),
                source_ref=root.ref(),
                steps=tuple(virtual.steps),
                masks=tuple(virtual.masks),
                page_masks=tuple(m for m in virtual.masks if m.page == page),
                descriptor=virtual,
            )
            if target.page_masks and not self._masking_available:
                raise ImageProxyError(422, "Spatial raster masking is unavailable")
        if self._config.tiler_url is None:
            raise ImageProxyError(501, "TIFF rendering is disabled")
        return target

    def digest(self, target: ResolvedTiffTarget, *, mask_revision: str | None) -> str:
        try:
            return derived_raster_digest(
                target.source.sha256,
                target.steps,
                self._raster_transforms,
                masks=target.masks,
                mask_revision=mask_revision,
            )
        except UserFacingNodeError as exc:
            raise ImageProxyError(422, str(exc)) from exc
