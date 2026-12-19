"""Source views over REST: a bounded picture or an exact pixel crop of a page.

The MCP vision tools call these routes through ``grafy_client`` like any other
client, so the capability check, the Workspace scoping and the limits live here
once. The picture is a PNG body; what it shows travels in ``X-Grafy-Source-View``
(JSON, a ``SourceViewResponse``).
"""

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query
from fastapi.responses import Response

from grafy_api.features.artifacts.dependencies import ArtifactSourceViewDependency
from grafy_api.features.artifacts.http import Page, ViewArtifacts
from grafy_api.features.artifacts.images.service import IMAGE_CACHE_CONTROL
from grafy_api.features.artifacts.source.contracts import (
    SourceInfoResponse,
    SourceRegionResponse,
)
from grafy_api.features.artifacts.source.service import (
    MAX_OUTPUT_EDGE,
    MIN_OUTPUT_EDGE,
    SourceView,
)
from grafy_api.ports.tiler import ImageProxyError

SOURCE_VIEW_HEADER = "X-Grafy-Source-View"

router = APIRouter(
    prefix="/workspaces/{workspace_id}/artifacts/{artifact_id}/source",
    tags=["workbench"],
    responses={
        401: {"description": "Authentication required"},
        403: {"description": "View artifacts capability required"},
        404: {"description": "Artifact or page not found"},
        409: {"description": "Stored source does not match the artifact"},
        413: {"description": "Source or region exceeds source view limits"},
        415: {"description": "Artifact is not a supported image or PDF"},
        422: {
            "description": "Invalid parameters, region outside the page, "
            "unreadable source or no stored source"
        },
        501: {"description": "TIFF rendering is disabled"},
        502: {"description": "Invalid response from the tiler"},
        503: {"description": "Tiler unavailable or busy; retry later"},
    },
)
MaxEdge = Annotated[
    int,
    Query(
        ge=MIN_OUTPUT_EDGE,
        le=MAX_OUTPUT_EDGE,
        description="Longest side of the returned picture; it is never enlarged",
    ),
]
PNG_RESPONSES: dict[int | str, dict[str, Any]] = {
    200: {
        "description": "A PNG; the header describes the pixels it shows",
        "content": {"image/png": {}},
        "headers": {
            SOURCE_VIEW_HEADER: {
                "description": "JSON: the page's pixel space, the source region, "
                "the output size and scale, and any TIFF georeference",
                "schema": {"type": "string"},
            }
        },
    }
}


def png_response(view: SourceView) -> Response:
    return Response(
        view.png,
        media_type="image/png",
        headers={
            SOURCE_VIEW_HEADER: view.meta.model_dump_json(ensure_ascii=True),
            "Cache-Control": IMAGE_CACHE_CONTROL,
        },
    )


def http_error(exc: ImageProxyError) -> HTTPException:
    return HTTPException(
        exc.status,
        str(exc),
        headers={"Retry-After": exc.retry_after} if exc.retry_after else None,
    )


@router.get("/info", response_model=SourceInfoResponse)
async def source_info(
    artifact_id: UUID,
    service: ArtifactSourceViewDependency,
    access: ViewArtifacts,
    page: Page = 0,
) -> SourceInfoResponse:
    try:
        return await service.info(access, artifact_id, page=page)
    except ImageProxyError as exc:
        raise http_error(exc) from exc


@router.get("/view", response_class=Response, responses=PNG_RESPONSES)
async def source_view(
    artifact_id: UUID,
    service: ArtifactSourceViewDependency,
    access: ViewArtifacts,
    page: Page = 0,
    max_edge: MaxEdge = MAX_OUTPUT_EDGE,
) -> Response:
    try:
        view = await service.overview(access, artifact_id, page=page, max_edge=max_edge)
    except ImageProxyError as exc:
        raise http_error(exc) from exc
    return png_response(view)


@router.get("/region", response_class=Response, responses=PNG_RESPONSES)
async def source_region(
    artifact_id: UUID,
    service: ArtifactSourceViewDependency,
    access: ViewArtifacts,
    x: Annotated[int, Query(ge=0)],
    y: Annotated[int, Query(ge=0)],
    width: Annotated[int, Query(ge=1)],
    height: Annotated[int, Query(ge=1)],
    page: Page = 0,
    max_edge: MaxEdge = MAX_OUTPUT_EDGE,
) -> Response:
    try:
        view = await service.region(
            access,
            artifact_id,
            page=page,
            region=SourceRegionResponse(x=x, y=y, width=width, height=height),
            max_edge=max_edge,
        )
    except ImageProxyError as exc:
        raise http_error(exc) from exc
    return png_response(view)
