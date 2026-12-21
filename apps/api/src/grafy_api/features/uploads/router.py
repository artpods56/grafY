import asyncio
from datetime import UTC, datetime
from tempfile import SpooledTemporaryFile
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Request, Response
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability

from grafy_api.features.uploads.dependencies import (
    UploadConfigDependency,
    UploadDependency,
)
from grafy_api.features.uploads.errors import (
    UploadInvalidContentLengthError,
    UploadReceiveTimeoutError,
    UploadTooLargeError,
    UploadTransportUnsupportedError,
)
from grafy_api.features.uploads.schemas import (
    CreateUploadRequest,
    ImageUploadItemResponse,
    UploadTargetResponse,
    upload_target_response,
)
from grafy_api.shared.auth_dependencies import (
    require_workspace_capability_dependency,
)

router = APIRouter(prefix="/workspaces/{workspace_id}", tags=["workbench"])

EditProject = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.EDIT_PROJECT),
]

_STREAM_BUFFER_BYTES = 8 * 1024 * 1024


def _parse_content_length(raw: str | None) -> int | None:
    if raw is None:
        return None
    try:
        return int(raw)
    except ValueError as exc:
        raise UploadInvalidContentLengthError(
            "Content-Length must be an integer"
        ) from exc


async def _buffer_upload_stream(
    request: Request,
    *,
    buffer: SpooledTemporaryFile[bytes],
    max_upload_bytes: int,
    receive_seconds: float,
) -> None:
    byte_count = 0
    try:
        # The target lifetime bounds when a PUT may start, so this window alone keeps a
        # client that stopped sending from holding the request open indefinitely.
        async with asyncio.timeout(receive_seconds):
            async for chunk in request.stream():
                byte_count += len(chunk)
                if byte_count > max_upload_bytes:
                    raise UploadTooLargeError(
                        f"Upload exceeds the upload limit of {max_upload_bytes} bytes"
                    )
                _ = buffer.write(chunk)
    except TimeoutError as exc:
        raise UploadReceiveTimeoutError(
            f"Upload body did not arrive within {receive_seconds:.0f} seconds"
        ) from exc


@router.post(
    "/uploads",
    response_model=UploadTargetResponse,
    status_code=201,
)
async def create_upload(
    workspace_id: UUID,
    request: CreateUploadRequest,
    service: UploadDependency,
    access: EditProject,
) -> UploadTargetResponse:
    if request.byte_size > service.max_upload_bytes:
        raise UploadTooLargeError(
            f"Upload {request.filename!r} exceeds the upload limit of "
            f"{service.max_upload_bytes} bytes"
        )
    target = await service.create_upload(
        workspace_id=workspace_id,
        created_by_user_id=access.actor.user_id,
        filename=request.filename,
        byte_size=request.byte_size,
        content_type=request.content_type,
    )
    return upload_target_response(target)


@router.put(
    "/uploads/{upload_id}/content",
    status_code=204,
    response_class=Response,
)
async def receive_upload_content(
    workspace_id: UUID,
    upload_id: UUID,
    request: Request,
    service: UploadDependency,
    upload_limits: UploadConfigDependency,
    access: EditProject,
) -> Response:
    del access
    started_at = datetime.now(UTC)
    if not service.accepts_direct_upload:
        raise UploadTransportUnsupportedError(
            "Upload content is accepted only through signed URLs"
        )

    declared = _parse_content_length(request.headers.get("content-length"))
    if declared is not None and declared > upload_limits.max_upload_bytes:
        raise UploadTooLargeError(
            f"Upload exceeds the upload limit of {upload_limits.max_upload_bytes} bytes"
        )

    await service.require_receivable(workspace_id=workspace_id, upload_id=upload_id)

    buffer = SpooledTemporaryFile(max_size=_STREAM_BUFFER_BYTES)
    receive_seconds = upload_limits.upload_receive_timeout.total_seconds()
    try:
        await _buffer_upload_stream(
            request,
            buffer=buffer,
            max_upload_bytes=upload_limits.max_upload_bytes,
            receive_seconds=receive_seconds,
        )
        _ = buffer.seek(0)
        await service.receive_content(
            workspace_id=workspace_id,
            upload_id=upload_id,
            stream=buffer,
            started_at=started_at,
        )
    finally:
        buffer.close()
    return Response(status_code=204)


@router.post(
    "/uploads/{upload_id}/complete",
    response_model=ImageUploadItemResponse,
    response_model_exclude_none=True,
)
async def complete_upload(
    workspace_id: UUID,
    upload_id: UUID,
    service: UploadDependency,
    access: EditProject,
) -> ImageUploadItemResponse:
    del access
    result = await service.complete_upload(
        workspace_id=workspace_id,
        upload_id=upload_id,
    )
    return ImageUploadItemResponse.from_result(result)


__all__ = ["router"]
