"""Look at the text regions of a TIFF page, and derive a patched copy of them.

An inspection is a bounded picture of a native page rectangle with its regions drawn
on top. A rectangle within ``MAX_REGION_PIXELS`` is read at native resolution. A
larger one is cut out of the page overview, which shows where regions are but is too
soft to read. An explicit rectangle that large is refused unless the caller allows
the overview. Both pictures have the same size for the same rectangle, and
``detail`` says which one was made.

A patch never changes its base artifact. It is checked completely, committed as a new
artifact, and only then previewed, so a failed preview cannot undo or hide the commit.
"""

import asyncio
import base64
import logging
from collections.abc import Collection, Sequence
from dataclasses import dataclass
from io import BytesIO
from math import ceil, floor
from typing import Final, Literal, cast
from uuid import UUID

from grafy_core.artifacts import ArtifactObject, ArtifactTypeKey, JsonObject
from grafy_core.contracts.ocr import (
    TIFF_RECOGNIZED_TEXT,
    TIFF_TEXT_REGIONS,
    TextRegion,
    TiffRecognizedRegion,
    TiffRecognizedText,
    TiffTextRegions,
)
from grafy_core.domain.errors import GrafyCoreError, NotFoundError
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.raster.windows import TiffPixelWindow
from grafy_core.runtime.artifact_values import encode_inline_payload
from PIL import Image
from pydantic import ValidationError

from grafy_api.features.artifacts.authoring import ArtifactAuthoringService
from grafy_api.features.artifacts.errors import (
    InvalidRegionRequestError,
    RegionContentConflictError,
    RegionLimitExceededError,
)
from grafy_api.features.artifacts.regions.contracts import (
    InspectTiffRegionsRequest,
    InspectTiffRegionsResponse,
    PatchTiffRegionsRequest,
    PatchTiffRegionsResponse,
    TiffRegionCrop,
    TiffRegionDiffResponse,
    TiffRegionInspection,
    TiffRegionPatchReceipt,
    VisibleTiffRegion,
)
from grafy_api.features.artifacts.regions.diff import (
    PatchHop,
    compose_patch_metadata,
    compute_region_diff,
)
from grafy_api.features.artifacts.regions.drawing import draw_regions
from grafy_api.features.artifacts.regions.geometry import (
    BBox,
    polygon_bbox,
    region_intersects_crop,
    suggest_tiles,
)
from grafy_api.features.artifacts.regions.patching import (
    PatchSummary,
    apply_region_patch,
    ops_require_page_bounds,
)
from grafy_api.features.artifacts.source.contracts import (
    MAX_OUTPUT_EDGE,
    MAX_REGION_PIXELS,
    SourceInfoResponse,
    SourceRegionResponse,
)
from grafy_api.features.artifacts.source.service import ArtifactSourceViewService
from grafy_api.ports.tiler import ImageProxyError

logger = logging.getLogger(__name__)

MAX_VISIBLE_REGIONS: Final = 200
MAX_PATCHED_PAYLOAD_BYTES: Final = 4 * 1024 * 1024
# How long a patch waits on the tiler for something it can do without.
PREVIEW_TIMEOUT_SECONDS: Final = 10.0
# The most patches a diff follows back to find the origin.
MAX_LINEAGE_HOPS: Final = 256
# The limits of InspectTiffRegionsRequest, which a derived preview must keep.
_MAX_HIGHLIGHTS: Final = 50
_MAX_FOCUS_REGIONS: Final = 20

type RegionPayload = TiffTextRegions | TiffRecognizedText

_PAYLOAD_TYPES: Final[
    dict[ArtifactTypeKey, type[TiffTextRegions] | type[TiffRecognizedText]]
] = {
    TIFF_TEXT_REGIONS.spec.key: TiffTextRegions,
    TIFF_RECOGNIZED_TEXT.spec.key: TiffRecognizedText,
}


@dataclass(frozen=True, slots=True)
class _Picture:
    """A picture of a native rectangle, before its regions are drawn."""

    png: bytes
    crop: TiffRegionCrop
    detail: Literal["native", "overview"]


