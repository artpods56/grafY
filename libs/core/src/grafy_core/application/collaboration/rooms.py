"""Project rooms: opening one by creation, copy or import, reading its head, closing it.

An opening is itself a command batch, one ``AddGraphCommand`` per Graph, accepted at
sequence 0. With a ``command_id`` the opening leaves a receipt, so a retry finds it and
replays the Project the first call created.
"""

from uuid import UUID, uuid4

from grafy_core.application.collaboration.guard import (
    CollaborationGuard,
    authorize,
    authorize_pair,
    head_moved,
    project_or_raise,
    record_success,
    reject,
    uncheckpointed,
)
from grafy_core.application.collaboration.outcomes import (
    ProjectCopy,
    ProjectCreation,
    ProjectImport,
)
from grafy_core.application.collaboration.receipts import (
    CommandSigner,
    opening_replay,
    stage_opening_receipt,
)
from grafy_core.application.project_creation import stage_project
from grafy_core.domain.collaboration import (
    AddGraphCommand,
    ProjectCommand,
    ProjectHead,
    apply_project_commands,
    sanitize_project_for_cross_workspace_copy,
    sanitize_project_for_portable_export,
    without_retired_agents,
)
from grafy_core.domain.errors import (
    CapabilityDeniedError,
    CollaborationCommandRejectedError,
    MissingProjectHeadError,
    NotFoundError,
)
from grafy_core.domain.graph_documents import GraphDocument
from grafy_core.domain.identity import ActorContext, WorkspaceCapability
from grafy_core.domain.projects import (
    ProjectBrowserItem,
    Project,
    validated_project_name,
)
from grafy_core.kernel.project import ProjectDocument


