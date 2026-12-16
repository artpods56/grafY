"""Project HTTP routes (ADR 0020).

One Project, one room, one command sequence. These routes are the only HTTP door to
a Project: the browser and filing surface on :class:`ProjectService`, the head, the
command batches, the checkpoints and the restore on :class:`CollaborationService`.

Four rules hold on every route here:

* **Tenancy first.** The Project is always read under the workspace in the path, so a
  Project of another Workspace is a 404 and never a 403 with a hint that it exists.
* **Effective permission is role ∩ PAT scope ∩ capability.** A route asks for it through
  :func:`require_workspace_capability`, the only place the intersection is computed; a
  route that declares one capability less than its service requires answers for a
  narrower token than it serves.
* **A batch is the unit of acceptance.** ``POST /commands`` answers for the whole
  batch: accepted, with the new head and the receipt, or rejected with the head
  untouched.
* **An accepted change is published.** Peers hear about it on the room, and the Run
  service re-derives the Project's instances. The way back from either is a restore, and
  neither outcome is renegotiated once the write committed.
"""

from typing import Annotated, cast
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Path, Query, Request, status
from fastapi.responses import Response
from grafy_core.domain.collaboration import (
    CommandReceiptOutcome,
    PortableSanitizationSummary,
    sanitize_project_for_portable_export,
    sanitize_project_for_portable_transfer,
)
from grafy_core.domain.errors import (
    CollaborationCommandRejectedError,
    CollaborationHeadConflictError,
    CollaborationIdempotencyMismatchError,
    CollaborationUncheckpointedError,
    MissingProjectHeadError,
    NotFoundError,
    ProjectCheckpointConflictError,
    ProjectFolderNameConflictError,
)
from grafy_core.domain.graph_documents import CustomAgentModel
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceCapability,
)
from grafy_core.kernel.project import (
    CALL_NODE_KIND,
    GRAPH_INPUT_OPERATOR_ID,
    GRAPH_OUTPUT_OPERATOR_ID,
    ProjectDocument,
)
from grafy_core.plugins import PluginRegistry, UnknownOperatorError
from grafy_core.application.output_checks import OutputCheckWrite
from grafy_core.ports.output_checks import OutputPortRef

from grafy_api.app_state import get_resources
from grafy_api.member_names import member_display_names
from grafy_api.project_contracts import (
    AssignProjectFolderRequest,
    CheckpointProjectRequest,
    CheckpointProjectResponse,
    CopyExactHeadRequest,
    CreateProjectRequest,
    ImportProjectRequest,
    ImportProjectResponse,
    OutputCheckAuthorResponse,
    OutputCheckListResponse,
    OutputCheckResponse,
    ProjectBrowserListResponse,
    ProjectCheckpointListResponse,
    ProjectCheckpointResponse,
    ProjectCommandReceiptResponse,
    ProjectExportResponse,
    ProjectFolderListResponse,
    ProjectFolderResponse,
    ProjectFolderWriteRequest,
    ProjectHeadResponse,
    ProjectImportWarning,
    ProjectListResponse,
    ProjectOrganizationResponse,
    ProjectResponse,
    PutOutputChecksRequest,
    SubmitProjectCommandRequest,
    SubmitProjectCommandResponse,
    UserProjectStateResponse,
)
from grafy_api.realtime.agent_presence import publish_agent_presence
from grafy_api.realtime.publish import (
    close_project_room,
    publish_accepted_command,
    publish_epoch_reset,
    rederive_instances,
)
from grafy_api.v1.routes.auth.dependencies import (
    IdentityUnitOfWorkFactoryDependency,
    browser_actor,
    require_workspace_capability,
)
from grafy_api.v1.routes.projects.dependencies import (
    CollaborationDependency,
    OutputCheckDependency,
    ProjectDependency,
)
from grafy_api.v1.routes.runs.dependencies import ProjectScopeDependency

router = APIRouter(prefix="/workspaces/{workspace_id}/projects", tags=["projects"])
browser_router = APIRouter(prefix="/me/projects", tags=["project browser"])
folder_router = APIRouter(
    prefix="/workspaces/{workspace_id}/project-folders",
    tags=["project folders"],
)


