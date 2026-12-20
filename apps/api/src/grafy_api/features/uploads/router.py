import asyncio
from datetime import UTC, datetime
from tempfile import SpooledTemporaryFile
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability

from grafy_api.features.uploads.errors import (
    FileFormatMismatchError,
    UploadExpiredError,
    UploadNotFoundError,
    UploadTooLargeError,
    UploadTransportUnsupportedError,
)
from grafy_api.shared.auth_dependencies import (
    require_workspace_capability_dependency,
)
from grafy_api.shared.failures import WorkbenchOperationError

from grafy_api.features.uploads.dependencies import (
    UploadConfigDependency,
    UploadDependency,
)
from grafy_api.features.uploads.schemas import (
    CreateUploadRequest,
    ImageUploadItemResponse,
    UploadTargetResponse,
    upload_target_response,
)

router = APIRouter(prefix="/workspaces/{workspace_id}", tags=["workbench"])

EditProject = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.EDIT_PROJECT),
]

_STREAM_BUFFER_BYTES = 8 * 1024 * 1024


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
    try:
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
    except UploadTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except WorkbenchOperationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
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
        raise HTTPException(
            status_code=404,
            detail="Upload content is accepted only through signed URLs",
        )

    content_length = request.headers.get("content-length")
    if content_length is not None:
        try:
            declared = int(content_length)
        except ValueError as exc:
            raise HTTPException(
                status_code=400, detail="Content-Length must be an integer"
            ) from exc
        if declared > upload_limits.max_upload_bytes:
            raise UploadTooLargeError(
                f"Upload exceeds the upload limit of {upload_limits.max_upload_bytes} bytes"
            )

    try:
        await service.require_receivable(workspace_id=workspace_id, upload_id=upload_id)
    except UploadNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except UploadExpiredError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except WorkbenchOperationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    buffer = SpooledTemporaryFile(max_size=_STREAM_BUFFER_BYTES)
    byte_count = 0
    receive_seconds = upload_limits.upload_receive_timeout.total_seconds()
    try:
        # The target lifetime bounds when a PUT may start, so this window alone keeps a
        # client that stopped sending from holding the request open indefinitely.
        async with asyncio.timeout(receive_seconds):
            async for chunk in request.stream():
                byte_count += len(chunk)
                if byte_count > upload_limits.max_upload_bytes:
                    raise HTTPException(
                        status_code=413,
                        detail=(
                            "Upload exceeds the upload limit of "
                            f"{upload_limits.max_upload_bytes} bytes"
                        ),
                    )
                _ = buffer.write(chunk)
        _ = buffer.seek(0)
        try:
            await service.receive_content(
                workspace_id=workspace_id,
                upload_id=upload_id,
                stream=buffer,
                started_at=started_at,
            )
        except UploadTooLargeError as exc:
            raise HTTPException(status_code=413, detail=str(exc)) from exc
        except UploadNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except UploadExpiredError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except UploadTransportUnsupportedError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except WorkbenchOperationError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
    except TimeoutError as exc:
        raise HTTPException(
            status_code=408,
            detail=(f"Upload body did not arrive within {receive_seconds:.0f} seconds"),
        ) from exc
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
    try:
        result = await service.complete_upload(
            workspace_id=workspace_id,
            upload_id=upload_id,
        )
    except FileFormatMismatchError as exc:
        raise HTTPException(
            status_code=422,
            detail={"code": "file_format_mismatch", "message": str(exc)},
        ) from exc
    except UploadTooLargeError as exc:
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    except UploadNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except WorkbenchOperationError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return ImageUploadItemResponse.from_result(result)


__all__ = ["router"]