class ProjectRooms:
    """Opens, reads and closes Project rooms."""

    def __init__(self, guard: CollaborationGuard, signer: CommandSigner) -> None:
        self._guard = guard
        self._signer = signer

    async def create(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        name: str,
        graph_id: str,
        graph_name: str,
        graph_document: GraphDocument | None,
        project_id: UUID | None,
        command_id: UUID | None,
    ) -> ProjectCreation:
        _require_id_pair(project_id=project_id, command_id=command_id)
        project = Project(
            workspace_id=workspace_id,
            name=name,
            created_by_user_id=actor.user_id,
            id=uuid4() if project_id is None else project_id,
        )
        opening_batch: tuple[ProjectCommand, ...] = (
            AddGraphCommand(
                graph_id=graph_id,
                name=graph_name,
                document=graph_document or GraphDocument(),
            ),
        )
        async with self._guard.transaction() as uow:
            access = await authorize(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.CREATE_PROJECT,
                operation="collaboration.project.create",
                resource_id=str(project.id),
            )
            try:
                access.require(WorkspaceCapability.CHECKPOINT_PROJECT)
            except CapabilityDeniedError as exc:
                raise reject(
                    exc,
                    actor=actor,
                    workspace_id=workspace_id,
                    operation="collaboration.project.create",
                    error_code="capability_denied",
                    resource_id=str(project.id),
                ) from exc

            replay = await opening_replay(
                self._signer,
                uow,
                actor=actor,
                workspace_id=workspace_id,
                project_id=project.id,
                name=project.name,
                commands=opening_batch,
                command_id=command_id,
                operation="collaboration.project.create",
            )
            if replay is not None:
                return replay

            _, document = apply_project_commands(
                name=project.name,
                document=ProjectDocument(graphs=()),
                commands=opening_batch,
            )
            staged = await stage_project(
                project,
                document,
                projects=uow.projects,
                collaboration=uow.collaboration,
            )
            receipt = await stage_opening_receipt(
                self._signer,
                uow,
                actor=actor,
                workspace_id=workspace_id,
                project_id=project.id,
                head=staged.head,
                commands=opening_batch,
                command_id=command_id,
            )
            await record_success(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                operation="collaboration.project.create",
                resource_id=str(project.id),
            )
            await uow.commit()
        return ProjectCreation(
            project=staged.project,
            head=staged.head,
            receipt=receipt,
        )

    async def read_head(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
    ) -> ProjectHead:
        async with self._guard.transaction() as uow:
            await authorize(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.VIEW_PROJECT,
                operation="collaboration.head.read",
                resource_id=str(project_id),
            )
            await project_or_raise(uow, workspace_id, project_id)
            head = await uow.collaboration.get_head(workspace_id, project_id)
        if head is None:
            raise MissingProjectHeadError(
                workspace_id=workspace_id, project_id=project_id
            )
        return head

    async def copy(
        self,
        *,
        actor: ActorContext,
        source_workspace_id: UUID,
        source_project_id: UUID,
        target_workspace_id: UUID,
        expected_room_epoch: UUID,
        expected_sequence: int,
        command_id: UUID | None,
        project_id: UUID | None,
        name: str | None,
    ) -> ProjectCopy:
        _require_id_pair(project_id=project_id, command_id=command_id)
        async with self._guard.transaction() as uow:
            await authorize_pair(
                uow,
                actor=actor,
                requirements=(
                    (source_workspace_id, WorkspaceCapability.VIEW_PROJECT),
                    (target_workspace_id, WorkspaceCapability.CREATE_PROJECT),
                ),
                operation="collaboration.project.copy",
                resource_id=str(source_project_id),
            )
            await project_or_raise(uow, source_workspace_id, source_project_id)
            source_head = await uow.collaboration.lock_head(
                source_workspace_id,
                source_project_id,
            )
            if source_head is None:
                raise MissingProjectHeadError(
                    workspace_id=source_workspace_id, project_id=source_project_id
                )
            if (
                source_head.room_epoch != expected_room_epoch
                or source_head.collaboration_sequence != expected_sequence
            ):
                raise head_moved(
                    actor=actor,
                    workspace_id=source_workspace_id,
                    project_id=source_project_id,
                    head=source_head,
                    expected_sequence=expected_sequence,
                )

            copied_document = (
                without_retired_agents(source_head.document)
                if source_workspace_id == target_workspace_id
                else sanitize_project_for_cross_workspace_copy(source_head.document)
            )
            copied_name = (
                source_head.name if name is None else validated_project_name(name)
            )
            resolved_project_id = uuid4() if project_id is None else project_id
            opening_batch = tuple(
                AddGraphCommand(
                    graph_id=graph.id,
                    name=graph.name,
                    document=graph.document,
                )
                for graph in copied_document.graphs
            )
            replay = await opening_replay(
                self._signer,
                uow,
                actor=actor,
                workspace_id=target_workspace_id,
                project_id=resolved_project_id,
                name=copied_name,
                commands=opening_batch,
                command_id=command_id,
                operation="collaboration.project.copy",
            )
            if replay is not None:
                project, head, receipt = replay
                return ProjectCopy(project=project, head=head, receipt=receipt)

            project = Project(
                workspace_id=target_workspace_id,
                name=copied_name,
                created_by_user_id=actor.user_id,
                id=resolved_project_id,
            )
            staged = await stage_project(
                project,
                copied_document,
                projects=uow.projects,
                collaboration=uow.collaboration,
            )
            receipt = await stage_opening_receipt(
                self._signer,
                uow,
                actor=actor,
                workspace_id=target_workspace_id,
                project_id=project.id,
                head=staged.head,
                commands=opening_batch,
                command_id=command_id,
            )
            await record_success(
                uow,
                actor=actor,
                workspace_id=target_workspace_id,
                operation="collaboration.project.copy",
                resource_id=str(project.id),
            )
            await uow.commit()
        return ProjectCopy(project=staged.project, head=staged.head, receipt=receipt)

    async def import_document(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        name: str,
        document: ProjectDocument,
        project_id: UUID | None,
        command_id: UUID | None,
    ) -> ProjectImport:
        _require_id_pair(project_id=project_id, command_id=command_id)
        normalized_name = validated_project_name(name)
        if not document.graphs:
            raise CollaborationCommandRejectedError(
                code="empty_project",
                message="Imported project must contain at least one graph",
            )
        sanitized_document = sanitize_project_for_portable_export(document)
        resolved_project_id = uuid4() if project_id is None else project_id
        project = Project(
            workspace_id=workspace_id,
            name=normalized_name,
            created_by_user_id=actor.user_id,
            id=resolved_project_id,
        )
        opening_batch: tuple[ProjectCommand, ...] = tuple(
            AddGraphCommand(
                graph_id=graph.id,
                name=graph.name,
                document=graph.document,
            )
            for graph in sanitized_document.graphs
        )
        async with self._guard.transaction() as uow:
            access = await authorize(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.CREATE_PROJECT,
                operation="collaboration.project.import",
                resource_id=str(project.id),
            )
            try:
                access.require(WorkspaceCapability.CHECKPOINT_PROJECT)
            except CapabilityDeniedError as exc:
                raise reject(
                    exc,
                    actor=actor,
                    workspace_id=workspace_id,
                    operation="collaboration.project.import",
                    error_code="capability_denied",
                    resource_id=str(project.id),
                ) from exc

            replay = await opening_replay(
                self._signer,
                uow,
                actor=actor,
                workspace_id=workspace_id,
                project_id=project.id,
                name=project.name,
                commands=opening_batch,
                command_id=command_id,
                operation="collaboration.project.import",
            )
            if replay is not None:
                return ProjectImport(
                    project=replay.project,
                    head=replay.head,
                    receipt=replay.receipt,
                )

            staged = await stage_project(
                project,
                sanitized_document,
                projects=uow.projects,
                collaboration=uow.collaboration,
            )
            receipt = await stage_opening_receipt(
                self._signer,
                uow,
                actor=actor,
                workspace_id=workspace_id,
                project_id=project.id,
                head=staged.head,
                commands=opening_batch,
                command_id=command_id,
            )
            await record_success(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                operation="collaboration.project.import",
                resource_id=str(project.id),
            )
            await uow.commit()
        return ProjectImport(project=staged.project, head=staged.head, receipt=receipt)

    async def list_project_trash(
        self, *, actor: ActorContext, workspace_id: UUID
    ) -> list[ProjectBrowserItem]:
        async with self._guard.transaction() as uow:
            await authorize(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.DELETE_PROJECT,
                operation="collaboration.project.trash.list",
                resource_id=str(workspace_id),
            )
            return await uow.projects.list_accessible(
                actor.user_id, workspace_id=workspace_id, trashed=True
            )

    async def restore_from_trash(
        self, *, actor: ActorContext, workspace_id: UUID, project_id: UUID
    ) -> None:
        async with self._guard.transaction() as uow:
            operation = "collaboration.project.restore"
            await authorize(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.DELETE_PROJECT,
                operation=operation,
                resource_id=str(project_id),
            )
            changed = await uow.projects.set_trashed(
                workspace_id, project_id, trashed=False
            )
            if not changed:
                raise NotFoundError("Trashed Project", str(project_id))
            await record_success(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                operation=operation,
                resource_id=str(project_id),
            )
            await uow.commit()

    async def delete(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        expected_room_epoch: UUID | None,
        expected_sequence: int | None,
    ) -> None:
        async with self._guard.transaction() as uow:
            await authorize(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.DELETE_PROJECT,
                operation="collaboration.project.delete",
                resource_id=str(project_id),
            )
            project = await uow.projects.get(workspace_id, project_id)
            if project is None:
                raise NotFoundError("Project", str(project_id))
            head = await uow.collaboration.lock_head(workspace_id, project_id)
            if head is None:
                raise MissingProjectHeadError(
                    workspace_id=workspace_id, project_id=project_id
                )
            if expected_room_epoch is not None and expected_sequence is not None:
                if (
                    head.room_epoch != expected_room_epoch
                    or head.collaboration_sequence != expected_sequence
                ):
                    raise head_moved(
                        actor=actor,
                        workspace_id=workspace_id,
                        project_id=project_id,
                        head=head,
                        expected_sequence=expected_sequence,
                    )
            elif not head.is_fully_checkpointed:
                raise uncheckpointed(
                    actor=actor,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    head=head,
                )
            changed = await uow.projects.set_trashed(
                workspace_id, project_id, trashed=True
            )
            if not changed:
                raise NotFoundError("Project", str(project_id))
            await record_success(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                operation="collaboration.project.delete",
                resource_id=str(project_id),
            )
            await uow.commit()


def _require_id_pair(*, project_id: UUID | None, command_id: UUID | None) -> None:
    """A replayable opening needs an id the retry can find the receipt under."""

    if command_id is not None and project_id is None:
        raise ValueError(
            "A command id replays only when the caller also fixes project_id"
        )