class ArtifactRegionService:
    """Region pictures and derived region artifacts, as the caller."""

    def __init__(
        self,
        uow: UnitOfWorkPort,
        *,
        source_views: ArtifactSourceViewService,
        authoring: ArtifactAuthoringService,
    ) -> None:
        self._uow = uow
        self._source_views = source_views
        self._authoring = authoring

    async def inspect(
        self,
        access: WorkspaceAccess,
        artifact: UUID | ArtifactObject,
        request: InspectTiffRegionsRequest,
        *,
        allow_overview: bool = False,
    ) -> InspectTiffRegionsResponse:
        access.require(WorkspaceCapability.VIEW_ARTIFACTS)
        artifact = await self._artifact(access, artifact)
        payload = await asyncio.to_thread(_region_payload, artifact)
        _check_inspection(
            request,
            region_count=len(payload.regions),
            has_raster=payload.raster is not None,
            allow_overview=allow_overview,
        )

        image = payload.source
        if request.use_preprocessed_raster and payload.raster is not None:
            image = payload.raster
        page = payload.window.page
        info = await self._source_views.info(access, image.artifact_id, page=page)
        window = _on_page(
            payload.window.col,
            payload.window.row,
            payload.window.col + payload.window.width,
            payload.window.row + payload.window.height,
            info,
        )
        bboxes = await asyncio.to_thread(_region_bboxes, payload.regions)
        rectangle = _rectangle(request, info, bboxes, default=window)
        picture = await self._picture(
            access,
            image.artifact_id,
            info=info,
            rectangle=rectangle,
            max_edge=request.max_edge,
        )

        visible, visible_truncated = await asyncio.to_thread(
            _visible_regions,
            payload.regions,
            bboxes,
            rectangle,
            prefer={*request.highlight_indices, *(request.focus_region_indices or ())},
        )
        tiles, tiles_truncated = await asyncio.to_thread(
            suggest_tiles,
            TiffPixelWindow(
                page=page,
                col=window.x,
                row=window.y,
                width=window.width,
                height=window.height,
            ),
            bboxes,
        )
        rendered = await asyncio.to_thread(
            draw_regions,
            picture.png,
            picture.crop,
            visible,
            highlights=frozenset(request.highlight_indices),
            show_grid=request.show_grid,
            grid_step_px=request.grid_step_px,
            show_labels=request.show_labels,
        )
        return InspectTiffRegionsResponse(
            png_base64=base64.b64encode(rendered).decode("ascii"),
            inspection=TiffRegionInspection(
                artifact_id=artifact.id,
                artifact_type=artifact.artifact_type,
                content_hash=artifact.sha256,
                total_regions=len(payload.regions),
                window=payload.window,
                crop=picture.crop,
                drawn_on="raster" if request.use_preprocessed_raster else "source",
                detail=picture.detail,
                visible_regions=visible,
                visible_truncated=visible_truncated,
                suggested_tiles=tiles,
                tiles_truncated=tiles_truncated,
            ),
        )

    async def patch(
        self,
        access: WorkspaceAccess,
        artifact_id: UUID,
        request: PatchTiffRegionsRequest,
        *,
        authored_by: Literal["user", "agent"],
    ) -> PatchTiffRegionsResponse:
        access.require(WorkspaceCapability.EDIT_PROJECT)
        access.require(WorkspaceCapability.VIEW_ARTIFACTS)
        base = await self._artifact(access, artifact_id)
        payload = await asyncio.to_thread(_region_payload, base)
        if request.expected_content_hash not in (None, base.sha256):
            raise RegionContentConflictError(
                f"Artifact {base.id} has content hash {base.sha256}, "
                f"not {request.expected_content_hash}"
            )

        # Text edits and deletions need no page size, so they work without a tiler.
        info: SourceInfoResponse | None = None
        if ops_require_page_bounds(request.ops):
            info = await self._source_views.info(
                access, payload.source.artifact_id, page=payload.window.page
            )
        patched, summary = await asyncio.to_thread(
            apply_region_patch,
            payload,
            request.ops,
            page_width=info.width if info else None,
            page_height=info.height if info else None,
            reading_model="agent-patch" if authored_by == "agent" else "manual",
        )
        content, byte_size = await asyncio.to_thread(_serialized, patched)
        if byte_size > MAX_PATCHED_PAYLOAD_BYTES:
            raise RegionLimitExceededError(
                f"The patched regions take {byte_size} bytes; "
                f"the limit is {MAX_PATCHED_PAYLOAD_BYTES}"
            )
        if request.preview_crop is not None:
            _check_inspection(
                request.preview_crop,
                region_count=summary.total_regions,
                has_raster=patched.raster is not None,
                allow_overview=False,
            )
            await self._check_preview_on_page(
                access, payload, request.preview_crop, info
            )

        created, created_at = await self._authoring.create(
            access.workspace_id,
            artifact_type=base.artifact_type,
            schema_version=base.schema_version,
            payload=content,
            author_id=access.actor.user_id,
            authored_by=authored_by,
            derived_from_artifact_id=base.id,
            title=request.title,
            extra_metadata={
                "region_patch": {
                    "base_artifact_id": str(base.id),
                    "op_counts": summary.op_counts,
                    "index_map": summary.index_map,
                    "added_indices": summary.added_indices,
                    "modified_indices": summary.modified_indices,
                    "deleted_base_indices": summary.deleted_base_indices,
                    "delete_reasons": dict(summary.delete_reasons),
                    "note": request.note,
                }
            },
        )
        receipt = TiffRegionPatchReceipt(
            artifact_id=created.id,
            artifact_type=created.artifact_type,
            content_hash=created.sha256,
            derived_from_artifact_id=base.id,
            total_regions=summary.total_regions,
            index_map=summary.index_map,
            added_indices=summary.added_indices,
            modified_indices=summary.modified_indices,
            deleted_base_indices=summary.deleted_base_indices,
            op_counts=summary.op_counts,
            created_at=created_at,
        )
        if request.preview_crop is None:
            return PatchTiffRegionsResponse(receipt=receipt)

        try:
            # A hung tiler must not cost the caller the receipt.
            async with asyncio.timeout(PREVIEW_TIMEOUT_SECONDS):
                preview = await self.inspect(
                    access, created, _preview_request(request.preview_crop, summary)
                )
        except (GrafyCoreError, ImageProxyError) as exc:
            return PatchTiffRegionsResponse(receipt=receipt, preview_error=str(exc))
        except Exception:
            # The patch is committed, and an error response would make the caller
            # apply it a second time.
            logger.exception("Could not preview patched regions %s", created.id)
            return PatchTiffRegionsResponse(
                receipt=receipt, preview_error="The preview could not be rendered"
            )
        return PatchTiffRegionsResponse(receipt=receipt, preview=preview)

    async def _check_preview_on_page(
        self,
        access: WorkspaceAccess,
        payload: RegionPayload,
        preview: InspectTiffRegionsRequest,
        info: SourceInfoResponse | None,
    ) -> None:
        """Refuse a preview rectangle outside the page while nothing is stored.

        ``info`` is the page size if the operations needed it. Without a tiler the
        check is skipped, and the preview after the commit reports the failure.
        """
        if preview.x is None:
            return
        if info is None:
            try:
                async with asyncio.timeout(PREVIEW_TIMEOUT_SECONDS):
                    info = await self._source_views.info(
                        access, payload.source.artifact_id, page=payload.window.page
                    )
            except (ImageProxyError, TimeoutError):
                return
        _ = _explicit_rectangle(preview, info)

    async def _artifact(
        self, access: WorkspaceAccess, artifact: UUID | ArtifactObject
    ) -> ArtifactObject:
        if isinstance(artifact, ArtifactObject):
            if artifact.workspace_id != access.workspace_id:
                raise NotFoundError("Artifact", str(artifact.id))
            return artifact
        async with self._uow as uow:
            stored = await uow.artifacts.get(access.workspace_id, artifact)
        if stored is None:
            raise NotFoundError("Artifact", str(artifact))
        return stored

    async def _picture(
        self,
        access: WorkspaceAccess,
        image_id: UUID,
        *,
        info: SourceInfoResponse,
        rectangle: SourceRegionResponse,
        max_edge: int,
    ) -> _Picture:
        if rectangle.width * rectangle.height <= MAX_REGION_PIXELS:
            view = await self._source_views.region(
                access,
                image_id,
                page=info.page,
                region=rectangle,
                max_edge=max_edge,
            )
            size = (view.meta.output_width, view.meta.output_height)
            return _Picture(view.png, _crop(rectangle, size), "native")
        overview = await self._source_views.overview(
            access, image_id, page=info.page, max_edge=MAX_OUTPUT_EDGE
        )
        return await asyncio.to_thread(
            _cut_overview, overview.png, info, rectangle, max_edge
        )

    async def diff(
        self,
        access: WorkspaceAccess,
        artifact_id: UUID,
        *,
        against: UUID | None = None,
        baseline: Literal["parent", "origin"] = "parent",
    ) -> TiffRegionDiffResponse:
        access.require(WorkspaceCapability.VIEW_ARTIFACTS)
        if against is not None and baseline == "origin":
            raise InvalidRegionRequestError(
                "Pass either against or baseline=origin, not both"
            )

        target = await self._artifact(access, artifact_id)
        target_payload = await asyncio.to_thread(_region_payload, target)

        # Only a lineage baseline has hops to compose.
        hops: list[PatchHop] | None = None
        if against is not None:
            base = await self._artifact(access, against)
        elif baseline == "parent":
            base = await self._parent(access, target)
            hops = [PatchHop(target.id, len(target_payload.regions), target.metadata)]
        else:
            base, hops = await self._origin(access, target, target_payload)
        base_payload = await asyncio.to_thread(_region_payload, base)

        if (
            base_payload.source.artifact_id != target_payload.source.artifact_id
            or base_payload.window.page != target_payload.window.page
        ):
            raise InvalidRegionRequestError(
                f"Artifact {base.id} and {target.id} do not share the same "
                "source image and page"
            )

        return await asyncio.to_thread(
            _region_diff, base, base_payload, target, target_payload, hops
        )

    async def _parent(
        self, access: WorkspaceAccess, target: ArtifactObject
    ) -> ArtifactObject:
        parent_id = _parse_uuid(target.metadata.get("derived_from_artifact_id"))
        if parent_id is None:
            raise InvalidRegionRequestError(
                f"Artifact {target.id} has no valid derived_from_artifact_id; "
                "pass against explicitly"
            )
        return await self._artifact(access, parent_id)

    async def _origin(
        self,
        access: WorkspaceAccess,
        target: ArtifactObject,
        target_payload: RegionPayload,
    ) -> tuple[ArtifactObject, list[PatchHop]]:
        """The oldest region ancestor on the same page, and the hops down from it.

        Ancestors are not validated as payloads and only the current one is held,
        so a long lineage of large payloads stays cheap.
        """
        source_id = target_payload.source.artifact_id
        page = target_payload.window.page
        current = target
        region_total = len(target_payload.regions)
        seen: set[UUID] = {target.id}
        hops: list[PatchHop] = []
        while True:
            parent_id = _parse_uuid(current.metadata.get("derived_from_artifact_id"))
            if parent_id is None or parent_id in seen:
                break
            parent = await self._artifact_or_none(access, parent_id)
            if parent is None:
                break
            parent_total = _region_total(parent, source_id=source_id, page=page)
            if parent_total is None:
                break
            if len(hops) == MAX_LINEAGE_HOPS:
                raise InvalidRegionRequestError(
                    "lineage exceeds maximum depth; pass against explicitly"
                )
            hops.append(PatchHop(current.id, region_total, current.metadata))
            seen.add(parent_id)
            current = parent
            region_total = parent_total
        if not hops:
            raise InvalidRegionRequestError(
                f"Artifact {target.id} has no ancestor region artifact; "
                "pass against explicitly"
            )
        hops.reverse()
        return current, hops

    async def _artifact_or_none(
        self, access: WorkspaceAccess, artifact_id: UUID
    ) -> ArtifactObject | None:
        async with self._uow as uow:
            return await uow.artifacts.get(access.workspace_id, artifact_id)