@browser_router.get("", response_model=ProjectBrowserListResponse)
async def list_accessible_projects(
    service: ProjectDependency,
    actor: Annotated[ActorContext, Depends(browser_actor)],
) -> ProjectBrowserListResponse:
    return ProjectBrowserListResponse.from_items(
        await service.list_accessible(actor=actor)
    )


@folder_router.get("", response_model=ProjectFolderListResponse)
async def list_project_folders(
    service: ProjectDependency,
    access: require_workspace_capability(WorkspaceCapability.VIEW_PROJECT),
) -> ProjectFolderListResponse:
    folders = await service.list_folders(
        actor=access.actor,
        workspace_id=access.workspace_id,
    )
    return ProjectFolderListResponse.from_folders(folders)


@folder_router.post(
    "",
    response_model=ProjectFolderResponse,
    status_code=status.HTTP_201_CREATED,
)
async def create_project_folder(
    request: ProjectFolderWriteRequest,
    service: ProjectDependency,
    access: require_workspace_capability(WorkspaceCapability.EDIT_PROJECT),
) -> ProjectFolderResponse:
    try:
        folder = await service.create_folder(
            actor=access.actor,
            workspace_id=access.workspace_id,
            name=request.name,
        )
    except ProjectFolderNameConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return ProjectFolderResponse.from_folder(folder)


@folder_router.patch("/{folder_id}", response_model=ProjectFolderResponse)
async def rename_project_folder(
    folder_id: UUID,
    request: ProjectFolderWriteRequest,
    service: ProjectDependency,
    access: require_workspace_capability(WorkspaceCapability.EDIT_PROJECT),
) -> ProjectFolderResponse:
    try:
        folder = await service.rename_folder(
            actor=access.actor,
            workspace_id=access.workspace_id,
            folder_id=folder_id,
            name=request.name,
        )
    except ProjectFolderNameConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return ProjectFolderResponse.from_folder(folder)


