"""Project HTTP routes and their ordered subrouter composition (ADR 0020)."""

import logging
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import Response
from grafy_core.domain.collaboration import CommandReceiptOutcome
from grafy_core.domain.errors import (
    CollaborationCommandRejectedError,
    CollaborationHeadConflictError,
    CollaborationIdempotencyMismatchError,
    CollaborationUncheckpointedError,
    MissingProjectHeadError,
    NotFoundError,
)
from grafy_core.domain.identity import ActorContext

from grafy_api.realtime.agent_presence import publish_agent_presence
from grafy_api.realtime.publish import (
    actor_presentation_for,
    close_project_room,
    publish_accepted_command,
    rederive_instances,
)
from grafy_api.shared.app_state import get_resources
from grafy_api.shared.auth_dependencies import (
    IdentityUnitOfWorkFactoryDependency,
    browser_actor,
)

from grafy_api.features.projects.checkpoints import router as checkpoints_router
from grafy_api.features.projects.contracts import ProjectHeadResponse
from grafy_api.features.projects.dependencies import (
    CheckpointProjectAccess,
    CollaborationDependency,
    CreateProjectAccess,
    DeleteProjectAccess,
    EditProjectAccess,
    ProjectDependency,
    ViewProjectAccess,
)
from grafy_api.features.projects.document_schemas import (
    ProjectCommandReceiptResponse,
    SubmitProjectCommandRequest,
    SubmitProjectCommandResponse,
)
from grafy_api.features.projects.folders import folder_router as folder_routes
from grafy_api.features.projects.output_checks import router as output_checks_router
from grafy_api.features.projects.schemas import (
    AssignProjectFolderRequest,
    CreateProjectRequest,
    ProjectBrowserListResponse,
    ProjectListResponse,
    ProjectOrganizationResponse,
    ProjectResponse,
    UserProjectStateResponse,
)
from grafy_api.features.projects.transfer import router as transfer_router

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/workspaces/{workspace_id}/projects", tags=["projects"])
browser_router = APIRouter(prefix="/me/projects", tags=["project browser"])
folder_router = APIRouter()
folder_router.include_router(folder_routes)


@browser_router.get("", response_model=ProjectBrowserListResponse)
async def list_accessible_projects(
    service: ProjectDependency,
    actor: Annotated[ActorContext, Depends(browser_actor)],
) -> ProjectBrowserListResponse:
    return ProjectBrowserListResponse.from_items(
        await service.list_accessible(actor=actor)
    )


@router.get("", response_model=ProjectListResponse)
async def list_projects(
    service: ProjectDependency,
    access: ViewProjectAccess,
) -> ProjectListResponse:
    items = await service.list_accessible(
        actor=access.actor,
        workspace_id=access.workspace_id,
    )
    return ProjectListResponse.from_items(items)


