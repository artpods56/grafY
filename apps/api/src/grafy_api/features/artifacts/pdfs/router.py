from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Header, Path
from fastapi.responses import Response

from grafy_api.features.artifacts.dependencies import ArtifactPdfDependency
from grafy_api.features.artifacts.http import ViewArtifacts, image_response
from grafy_api.features.artifacts.pdfs.contracts import PdfInfoResponse

router = APIRouter(
    prefix="/workspaces/{workspace_id}/artifacts/{artifact_id}/pdf",
    tags=["workbench"],
    responses={
        304: {"description": "Preview has not changed"},
        401: {"description": "Authentication required"},
        403: {"description": "View artifacts capability required"},
        404: {"description": "Artifact or page not found"},
        413: {"description": "Source exceeds PDF preview limits"},
        415: {"description": "Artifact is not a PDF"},
        422: {"description": "Unreadable PDF or no stored source"},
    },
)
Conditional = Annotated[str | None, Header(alias="If-None-Match")]


@router.get("/info", response_model=PdfInfoResponse)
async def pdf_info(
    artifact_id: UUID,
    service: ArtifactPdfDependency,
    access: ViewArtifacts,
    if_none_match: Conditional = None,
) -> Response:
    return await image_response(
        service.info(
            access.workspace_id,
            artifact_id,
            if_none_match=if_none_match,
        )
    )


@router.get(
    "/pages/{page}",
    response_class=Response,
    responses={200: {"content": {"image/png": {}}}},
)
async def pdf_page(
    artifact_id: UUID,
    page: Annotated[int, Path(ge=0, le=1023)],
    service: ArtifactPdfDependency,
    access: ViewArtifacts,
    if_none_match: Conditional = None,
) -> Response:
    return await image_response(
        service.page(
            access.workspace_id,
            artifact_id,
            page=page,
            if_none_match=if_none_match,
        )
    )