@folder_router.delete("/{folder_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_project_folder(
    folder_id: UUID,
    service: ProjectDependency,
    access: require_workspace_capability(WorkspaceCapability.EDIT_PROJECT),
) -> Response:
    await service.delete_folder(
        actor=access.actor,
        workspace_id=access.workspace_id,
        folder_id=folder_id,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("", response_model=ProjectListResponse)
async def list_projects(
    service: ProjectDependency,
    access: require_workspace_capability(WorkspaceCapability.VIEW_PROJECT),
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
    access: require_workspace_capability(WorkspaceCapability.CREATE_PROJECT),
    checkpoint_access: require_workspace_capability(
        WorkspaceCapability.CHECKPOINT_PROJECT
    ),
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


# A copy is an opening, not a pointer: it stages the copied document as a new Project with
# checkpoint 1 and its own head, exactly as creation does, so it needs the checkpointing
# capability the creating scope alone used to be served without. The service asks for
# `view_project` on the source and `create_project` on the target and never for
# checkpointing at all, and below the routes a token's scope is invisible anyway.
@router.post(
    "/copies",
    response_model=ProjectResponse,
    status_code=status.HTTP_201_CREATED,
)
async def copy_exact_head(
    request: CopyExactHeadRequest,
    collaboration: CollaborationDependency,
    access: require_workspace_capability(WorkspaceCapability.CREATE_PROJECT),
    checkpoint_access: require_workspace_capability(
        WorkspaceCapability.CHECKPOINT_PROJECT
    ),
    view_access: require_workspace_capability(WorkspaceCapability.VIEW_PROJECT),
) -> ProjectResponse:
    try:
        copy = await collaboration.copy_project(
            actor=access.actor,
            source_workspace_id=request.source_workspace_id,
            source_project_id=request.source_project_id,
            target_workspace_id=access.workspace_id,
            expected_room_epoch=request.expected_room_epoch,
            expected_sequence=request.expected_sequence,
            command_id=request.command_id,
            project_id=request.project_id,
            name=request.name,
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
    return ProjectResponse.from_project(copy.project)


_STRUCTURAL_BOUNDARY_OPERATORS = frozenset(
    {GRAPH_INPUT_OPERATOR_ID, GRAPH_OUTPUT_OPERATOR_ID}
)


def _collect_import_warnings(
    *,
    document: ProjectDocument,
    sanitization: PortableSanitizationSummary,
    registry: PluginRegistry,
) -> list[ProjectImportWarning]:
    warnings: list[ProjectImportWarning] = []
    if sanitization.stripped_origins:
        count = sanitization.stripped_origins
        noun = "origin" if count == 1 else "origins"
        warnings.append(
            ProjectImportWarning(
                code="stripped_origins",
                message=(
                    f"Removed {count} workspace artifact {noun}; reconnect inputs "
                    "using Library artifacts in this workspace."
                ),
            )
        )
    if sanitization.stripped_artifact_cards:
        count = sanitization.stripped_artifact_cards
        noun = "artifact card" if count == 1 else "artifact cards"
        warnings.append(
            ProjectImportWarning(
                code="stripped_artifact_cards",
                message=(
                    f"Removed {count} workspace {noun} referencing artifacts from "
                    "another environment."
                ),
            )
        )
    if sanitization.stripped_library_context_links:
        count = sanitization.stripped_library_context_links
        noun = "link" if count == 1 else "links"
        warnings.append(
            ProjectImportWarning(
                code="stripped_library_context_links",
                message=(
                    f"Removed {count} Agent Library context {noun} referencing "
                    "artifacts from another environment."
                ),
            )
        )
    if sanitization.stripped_card_context_links:
        count = sanitization.stripped_card_context_links
        noun = "link" if count == 1 else "links"
        warnings.append(
            ProjectImportWarning(
                code="stripped_card_context_links",
                message=(
                    f"Removed {count} Agent context {noun} pointing to removed "
                    "artifact cards."
                ),
            )
        )
    if sanitization.stripped_legacy_config_keys:
        count = sanitization.stripped_legacy_config_keys
        noun = "reference" if count == 1 else "references"
        warnings.append(
            ProjectImportWarning(
                code="stripped_legacy_config_keys",
                message=(
                    f"Removed {count} legacy upload or artifact config {noun} "
                    "from node configurations."
                ),
            )
        )

    if sanitization.stripped_corrections:
        count = sanitization.stripped_corrections
        noun = "correction" if count == 1 else "corrections"
        warnings.append(
            ProjectImportWarning(
                code="stripped_corrections",
                message=(
                    f"{count} {noun} removed. Corrections stay in the workspace "
                    "they were made in."
                ),
            )
        )

    for graph in document.graphs:
        for node in graph.document.nodes:
            if (
                node.kind == CALL_NODE_KIND
                or node.operator_id in _STRUCTURAL_BOUNDARY_OPERATORS
            ):
                continue
            try:
                registration = registry.node_registration(
                    node.operator_id, node.operator_version
                )
            except UnknownOperatorError:
                warnings.append(
                    ProjectImportWarning(
                        code="unknown_operator",
                        graph_id=graph.id,
                        node_id=node.id,
                        operator_id=node.operator_id,
                        operator_version=node.operator_version,
                        message=(
                            f"Operator {node.operator_id}@{node.operator_version} "
                            f"in graph '{graph.name}' is not installed in this "
                            "deployment."
                        ),
                    )
                )
                continue
            if registration.secret_inputs:
                warnings.append(
                    ProjectImportWarning(
                        code="credentials_required",
                        graph_id=graph.id,
                        node_id=node.id,
                        operator_id=node.operator_id,
                        operator_version=node.operator_version,
                        message=(
                            f"{registration.title} in graph '{graph.name}' requires "
                            "credentials to be configured in this workspace."
                        ),
                    )
                )
        for agent in graph.document.agents:
            if isinstance(agent.model, CustomAgentModel):
                warnings.append(
                    ProjectImportWarning(
                        code="custom_agent_model",
                        graph_id=graph.id,
                        agent_id=agent.id,
                        message=(
                            f"Agent '{agent.name}' in graph '{graph.name}' uses a "
                            "custom model endpoint; configure its API key in this "
                            "workspace if required."
                        ),
                    )
                )
    return warnings


# Import stages a new Project with checkpoint 1 and its own head, so it needs both
# create_project and checkpoint_project for PAT scope intersection, matching create_project.
@router.post(
    "/import",
    response_model=ImportProjectResponse,
    status_code=status.HTTP_201_CREATED,
)
async def import_project(
    request: ImportProjectRequest,
    http_request: Request,
    collaboration: CollaborationDependency,
    access: require_workspace_capability(WorkspaceCapability.CREATE_PROJECT),
    checkpoint_access: require_workspace_capability(
        WorkspaceCapability.CHECKPOINT_PROJECT
    ),
) -> ImportProjectResponse:
    del checkpoint_access
    _, sanitization = sanitize_project_for_portable_transfer(request.document)
    try:
        imported = await collaboration.import_project(
            actor=access.actor,
            workspace_id=access.workspace_id,
            name=request.name,
            document=request.document,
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
    registry = get_resources(http_request.app).workbench.plugin_registry
    warnings = _collect_import_warnings(
        document=imported.head.document,
        sanitization=sanitization,
        registry=registry,
    )
    return ImportProjectResponse(
        project=ProjectResponse.from_project(imported.project),
        warnings=warnings,
    )


@router.get("/{project_id}/export", response_model=ProjectExportResponse)
async def export_project(
    project_id: UUID,
    collaboration: CollaborationDependency,
    service: ProjectDependency,
    access: require_workspace_capability(WorkspaceCapability.VIEW_PROJECT),
    revision: Annotated[int | None, Query(ge=1)] = None,
) -> ProjectExportResponse:
    try:
        if revision is None:
            head = await collaboration.get_head(
                actor=access.actor,
                workspace_id=access.workspace_id,
                project_id=project_id,
            )
            name = head.name
            document = head.document
        else:
            checkpoint = await service.get_checkpoint(
                workspace_id=access.workspace_id,
                project_id=project_id,
                revision=revision,
            )
            name = checkpoint.name
            document = checkpoint.document
    except (NotFoundError, MissingProjectHeadError) as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return ProjectExportResponse(
        name=name,
        document=sanitize_project_for_portable_export(document),
    )


@router.get("/{project_id}", response_model=ProjectResponse)
async def get_project(
    project_id: UUID,
    service: ProjectDependency,
    access: require_workspace_capability(WorkspaceCapability.VIEW_PROJECT),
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
    access: require_workspace_capability(WorkspaceCapability.DELETE_PROJECT),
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
    authorized = cast(WorkspaceAccess, access)
    workspace_id = authorized.workspace_id
    try:
        await collaboration.delete_project(
            actor=authorized.actor,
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
    access: require_workspace_capability(WorkspaceCapability.VIEW_PROJECT),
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
    access: require_workspace_capability(WorkspaceCapability.EDIT_PROJECT),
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
        presentation = await publish_accepted_command(
            resources.project_room_hub,
            actor=access.actor,
            workspace_id=access.workspace_id,
            project_id=project_id,
            commands=request.commands,
            receipt=submission.receipt,
            uow_factory=uow_factory,
        )
        # A token client holds no socket, so this is the one way peers learn it is here.
        await publish_agent_presence(
            resources.project_room_hub,
            actor=access.actor,
            presentation=presentation,
            workspace_id=access.workspace_id,
            project_id=project_id,
            commands=request.commands,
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


@router.post(
    "/{project_id}/checkpoints",
    response_model=CheckpointProjectResponse,
)
async def checkpoint_project(
    project_id: UUID,
    request: CheckpointProjectRequest,
    http_request: Request,
    collaboration: CollaborationDependency,
    access: require_workspace_capability(WorkspaceCapability.CHECKPOINT_PROJECT),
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
        await resources.project_room_hub.publish_checkpointed(outcome.head)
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
    access: require_workspace_capability(WorkspaceCapability.VIEW_PROJECT),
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
    access: require_workspace_capability(WorkspaceCapability.VIEW_PROJECT),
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
    access: require_workspace_capability(WorkspaceCapability.EDIT_PROJECT),
    checkpoint_access: require_workspace_capability(
        WorkspaceCapability.CHECKPOINT_PROJECT
    ),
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
    await publish_epoch_reset(
        resources.project_room_hub,
        workspace_id=access.workspace_id,
        project_id=project_id,
        head=outcome.head,
    )
    await rederive_instances(
        resources.runs, workspace_id=access.workspace_id, project_id=project_id
    )
    return CheckpointProjectResponse(
        head=ProjectHeadResponse.from_head(outcome.head),
        checkpoint_revision=outcome.revision,
    )


@router.put("/{project_id}/folder", response_model=ProjectOrganizationResponse)
async def assign_project_folder(
    project_id: UUID,
    request: AssignProjectFolderRequest,
    service: ProjectDependency,
    access: require_workspace_capability(WorkspaceCapability.EDIT_PROJECT),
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
    access: require_workspace_capability(WorkspaceCapability.EDIT_PROJECT),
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
    access: require_workspace_capability(WorkspaceCapability.EDIT_PROJECT),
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
    access: require_workspace_capability(WorkspaceCapability.VIEW_PROJECT),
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
    access: require_workspace_capability(WorkspaceCapability.VIEW_PROJECT),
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
    access: require_workspace_capability(WorkspaceCapability.VIEW_PROJECT),
) -> UserProjectStateResponse:
    state = await service.record_open(
        actor=access.actor,
        workspace_id=access.workspace_id,
        project_id=project_id,
    )
    return UserProjectStateResponse.from_state(state)


@router.get("/{project_id}/output-checks", response_model=OutputCheckListResponse)
async def list_output_checks(
    project_id: UUID,
    project: ProjectScopeDependency,
    service: OutputCheckDependency,
    uow_factory: IdentityUnitOfWorkFactoryDependency,
    project_access: require_workspace_capability(WorkspaceCapability.VIEW_PROJECT),
    runs_access: require_workspace_capability(WorkspaceCapability.VIEW_RUNS),
    graph_id: Annotated[str, Query(min_length=1, max_length=255)],
    node_id: Annotated[str, Query(min_length=1, max_length=255)],
    port: Annotated[str, Query(min_length=1, max_length=255)],
) -> OutputCheckListResponse:
    """The Checked marks on one output port, each naming who checked it.

    A mark is about a step's output, so reading it takes ``view_runs`` beside
    ``view_project``; both go through ``require_workspace_capability`` so a narrower
    Personal Access Token is held to its scope.
    """

    del project_id, project_access, runs_access
    checks = await service.list_checks(
        OutputPortRef(
            workspace_id=project.workspace_id,
            project_id=project.id,
            graph_id=graph_id,
            node_id=node_id,
            port=port,
        )
    )
    names = await member_display_names(
        uow_factory,
        workspace_id=project.workspace_id,
        user_ids=(
            check.checked_by_user_id
            for check in checks
            if check.checked_by_user_id is not None
        ),
    )
    return OutputCheckListResponse(
        checks=[
            OutputCheckResponse(
                item_key=check.item_key,
                source_sequence_id=check.source_sequence_id,
                seen_artifact_id=check.seen_artifact_id,
                checked_by=(
                    None
                    if check.checked_by_user_id is None
                    else OutputCheckAuthorResponse(
                        id=check.checked_by_user_id,
                        display_name=names[check.checked_by_user_id],
                    )
                ),
                checked_at=check.checked_at,
            )
            for check in checks
        ]
    )


@router.put(
    "/{project_id}/output-checks",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
)
async def put_output_checks(
    project_id: UUID,
    body: PutOutputChecksRequest,
    project: ProjectScopeDependency,
    service: OutputCheckDependency,
    access: require_workspace_capability(WorkspaceCapability.EDIT_PROJECT),
) -> Response:
    """Mark items of one output as checked; ``seen_artifact_id: null`` unmarks one.

    Unmarking travels in the same body rather than on a DELETE: a body on DELETE is
    unevenly carried by proxies and client generators.
    """

    del project_id
    await service.put_checks(
        OutputPortRef(
            workspace_id=project.workspace_id,
            project_id=project.id,
            graph_id=body.graph_id,
            node_id=body.node_id,
            port=body.port,
        ),
        [
            OutputCheckWrite(
                item_key=item.item_key,
                seen_artifact_id=item.seen_artifact_id,
                source_sequence_id=item.source_sequence_id,
            )
            for item in body.items
        ],
        actor_user_id=access.actor.user_id,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