# Creation writes checkpoint 1 and the head in the same breath, so it needs the
# checkpointing capability as well as the creating one. The service asks for it too, but it
# can only ever see the role: a personal access token's scope is known at the route and
# nowhere below, so a token scoped for creating alone used to open a Project it was
# already checkpointing on the way in.
@router.post(
    "",
    response_model=ProjectResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_project(
    request: CreateProjectRequest,
    collaboration: CollaborationDependency,
    access: CreateProjectAccess,
    checkpoint_access: CheckpointProjectAccess,
) -> ProjectResponse:
    try:
        creation = await collaboration.create_project(
            actor=access.actor,
            workspace_id=access.workspace_id,
            name=request.name,
            graph_id=request.graph_id,
            graph_name=request.graph_name,
            graph_document=request.graph_document,
            project_id=request.project_id,
            command_id=request.command_id,
        )
    except (NotFoundError, MissingProjectHeadError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except CollaborationCommandRejectedError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except (
        CollaborationHeadConflictError,
        CollaborationIdempotencyMismatchError,
    ) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return ProjectResponse.from_project(creation.project)


router.include_router(transfer_router)


@router.get("/trash", response_model=ProjectListResponse)
async def list_project_trash(
    collaboration: CollaborationDependency, access: DeleteProjectAccess
) -> ProjectListResponse:
    items = await collaboration.list_project_trash(
        actor=access.actor, workspace_id=access.workspace_id
    )
    return ProjectListResponse.from_items(items)


@router.post("/{project_id}/restore", status_code=status.HTTP_204_NO_CONTENT)
async def restore_project_from_trash(
    project_id: UUID,
    collaboration: CollaborationDependency,
    access: DeleteProjectAccess,
) -> Response:
    try:
        await collaboration.restore_from_trash(
            actor=access.actor, workspace_id=access.workspace_id, project_id=project_id
        )
    except NotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{project_id}", response_model=ProjectResponse)
async def get_project(
    project_id: UUID,
    service: ProjectDependency,
    access: ViewProjectAccess,
) -> ProjectResponse:
    try:
        project = await service.get(
            workspace_id=access.workspace_id,
            project_id=project_id,
        )
    except NotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return ProjectResponse.from_project(project)


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_project(
    project_id: UUID,
    http_request: Request,
    collaboration: CollaborationDependency,
    access: DeleteProjectAccess,
    expected_room_epoch: Annotated[UUID | None, Query()] = None,
    expected_sequence: Annotated[int | None, Query(ge=0)] = None,
) -> Response:
    if (expected_room_epoch is None) != (expected_sequence is None):
        raise HTTPException(
            status_code=422,
            detail=(
                "expected_room_epoch and expected_sequence must both be provided "
                "for collaboration-aware delete"
            ),
        )
    workspace_id = access.workspace_id
    try:
        await collaboration.delete_project(
            actor=access.actor,
            workspace_id=workspace_id,
            project_id=project_id,
            expected_room_epoch=expected_room_epoch,
            expected_sequence=expected_sequence,
        )
    except (NotFoundError, MissingProjectHeadError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except (
        CollaborationUncheckpointedError,
        CollaborationHeadConflictError,
    ) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    resources = get_resources(http_request.app)
    resources.auto_checkpointer.cancel(workspace_id, project_id)
    await close_project_room(
        resources.project_room_hub,
        workspace_id=workspace_id,
        project_id=project_id,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/{project_id}/head", response_model=ProjectHeadResponse)
async def get_project_head(
    project_id: UUID,
    collaboration: CollaborationDependency,
    access: ViewProjectAccess,
) -> ProjectHeadResponse:
    try:
        head = await collaboration.get_head(
            actor=access.actor,
            workspace_id=access.workspace_id,
            project_id=project_id,
        )
    except (NotFoundError, MissingProjectHeadError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return ProjectHeadResponse.from_head(head)


@router.post(
    "/{project_id}/commands",
    response_model=SubmitProjectCommandResponse,
)
async def submit_project_commands(
    project_id: UUID,
    request: SubmitProjectCommandRequest,
    http_request: Request,
    collaboration: CollaborationDependency,
    uow_factory: IdentityUnitOfWorkFactoryDependency,
    access: EditProjectAccess,
) -> SubmitProjectCommandResponse:
    try:
        submission = await collaboration.submit_commands(
            actor=access.actor,
            workspace_id=access.workspace_id,
            project_id=project_id,
            command_id=request.command_id,
            observed_sequence=request.observed_sequence,
            observed_room_epoch=request.room_epoch,
            commands=request.commands,
        )
    except (NotFoundError, MissingProjectHeadError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except CollaborationCommandRejectedError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except (
        CollaborationHeadConflictError,
        CollaborationIdempotencyMismatchError,
    ) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    resources = get_resources(http_request.app)
    # Idempotent retries return the original receipt over HTTP and must not
    # rebroadcast a batch that peers already applied.
    if submission.receipt.outcome is not CommandReceiptOutcome.IDEMPOTENT_REPLAY:
        resources.auto_checkpointer.note_head_advanced(submission.head)
        try:
            presentation = await publish_accepted_command(
                resources.project_room_hub,
                actor=access.actor,
                workspace_id=access.workspace_id,
                project_id=project_id,
                commands=request.commands,
                receipt=submission.receipt,
                uow_factory=uow_factory,
            )
        except Exception:
            logger.exception(
                "project_http_command_publish_failed workspace_id=%s project_id=%s",
                access.workspace_id,
                project_id,
            )
            presentation = None

        # A failed broadcast must not hide a token client from the room.
        if access.actor.personal_access_token_id is not None:
            try:
                if presentation is None:
                    presentation = await actor_presentation_for(
                        uow_factory, access.actor
                    )
                await publish_agent_presence(
                    resources.project_room_hub,
                    actor=access.actor,
                    presentation=presentation,
                    workspace_id=access.workspace_id,
                    project_id=project_id,
                    commands=request.commands,
                )
            except Exception:
                logger.exception(
                    "agent_presence_publish_failed workspace_id=%s project_id=%s",
                    access.workspace_id,
                    project_id,
                )
        # The document moved, so every instance of this Project reads against new
        # fingerprints. What is in flight keeps running; this only re-derives state.
        await rederive_instances(
            resources.runs, workspace_id=access.workspace_id, project_id=project_id
        )
    return SubmitProjectCommandResponse(
        head=ProjectHeadResponse.from_head(submission.head),
        receipt=ProjectCommandReceiptResponse.from_receipt(submission.receipt),
    )


router.include_router(checkpoints_router)


@router.put("/{project_id}/folder", response_model=ProjectOrganizationResponse)
async def assign_project_folder(
    project_id: UUID,
    request: AssignProjectFolderRequest,
    service: ProjectDependency,
    access: EditProjectAccess,
) -> ProjectOrganizationResponse:
    organization = await service.assign_folder(
        actor=access.actor,
        workspace_id=access.workspace_id,
        project_id=project_id,
        folder_id=request.folder_id,
    )
    return ProjectOrganizationResponse.from_organization(organization)


@router.put("/{project_id}/archive", response_model=ProjectOrganizationResponse)
async def archive_project(
    project_id: UUID,
    service: ProjectDependency,
    access: EditProjectAccess,
) -> ProjectOrganizationResponse:
    organization = await service.archive(
        actor=access.actor,
        workspace_id=access.workspace_id,
        project_id=project_id,
    )
    return ProjectOrganizationResponse.from_organization(organization)


@router.delete("/{project_id}/archive", response_model=ProjectOrganizationResponse)
async def restore_project(
    project_id: UUID,
    service: ProjectDependency,
    access: EditProjectAccess,
) -> ProjectOrganizationResponse:
    organization = await service.restore(
        actor=access.actor,
        workspace_id=access.workspace_id,
        project_id=project_id,
    )
    return ProjectOrganizationResponse.from_organization(organization)


@router.put("/{project_id}/star", response_model=UserProjectStateResponse)
async def star_project(
    project_id: UUID,
    service: ProjectDependency,
    access: ViewProjectAccess,
) -> UserProjectStateResponse:
    state = await service.set_starred(
        actor=access.actor,
        workspace_id=access.workspace_id,
        project_id=project_id,
        starred=True,
    )
    return UserProjectStateResponse.from_state(state)


@router.delete("/{project_id}/star", response_model=UserProjectStateResponse)
async def unstar_project(
    project_id: UUID,
    service: ProjectDependency,
    access: ViewProjectAccess,
) -> UserProjectStateResponse:
    state = await service.set_starred(
        actor=access.actor,
        workspace_id=access.workspace_id,
        project_id=project_id,
        starred=False,
    )
    return UserProjectStateResponse.from_state(state)


@router.post("/{project_id}/opened", response_model=UserProjectStateResponse)
async def record_project_open(
    project_id: UUID,
    service: ProjectDependency,
    access: ViewProjectAccess,
) -> UserProjectStateResponse:
    state = await service.record_open(
        actor=access.actor,
        workspace_id=access.workspace_id,
        project_id=project_id,
    )
    return UserProjectStateResponse.from_state(state)


router.include_router(output_checks_router)
