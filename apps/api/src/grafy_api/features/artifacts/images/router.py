from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Path, Query
from fastapi.responses import Response

from grafy_api.features.artifacts.dependencies import ArtifactImageDependency
from grafy_api.features.artifacts.http import (
    Conditional,
    Page,
    ViewArtifacts,
    image_response,
)
from grafy_api.ports.tiler import ImageInfoResponse

router = APIRouter(
    prefix="/workspaces/{workspace_id}/artifacts/{artifact_id}/image",
    tags=["workbench"],
    responses={
        304: {"description": "Image has not changed"},
        401: {"description": "Authentication required"},
        403: {"description": "View artifacts capability required"},
        404: {"description": "Artifact, page or tile not found"},
        409: {"description": "Stored source does not match the artifact"},
        413: {"description": "Source exceeds rendering limits"},
        415: {"description": "Artifact is not a TIFF"},
        422: {"description": "Invalid parameters or unreadable TIFF"},
        501: {"description": "TIFF rendering is disabled"},
        502: {"description": "Invalid response from the tiler"},
        503: {"description": "Tiler unavailable or busy; retry later"},
    },
)


@router.get("/info", response_model=ImageInfoResponse)
async def image_info(
    artifact_id: UUID,
    service: ArtifactImageDependency,
    access: ViewArtifacts,
    page: Page = 0,
    if_none_match: Conditional = None,
) -> Response:
    return await image_response(
        service.info(
            access.workspace_id,
            artifact_id,
            page=page,
            if_none_match=if_none_match,
        )
    )


@router.get(
    "/tiles/{z}/{x}/{y}.{extension}",
    response_class=Response,
    responses={200: {"content": {"image/png": {}, "image/jpeg": {}}}},
)
async def image_tile(
    artifact_id: UUID,
    z: Annotated[int, Path(ge=0, le=31)],
    x: Annotated[int, Path(ge=0)],
    y: Annotated[int, Path(ge=0)],
    extension: Literal["png", "jpg"],
    service: ArtifactImageDependency,
    access: ViewArtifacts,
    page: Page = 0,
    if_none_match: Conditional = None,
) -> Response:
    return await image_response(
        service.tile(
            access.workspace_id,
            artifact_id,
            z=z,
            x=x,
            y=y,
            extension=extension,
            page=page,
            if_none_match=if_none_match,
        )
    )


@router.get(
    "/thumbnail",
    response_class=Response,
    responses={200: {"content": {"image/png": {}, "image/jpeg": {}}}},
)
async def image_thumbnail(
    artifact_id: UUID,
    service: ArtifactImageDependency,
    access: ViewArtifacts,
    page: Page = 0,
    edge: Annotated[
        int, Query(json_schema_extra={"enum": [128, 256, 512, 1024]})
    ] = 256,
    if_none_match: Conditional = None,
) -> Response:
    if edge not in {128, 256, 512, 1024}:
        raise HTTPException(422, "Thumbnail edge must be 128, 256, 512 or 1024")
    return await image_response(
        service.thumbnail(
            access.workspace_id,
            artifact_id,
            edge=edge,
            page=page,
            if_none_match=if_none_match,
        )
    )
