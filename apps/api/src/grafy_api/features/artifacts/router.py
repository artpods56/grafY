from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Header, HTTPException, Query
from fastapi.responses import Response, StreamingResponse

from grafy_api.features.artifacts.authoring import InvalidArtifactPayloadError
from grafy_api.features.artifacts.dependencies import (
    ArtifactAuthoringDependency,
    ArtifactContentDependency,
)
from grafy_api.features.artifacts.errors import (
    ArtifactResponseTooLargeError,
)
from grafy_api.features.artifacts.geo.router import router as geo_router
from grafy_api.features.artifacts.http import EditProject, ViewArtifacts
from grafy_api.features.artifacts.images.service import matches_current_etag
from grafy_api.features.artifacts.lineage.router import router as lineage_router
from grafy_api.features.artifacts.schemas import (
    CreateArtifactRequest,
    CreateArtifactResponse,
    WorkbenchErrorResponse,
)
from grafy_api.features.artifacts.tables.router import router as tables_router
from grafy_api.shared.failures import (
    ArtifactContentUnavailableError,
    WorkbenchOperationError,
)

router = APIRouter(prefix="/workspaces/{workspace_id}", tags=["workbench"])


@router.post(
    "/artifacts",
    status_code=201,
    response_model=CreateArtifactResponse,
    responses={404: {"description": "Referenced artifact not found"}},
)
async def create_artifact(
    body: CreateArtifactRequest,
    service: ArtifactAuthoringDependency,
    access: EditProject,
) -> CreateArtifactResponse:
    try:
        artifact, created_at = await service.create(
            access.workspace_id,
            artifact_type=body.artifact_type,
            schema_version=body.schema_version,
            payload=body.payload,
            derived_from_artifact_id=body.derived_from_artifact_id,
            title=body.title,
            author_id=access.actor.user_id,
            authored_by=(
                "agent" if access.actor.credential_workspace_id is not None else "user"
            ),
        )
    except InvalidArtifactPayloadError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return CreateArtifactResponse(
        artifact_id=artifact.id,
        artifact_type=artifact.artifact_type,
        schema_version=artifact.schema_version,
        content_hash=artifact.sha256,
        derived_from_artifact_id=body.derived_from_artifact_id,
        created_at=created_at,
    )


router.include_router(lineage_router)
router.include_router(geo_router)
router.include_router(tables_router)


@router.get(
    "/artifacts/{artifact_id}/content",
    responses={
        304: {"description": "Content has not changed"},
        404: {"model": WorkbenchErrorResponse, "description": "Artifact not found"},
        413: {"model": WorkbenchErrorResponse, "description": "Response too large"},
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact content is unavailable",
        },
    },
)
async def get_artifact_content(
    artifact_id: UUID,
    service: ArtifactContentDependency,
    access: ViewArtifacts,
    if_none_match: Annotated[str | None, Header(alias="If-None-Match")] = None,
) -> Response:
    artifact = await service.get(access.workspace_id, artifact_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    headers: dict[str, str] = {}
    etag = service.content_etag(artifact)
    if etag is not None:
        # An inline editor can rewrite the stored bytes under the same id, so
        # the browser revalidates every time instead of trusting a max-age.
        headers["ETag"] = etag
        headers["Cache-Control"] = "private, no-cache"
        if matches_current_etag(if_none_match, etag):
            return Response(status_code=304, headers=headers)
    try:
        content = await service.open_content(artifact)
    except ArtifactResponseTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    download_name = artifact.metadata.get("download_name")
    if isinstance(download_name, str) and download_name != "":
        headers["Content-Disposition"] = f'attachment; filename="{download_name}"'
    if content.content_length is not None:
        headers["Content-Length"] = str(content.content_length)
    return StreamingResponse(
        content=content.chunks(),
        media_type=artifact.content_type,
        headers=headers,
    )


@router.get(
    "/artifacts/{artifact_id}/download",
    responses={
        400: {"model": WorkbenchErrorResponse, "description": "Unsupported format"},
        404: {"model": WorkbenchErrorResponse, "description": "Artifact not found"},
        413: {"model": WorkbenchErrorResponse, "description": "Response too large"},
        500: {
            "model": WorkbenchErrorResponse,
            "description": "Artifact content is unavailable",
        },
    },
)
async def get_artifact_download(
    artifact_id: UUID,
    service: ArtifactContentDependency,
    access: ViewArtifacts,
    format: Annotated[
        str,
        Query(min_length=1, max_length=32, pattern=r"^[a-z0-9_.-]+$"),
    ] = "json",
) -> StreamingResponse:
    artifact = await service.get(access.workspace_id, artifact_id)
    if artifact is None:
        raise HTTPException(status_code=404, detail="Artifact not found")
    try:
        content, content_type = await service.load_download(artifact, format)
    except ArtifactContentUnavailableError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except ArtifactResponseTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except WorkbenchOperationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    # Deterministic, unique, safe filename: never user-supplied metadata (which
    # may contain path separators). Prefer the format's declared filename
    # suffixed with the short artifact id, falling back to an id-suffixed slug.
    declared = next(
        (
            entry.filename
            for entry in service.export_formats(artifact)
            if entry.format == format
        ),
        None,
    )
    stem = declared.rsplit(".", 1)[0] if declared else format
    filename = f"{stem}-{artifact.id.hex[:8]}"
    if declared and "." in declared:
        filename = f"{filename}.{declared.rsplit('.', 1)[1]}"
    headers = {"Content-Disposition": f'attachment; filename="{filename}"'}
    if content.content_length is not None:
        headers["Content-Length"] = str(content.content_length)
    return StreamingResponse(
        content=content.chunks(),
        media_type=content_type,
        headers=headers,
    )


__all__ = ["router"]
