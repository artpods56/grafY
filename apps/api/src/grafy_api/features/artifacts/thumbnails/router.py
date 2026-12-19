from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response

from grafy_api.features.artifacts.dependencies import ArtifactThumbnailDependency
from grafy_api.features.artifacts.http import (
    Conditional,
    Page,
    ViewArtifacts,
    image_response,
)
from grafy_api.features.artifacts.thumbnails.contracts import THUMBNAIL_EDGES

router = APIRouter(
    prefix="/workspaces/{workspace_id}/artifacts/{artifact_id}",
    tags=["workbench"],
    responses={
        304: {"description": "Thumbnail has not changed"},
        401: {"description": "Authentication required"},
        403: {"description": "View artifacts capability required"},
        404: {"description": "Artifact or page not found"},
        413: {"description": "Source exceeds thumbnail limits"},
        415: {"description": "Artifact is not a supported image or PDF"},
        422: {
            "description": "Invalid parameters, unreadable source or no stored source"
        },
        501: {"description": "TIFF rendering is disabled"},
        502: {"description": "Invalid response from the tiler"},
        503: {"description": "Tiler unavailable or busy; retry later"},
    },
)


@router.get(
    "/thumbnail",
    response_class=Response,
    responses={200: {"content": {"image/webp": {}, "image/png": {}, "image/jpeg": {}}}},
)
async def artifact_thumbnail(
    artifact_id: UUID,
    service: ArtifactThumbnailDependency,
    access: ViewArtifacts,
    page: Page = 0,
    edge: Annotated[
        int, Query(json_schema_extra={"enum": list(THUMBNAIL_EDGES)})
    ] = 256,
    if_none_match: Conditional = None,
) -> Response:
    if edge not in THUMBNAIL_EDGES:
        raise HTTPException(
            422,
            "Thumbnail edge must be " + ", ".join(map(str, THUMBNAIL_EDGES)),
        )
    return await image_response(
        service.thumbnail(
            access.workspace_id,
            artifact_id,
            edge=edge,
            page=page,
            if_none_match=if_none_match,
        )
    )
