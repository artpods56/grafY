"""Project checkpoint and restore HTTP handlers."""

import logging
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Path, Request
from grafy_core.domain.errors import (
    CollaborationHeadConflictError,
    CollaborationUncheckpointedError,
    MissingProjectHeadError,
    NotFoundError,
    ProjectCheckpointConflictError,
)

from grafy_api.realtime.publish import publish_epoch_reset, rederive_instances
from grafy_api.shared.app_state import get_resources

from grafy_api.features.projects.contracts import ProjectHeadResponse
from grafy_api.features.projects.dependencies import (
    CheckpointProjectAccess,
    CollaborationDependency,
    EditProjectAccess,
    ProjectDependency,
    ViewProjectAccess,
)
from grafy_api.features.projects.document_schemas import (
    CheckpointProjectRequest,
    CheckpointProjectResponse,
    ProjectCheckpointListResponse,
    ProjectCheckpointResponse,
)

logger = logging.getLogger(__name__)

# The parent in router.py supplies the original prefix and tags.
router = APIRouter()


@router.post(
    "/{project_id}/checkpoints",
    response_model=CheckpointProjectResponse,
)
async def checkpoint_project(
    project_id: UUID,
    request: CheckpointProjectRequest,
    http_request: Request,
    collaboration: CollaborationDependency,
    access: CheckpointProjectAccess,
) -> CheckpointProjectResponse:
    try:
        outcome = await collaboration.checkpoint(
            actor=access.actor,
            workspace_id=access.workspace_id,
            project_id=project_id,
            expected_sequence=request.expected_sequence,
            expected_room_epoch=request.expected_room_epoch,
        )
    except (NotFoundError, MissingProjectHeadError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (
        CollaborationHeadConflictError,
        ProjectCheckpointConflictError,
    ) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    resources = get_resources(http_request.app)
    resources.auto_checkpointer.note_checkpointed(outcome.head)
    if outcome.advanced:
        try:
            await resources.project_room_hub.publish_checkpointed(outcome.head)
        except Exception:
            logger.exception(
                "project_http_checkpoint_publish_failed workspace_id=%s project_id=%s",
                access.workspace_id,
                project_id,
            )
    return CheckpointProjectResponse(
        head=ProjectHeadResponse.from_head(outcome.head),
        checkpoint_revision=outcome.revision,
    )


@router.get(
    "/{project_id}/checkpoints",
    response_model=ProjectCheckpointListResponse,
)
async def list_project_checkpoints(
    project_id: UUID,
    service: ProjectDependency,
    access: ViewProjectAccess,
) -> ProjectCheckpointListResponse:
    try:
        checkpoints = await service.list_checkpoints(
            workspace_id=access.workspace_id,
            project_id=project_id,
        )
    except NotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return ProjectCheckpointListResponse.from_checkpoints(checkpoints)


@router.get(
    "/{project_id}/checkpoints/{revision}",
    response_model=ProjectCheckpointResponse,
)
async def get_project_checkpoint(
    project_id: UUID,
    revision: Annotated[int, Path(ge=1)],
    service: ProjectDependency,
    access: ViewProjectAccess,
) -> ProjectCheckpointResponse:
    try:
        checkpoint = await service.get_checkpoint(
            workspace_id=access.workspace_id,
            project_id=project_id,
            revision=revision,
        )
    except NotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return ProjectCheckpointResponse.from_checkpoint(checkpoint)


# Both capabilities are required here, because both are exercised: a restore is an edit of
# the Project and it lands as a checkpoint. The service has always asked for
# `checkpoint_project` and keeps asking, but against the role alone, so a token scoped to
# `edit_project` used to pass the route and then satisfy that role-only check — which is how
# a backup token ended up rewriting a room and forcing every participant to rehydrate.
@router.post(
    "/{project_id}/checkpoints/{revision}/restore",
    response_model=CheckpointProjectResponse,
)
async def restore_project_checkpoint(
    project_id: UUID,
    revision: Annotated[int, Path(ge=1)],
    request: CheckpointProjectRequest,
    http_request: Request,
    collaboration: CollaborationDependency,
    access: EditProjectAccess,
    checkpoint_access: CheckpointProjectAccess,
) -> CheckpointProjectResponse:
    """Bring a retained checkpoint back as the current state.

    Checkpoints are append-only, so this writes the old document forward under a new
    revision and reopens the room: peers rehydrate rather than rewind.
    """

    try:
        outcome = await collaboration.restore_checkpoint(
            actor=access.actor,
            workspace_id=access.workspace_id,
            project_id=project_id,
            revision=revision,
            expected_room_epoch=request.expected_room_epoch,
            expected_sequence=request.expected_sequence,
        )
    except (NotFoundError, MissingProjectHeadError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except CollaborationUncheckpointedError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except (
        CollaborationHeadConflictError,
        ProjectCheckpointConflictError,
    ) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    resources = get_resources(http_request.app)
    resources.auto_checkpointer.note_restored(outcome.head)
    try:
        await publish_epoch_reset(
            resources.project_room_hub,
            workspace_id=access.workspace_id,
            project_id=project_id,
            head=outcome.head,
        )
    except Exception:
        logger.exception(
            "project_http_epoch_reset_failed workspace_id=%s project_id=%s",
            access.workspace_id,
            project_id,
        )
    await rederive_instances(
        resources.runs, workspace_id=access.workspace_id, project_id=project_id
    )
    return CheckpointProjectResponse(
        head=ProjectHeadResponse.from_head(outcome.head),
        checkpoint_revision=outcome.revision,
    )
