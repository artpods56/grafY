"""Inspect the text regions of a TIFF page, and derive a patched copy of them."""

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Path, Query

from grafy_api.features.artifacts.dependencies import ArtifactRegionDependency
from grafy_api.features.artifacts.http import EditProject, ViewArtifacts
from grafy_api.features.artifacts.regions.contracts import (
    InspectTiffRegionsRequest,
    InspectTiffRegionsResponse,
    PatchTiffRegionsRequest,
    PatchTiffRegionsResponse,
    TiffRegionDiffResponse,
)

router = APIRouter(
    prefix="/workspaces/{workspace_id}/artifacts/{artifact_id}/regions",
    tags=["workbench"],
    responses={
        401: {"description": "Authentication required"},
        404: {"description": "Artifact, source image or page not found"},
        413: {"description": "Crop or patched regions exceed the size limit"},
        415: {"description": "The regions' source is not a supported image"},
        422: {
            "description": "Not a TIFF text region artifact, or the regions, "
            "operations or crop asked for do not fit it"
        },
        501: {"description": "TIFF rendering is disabled"},
        502: {"description": "Invalid response from the tiler"},
        503: {"description": "Tiler unavailable or busy; retry later"},
    },
)

ArtifactId = Annotated[
    UUID, Path(description="An ocr.tiff_text_regions or ocr.tiff_recognized_text")
]


@router.post(
    "/inspect",
    response_model=InspectTiffRegionsResponse,
    responses={403: {"description": "View artifacts capability required"}},
)
async def inspect_tiff_regions(
    artifact_id: ArtifactId,
    body: InspectTiffRegionsRequest,
    service: ArtifactRegionDependency,
    access: ViewArtifacts,
) -> InspectTiffRegionsResponse:
    return await service.inspect(access, artifact_id, body)


@router.post(
    "/patch",
    status_code=201,
    response_model=PatchTiffRegionsResponse,
    responses={
        403: {"description": "Edit project and view artifacts capabilities required"},
        409: {"description": "The artifact's content hash is not the expected one"},
    },
)
async def patch_tiff_regions(
    artifact_id: ArtifactId,
    body: PatchTiffRegionsRequest,
    service: ArtifactRegionDependency,
    access: EditProject,
    artifacts_access: ViewArtifacts,
) -> PatchTiffRegionsResponse:
    del artifacts_access
    return await service.patch(
        access,
        artifact_id,
        body,
        authored_by=(
            "agent" if access.actor.credential_workspace_id is not None else "user"
        ),
    )


@router.get(
    "/diff",
    response_model=TiffRegionDiffResponse,
    responses={
        403: {"description": "View artifacts capability required"},
        404: {"description": "Artifact not found"},
        413: {"description": "Too many region pairs to match"},
        422: {
            "description": "Not a TIFF text region artifact, no baseline found, "
            "or the two artifacts do not share source and page"
        },
    },
)
async def diff_tiff_regions(
    artifact_id: ArtifactId,
    service: ArtifactRegionDependency,
    access: ViewArtifacts,
    against: Annotated[UUID | None, Query()] = None,
    baseline: Annotated[Literal["parent", "origin"], Query()] = "parent",
) -> TiffRegionDiffResponse:
    return await service.diff(access, artifact_id, against=against, baseline=baseline)