def _region_total(
    artifact: ArtifactObject, *, source_id: UUID, page: int
) -> int | None:
    """How many regions a region artifact on this page holds, else None."""
    key = ArtifactTypeKey(artifact.artifact_type, artifact.schema_version)
    payload = artifact.inline_payload
    if key not in _PAYLOAD_TYPES or payload is None:
        return None
    source = payload.get("source")
    window = payload.get("window")
    regions = payload.get("regions")
    if not isinstance(source, dict) or not isinstance(window, dict):
        return None
    if not isinstance(regions, list):
        return None
    if _parse_uuid(cast(JsonObject, source).get("artifact_id")) != source_id:
        return None
    if cast(JsonObject, window).get("page") != page:
        return None
    return len(cast(list[object], regions))


def _region_diff(
    base: ArtifactObject,
    base_payload: RegionPayload,
    target: ArtifactObject,
    target_payload: RegionPayload,
    hops: list[PatchHop] | None,
) -> TiffRegionDiffResponse:
    """Diff two loaded artifacts, composing the lineage between them when known."""
    metadata = target.metadata
    if hops is not None:
        composed = compose_patch_metadata(
            hops, base_artifact_id=base.id, base_total=len(base_payload.regions)
        )
        metadata = {} if composed is None else composed
    return compute_region_diff(
        base_payload,
        target_payload,
        base_artifact_id=base.id,
        target_artifact_id=target.id,
        base_artifact_type=base.artifact_type,
        target_artifact_type=target.artifact_type,
        target_metadata=metadata,
    )


