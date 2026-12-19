"""Checkpoints: immutable snapshots of the head, and restoring one as a new revision."""

from datetime import UTC, datetime
from uuid import UUID

from grafy_core.application.collaboration.guard import (
    CollaborationGuard,
    authorize,
    head_moved,
    project_or_raise,
    record_success,
    uncheckpointed,
)
from grafy_core.application.collaboration.outcomes import (
    AppendedCheckpoint,
    CheckpointOutcome,
)
from grafy_core.domain.collaboration import ProjectCheckpointMapping, ProjectHead
from grafy_core.domain.errors import (
    ConcurrentWriteError,
    MissingProjectHeadError,
    NotFoundError,
    ProjectCheckpointConflictError,
)
from grafy_core.domain.identity import ActorContext, WorkspaceCapability
from grafy_core.domain.projects import ProjectCheckpoint
from grafy_core.domain.security_audit import (
    SecurityAuditActorKind,
    SecurityAuditEvent,
    SecurityAuditOutcome,
)
from grafy_core.ports.collaboration import CollaborationUnitOfWorkPort


class Checkpoints:
    """Appends Project checkpoints and reopens a room on a retained one."""

    def __init__(self, guard: CollaborationGuard) -> None:
        self._guard = guard

    async def checkpoint(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        expected_sequence: int,
        expected_room_epoch: UUID,
    ) -> CheckpointOutcome:
        async with self._guard.transaction() as uow:
            await authorize(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.CHECKPOINT_PROJECT,
                operation="collaboration.checkpoint",
                resource_id=str(project_id),
            )
            await project_or_raise(uow, workspace_id, project_id)
            head = await uow.collaboration.lock_head(workspace_id, project_id)
            if head is None:
                raise MissingProjectHeadError(
                    workspace_id=workspace_id, project_id=project_id
                )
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
            if head.is_fully_checkpointed:
                mapping = await uow.collaboration.get_checkpoint_mapping(
                    workspace_id,
                    project_id,
                    room_epoch=head.room_epoch,
                    collaboration_sequence=head.checkpoint_sequence,
                )
                revision = (
                    head.checkpoint_revision
                    if mapping is None
                    else mapping.checkpoint_revision
                )
                return CheckpointOutcome(head=head, revision=revision)

            revision = head.checkpoint_revision + 1
            try:
                await _append_checkpoint(uow, head)
                await record_success(
                    uow,
                    actor=actor,
                    workspace_id=workspace_id,
                    operation="collaboration.checkpoint",
                    resource_id=str(project_id),
                )
                await uow.commit()
            except ConcurrentWriteError as exc:
                raise ProjectCheckpointConflictError(
                    project_id=project_id,
                    expected_revision=revision,
                    actual_revision=None,
                ) from exc
        return AppendedCheckpoint(head=head, revision=revision)

    async def checkpoint_head_if_needed(
        self, *, workspace_id: UUID, project_id: UUID
    ) -> CheckpointOutcome | None:
        async with self._guard.transaction() as uow:
            head = await uow.collaboration.lock_head(workspace_id, project_id)
            if head is None or head.is_fully_checkpointed:
                return None

            await _append_checkpoint(uow, head)
            await uow.security_audit.add(
                SecurityAuditEvent(
                    actor_kind=SecurityAuditActorKind.SYSTEM,
                    operation="collaboration.checkpoint.automatic",
                    outcome=SecurityAuditOutcome.SUCCESS,
                    workspace_id=workspace_id,
                    resource_type="project",
                    resource_id=str(project_id),
                )
            )
            await uow.commit()
        return AppendedCheckpoint(head=head, revision=head.checkpoint_revision)

    async def restore(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        revision: int,
        expected_room_epoch: UUID,
        expected_sequence: int,
    ) -> CheckpointOutcome:
        async with self._guard.transaction() as uow:
            await authorize(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.CHECKPOINT_PROJECT,
                operation="collaboration.checkpoint.restore",
                resource_id=str(project_id),
            )
            await project_or_raise(uow, workspace_id, project_id)
            checkpoint = await uow.projects.get_checkpoint(
                workspace_id,
                project_id,
                revision,
            )
            if checkpoint is None:
                raise NotFoundError("Project checkpoint", f"{project_id}@{revision}")
            head = await uow.collaboration.lock_head(workspace_id, project_id)
            if head is None:
                raise MissingProjectHeadError(
                    workspace_id=workspace_id, project_id=project_id
                )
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
            if not head.is_fully_checkpointed:
                raise uncheckpointed(
                    actor=actor,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    head=head,
                )

            restored_revision = head.checkpoint_revision + 1
            restored = ProjectCheckpoint(
                workspace_id=workspace_id,
                project_id=project_id,
                revision=restored_revision,
                name=checkpoint.name,
                document=checkpoint.document,
                created_at=_utc_now(),
            )
            # The room reopens rather than rewinds: a fresh epoch and sequence 0 make
            # every participant rehydrate, and the document they get is the restored
            # one. The head's own invariants are checked by its constructor.
            reopened = ProjectHead.for_existing_project(
                workspace_id=workspace_id,
                project_id=project_id,
                name=restored.name,
                document=restored.document,
                checkpoint_revision=restored.revision,
                updated_at=restored.created_at,
            )
            mapping = ProjectCheckpointMapping(
                workspace_id=workspace_id,
                project_id=project_id,
                room_epoch=reopened.room_epoch,
                collaboration_sequence=0,
                checkpoint_revision=restored.revision,
            )
            try:
                await uow.projects.add_checkpoint(restored)
                await uow.collaboration.add_checkpoint_mapping(mapping)
                await uow.collaboration.save_head(reopened)
                await record_success(
                    uow,
                    actor=actor,
                    workspace_id=workspace_id,
                    operation="collaboration.checkpoint.restore",
                    resource_id=str(project_id),
                )
                await uow.commit()
            except ConcurrentWriteError as exc:
                raise ProjectCheckpointConflictError(
                    project_id=project_id,
                    expected_revision=restored_revision,
                    actual_revision=None,
                ) from exc
        return AppendedCheckpoint(head=reopened, revision=restored_revision)


async def _append_checkpoint(
    uow: CollaborationUnitOfWorkPort, head: ProjectHead
) -> None:
    """Stage the head as the next revision and mark the head level with it."""

    revision = head.checkpoint_revision + 1
    await uow.projects.add_checkpoint(
        ProjectCheckpoint(
            workspace_id=head.workspace_id,
            project_id=head.project_id,
            revision=revision,
            name=head.name,
            document=head.document,
            created_at=_utc_now(),
        )
    )
    await uow.collaboration.add_checkpoint_mapping(
        ProjectCheckpointMapping(
            workspace_id=head.workspace_id,
            project_id=head.project_id,
            room_epoch=head.room_epoch,
            collaboration_sequence=head.collaboration_sequence,
            checkpoint_revision=revision,
        )
    )
    head.record_checkpoint(sequence=head.collaboration_sequence, revision=revision)
    await uow.collaboration.save_head(head)


def _utc_now() -> datetime:
    return datetime.now(UTC)