def _parse_uuid(value: object) -> UUID | None:
    if not isinstance(value, str):
        return None
    try:
        return UUID(value)
    except ValueError:
        return None


def _region_payload(artifact: ArtifactObject) -> RegionPayload:
    key = ArtifactTypeKey(artifact.artifact_type, artifact.schema_version)
    payload_type = _PAYLOAD_TYPES.get(key)
    if payload_type is None:
        raise InvalidRegionRequestError(
            f"{key.id}@{key.schema_version} holds no TIFF text regions"
        )
    try:
        return payload_type.model_validate(artifact.inline_payload)
    except ValidationError as exc:
        raise InvalidRegionRequestError(
            f"Artifact {artifact.id} has an invalid region payload"
        ) from exc


def _region_bboxes(regions: Sequence[TextRegion]) -> list[BBox]:
    return [polygon_bbox(region.polygon) for region in regions]


def _serialized(payload: RegionPayload) -> tuple[JsonObject, int]:
    """The payload as stored JSON, and its size in bytes."""
    # ``reading`` is required even when null, so nothing may be left out here.
    content = cast(JsonObject, payload.model_dump(mode="json"))
    return content, encode_inline_payload(content).byte_size


def _check_inspection(
    request: InspectTiffRegionsRequest,
    *,
    region_count: int,
    has_raster: bool,
    allow_overview: bool,
) -> None:
    """Refuse what can be refused without knowing the page size."""
    if request.use_preprocessed_raster and not has_raster:
        raise InvalidRegionRequestError("The artifact has no preprocessed raster")
    for name, indices in (
        ("focus_region_indices", request.focus_region_indices or []),
        ("highlight_indices", request.highlight_indices),
    ):
        for index in indices:
            if index >= region_count:
                raise InvalidRegionRequestError(
                    f"{name}: there is no region {index}; "
                    f"the artifact has {region_count} regions"
                )
    if request.width is None or request.height is None or allow_overview:
        return
    pixels = request.width * request.height
    if pixels > MAX_REGION_PIXELS:
        raise RegionLimitExceededError(
            f"A crop holds at most {MAX_REGION_PIXELS} pixels (for example "
            f"1000 x 1000); this one holds {pixels}. Ask for a smaller rectangle."
        )


def _explicit_rectangle(
    request: InspectTiffRegionsRequest, info: SourceInfoResponse
) -> SourceRegionResponse | None:
    x, y, width, height = request.x, request.y, request.width, request.height
    if x is None or y is None or width is None or height is None:
        return None
    if x + width > info.width or y + height > info.height:
        raise InvalidRegionRequestError(
            f"Crop x={x} y={y} width={width} height={height} is outside the page, "
            f"which is {info.width} x {info.height} pixels"
        )
    return SourceRegionResponse(x=x, y=y, width=width, height=height)


def _rectangle(
    request: InspectTiffRegionsRequest,
    info: SourceInfoResponse,
    bboxes: Sequence[BBox],
    *,
    default: SourceRegionResponse,
) -> SourceRegionResponse:
    explicit = _explicit_rectangle(request, info)
    if explicit is not None:
        return explicit
    if request.focus_region_indices is None:
        return default
    focused = [bboxes[index] for index in request.focus_region_indices]
    padding = request.focus_padding_px
    return _on_page(
        floor(min(bbox[0] for bbox in focused) - padding),
        floor(min(bbox[1] for bbox in focused) - padding),
        ceil(max(bbox[2] for bbox in focused) + padding),
        ceil(max(bbox[3] for bbox in focused) + padding),
        info,
    )


def _on_page(
    left: int, top: int, right: int, bottom: int, info: SourceInfoResponse
) -> SourceRegionResponse:
    """The part of a rectangle on the page, at least one pixel wide and high."""
    x = min(max(0, left), info.width - 1)
    y = min(max(0, top), info.height - 1)
    return SourceRegionResponse(
        x=x,
        y=y,
        width=max(1, min(right, info.width) - x),
        height=max(1, min(bottom, info.height) - y),
    )


def _crop(rectangle: SourceRegionResponse, size: tuple[int, int]) -> TiffRegionCrop:
    output_width, output_height = size
    return TiffRegionCrop(
        x=rectangle.x,
        y=rectangle.y,
        width=rectangle.width,
        height=rectangle.height,
        output_width=output_width,
        output_height=output_height,
        # The longer side carries the least rounding.
        scale=max(output_width, output_height) / max(rectangle.width, rectangle.height),
    )


def _cut_overview(
    png: bytes,
    info: SourceInfoResponse,
    rectangle: SourceRegionResponse,
    max_edge: int,
) -> _Picture:
    """Cut a rectangle out of a whole-page picture, at the size a native read has.

    That usually enlarges the overview. It adds no detail, but outlines and labels
    stay legible on a small part of a large page.
    """
    scale = min(1.0, max_edge / max(rectangle.width, rectangle.height))
    size = (
        max(1, round(rectangle.width * scale)),
        max(1, round(rectangle.height * scale)),
    )
    with Image.open(BytesIO(png)) as overview:
        # A fractional box keeps the cut aligned with the native rectangle.
        x_scale = overview.width / info.width
        y_scale = overview.height / info.height
        cut = overview.resize(
            size,
            Image.Resampling.LANCZOS,
            box=(
                rectangle.x * x_scale,
                rectangle.y * y_scale,
                min(overview.width, (rectangle.x + rectangle.width) * x_scale),
                min(overview.height, (rectangle.y + rectangle.height) * y_scale),
            ),
        )
    buffer = BytesIO()
    cut.save(buffer, format="PNG")
    return _Picture(buffer.getvalue(), _crop(rectangle, size), "overview")


def _visible_regions(
    regions: Sequence[TextRegion],
    bboxes: Sequence[BBox],
    rectangle: SourceRegionResponse,
    *,
    prefer: Collection[int],
) -> tuple[list[VisibleTiffRegion], bool]:
    """Regions in the rectangle by index, and whether the limit cut the list.

    When it does, ``prefer`` stays: those are the regions the caller asked about.
    """
    clipped_by_index: dict[int, bool] = {}
    for index, bbox in enumerate(bboxes):
        intersects, clipped = region_intersects_crop(
            bbox, rectangle.x, rectangle.y, rectangle.width, rectangle.height
        )
        if intersects:
            clipped_by_index[index] = clipped
    ranked = sorted(clipped_by_index, key=lambda index: (index not in prefer, index))
    visible: list[VisibleTiffRegion] = []
    for index in sorted(ranked[:MAX_VISIBLE_REGIONS]):
        region = regions[index]
        reading = region.reading if isinstance(region, TiffRecognizedRegion) else None
        visible.append(
            VisibleTiffRegion(
                index=index,
                bbox=bboxes[index],
                polygon=region.polygon,
                centerline=region.centerline,
                text=region.text,
                score=region.score,
                reading_text=reading.text if reading else None,
                reading_confidence=reading.confidence if reading else None,
                reading_model=reading.model if reading else None,
                clipped=clipped_by_index[index],
            )
        )
    return visible, len(ranked) > MAX_VISIBLE_REGIONS


def _preview_request(
    crop: InspectTiffRegionsRequest, summary: PatchSummary
) -> InspectTiffRegionsRequest:
    """Highlight what changed, and look at it when the caller chose no crop."""
    changed = [*summary.added_indices, *summary.modified_indices]
    highlights = list(dict.fromkeys([*crop.highlight_indices, *changed]))
    update: dict[str, object] = {"highlight_indices": highlights[:_MAX_HIGHLIGHTS]}
    if crop.x is None and crop.focus_region_indices is None and changed:
        update["focus_region_indices"] = changed[:_MAX_FOCUS_REGIONS]
    return crop.model_copy(update=update)


__all__ = [
    "MAX_LINEAGE_HOPS",
    "MAX_PATCHED_PAYLOAD_BYTES",
    "MAX_VISIBLE_REGIONS",
    "ArtifactRegionService",
]
