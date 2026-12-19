"""The collaborative life of a Project: head, command batches, checkpoints (ADR 0020).

One Project, one room, one command sequence. This service is the only writer of a
Project head: it opens rooms (``create_project``, ``copy_project``), accepts command
batches (``submit_commands``), records immutable snapshots (``checkpoint``), brings a
retained checkpoint back as the current state (``restore_checkpoint``) and closes rooms
(``delete_project``).

Three rules hold throughout:

* **A batch is the unit of acceptance.** ``apply_project_commands`` decides whether the
  whole batch goes in, and an accepted batch advances the collaboration sequence
  exactly once. A rejection leaves the head untouched.
* **A command id is a promise.** The same id, re-submitted with the same signed batch,
  returns the same outcome and does not move the head again. The same id with a
  different batch is an idempotency mismatch, not a retry.
* **Accepted batches are durable.** A ``ProjectCheckpoint`` preserves an immutable
  revision of the head. Restoring a revision records a new checkpoint.

There is no execution lock anywhere here: a run reads the live head and never holds the
document, so an edit is never refused because something is computing.
"""

import hmac
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, datetime
from typing import NamedTuple, override
from uuid import UUID, uuid4

from grafy_core.application.identity import authorize_workspace
from grafy_core.application.project_creation import (
    MAIN_GRAPH_ID,
    MAIN_GRAPH_NAME,
    stage_project,
)
from grafy_core.artifacts import ArtifactObject, ArtifactRef
from grafy_core.domain.collaboration import (
    AddGraphCommand,
    AddOriginCommand,
    CollaborationActorKind,
    CommandReceiptOutcome,
    InGraphCommand,
    ProjectCheckpointMapping,
    ProjectCommand,
    ProjectCommandReceipt,
    ProjectHead,
    UpdateOriginCommand,
    apply_project_commands,
    command_hmac_digest,
    command_requires_exact_sequence,
    sanitize_project_for_cross_workspace_copy,
    sanitize_project_for_portable_export,
)
from grafy_core.domain.errors import (
    CapabilityDeniedError,
    CollaborationCommandRejectedError,
    CollaborationHeadConflictError,
    CollaborationIdempotencyMismatchError,
    CollaborationUncheckpointedError,
    ConcurrentWriteError,
    MissingProjectHeadError,
    NotFoundError,
    ProjectCheckpointConflictError,
    UserDisabledError,
)
from grafy_core.domain.graph_documents import GraphDocument, GraphOrigin
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceCapability,
)
from grafy_core.domain.projects import (
    Project,
    ProjectCheckpoint,
    validated_project_name,
)
from grafy_core.domain.security_audit import (
    SecurityAuditActorKind,
    SecurityAuditEvent,
    SecurityAuditOutcome,
)
from grafy_core.kernel.project import ProjectDocument, UnknownGraphError
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_core.ports.collaboration import (
    ArtifactCollaborationUnitOfWorkPort,
    CollaborationUnitOfWorkPort,
)
from grafy_core.table_contracts import TABLE_DATA

type RegisterArtifact = Callable[[UnitOfWorkPort], Awaitable[ArtifactObject]]


class _Rejected(Exception):
    """Carry a refusal past rollback so its audit can commit independently."""

    def __init__(self, reason: Exception, event: SecurityAuditEvent) -> None:
        super().__init__(event.error_code)
        self.reason = reason
        self.event = event


def _utc_now() -> datetime:
    return datetime.now(UTC)


class ProjectCreation(NamedTuple):
    """What ``create_project`` produced.

    ``receipt`` is present only when the caller passed the ``command_id`` that makes a
    retried creation replayable.
    """

    project: Project
    head: ProjectHead
    receipt: ProjectCommandReceipt | None


class CommandSubmission(NamedTuple):
    """The head after one accepted batch, and the receipt that recorded it."""

    head: ProjectHead
    receipt: ProjectCommandReceipt


class CheckpointOutcome(NamedTuple):
    """The head and the checkpoint revision it is now level with."""

    head: ProjectHead
    revision: int

    @property
    def advanced(self) -> bool:
        """Whether this operation appended a checkpoint."""
        return False


class _AppendedCheckpoint(CheckpointOutcome):
    __slots__ = ()

    @property
    @override
    def advanced(self) -> bool:
        return True


class ProjectCopy(NamedTuple):
    """The new Project a cross-Workspace copy produced, with its own head.

    ``receipt`` is present only when the caller passed the ``command_id`` that makes a
    retried copy replayable.
    """

    project: Project
    head: ProjectHead
    receipt: ProjectCommandReceipt | None


class ProjectImport(NamedTuple):
    """The new Project a portable JSON import produced, with its own head.

    ``receipt`` is present only when the caller passed the ``command_id`` that makes a
    retried import replayable.
    """

    project: Project
    head: ProjectHead
    receipt: ProjectCommandReceipt | None


class CollaborationService:
    """Command acceptance, checkpointing and restore for Project documents."""

    def __init__(
        self,
        uow_factory: Callable[[], CollaborationUnitOfWorkPort],
        *,
        command_hmac_key: bytes,
        command_hmac_key_version: int,
    ) -> None:
        if not command_hmac_key:
            raise ValueError("Command HMAC key must not be empty")
        if command_hmac_key_version < 1:
            raise ValueError("Command HMAC key version must be at least 1")
        self._uow_factory = uow_factory
        self._command_hmac_key = command_hmac_key
        self._command_hmac_key_version = command_hmac_key_version

    @asynccontextmanager
    async def _transaction(self) -> AsyncIterator[CollaborationUnitOfWorkPort]:
        try:
            async with self._uow_factory() as uow:
                yield uow
        except _Rejected as rejection:
            # The refused transaction has rolled back and released its locks.
            # Only the refusal may survive, never other pending writes.
            async with self._uow_factory() as uow:
                await uow.security_audit.add(rejection.event)
                await uow.commit()
            raise rejection.reason from None

    async def create_project(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        name: str,
        graph_id: str = MAIN_GRAPH_ID,
        graph_name: str = MAIN_GRAPH_NAME,
        graph_document: GraphDocument | None = None,
        project_id: UUID | None = None,
        command_id: UUID | None = None,
    ) -> ProjectCreation:
        """Open a Project with one Graph, its checkpoint 1 and its head.

        Pass ``project_id`` and ``command_id`` together to make creation replayable:
        a second call with the same pair and the same payload returns the Project that
        the first call created instead of opening a second one.
        """

        self._require_id_pair(project_id=project_id, command_id=command_id)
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
        async with self._transaction() as uow:
            access = await self._authorize(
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
                raise self._reject(
                    exc,
                    actor=actor,
                    workspace_id=workspace_id,
                    operation="collaboration.project.create",
                    error_code="capability_denied",
                    resource_id=str(project.id),
                ) from exc

            replay = await self._opening_replay(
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
            receipt = await self._stage_opening_receipt(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                project_id=project.id,
                head=staged.head,
                commands=opening_batch,
                command_id=command_id,
            )
            await self._success(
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

    async def get_head(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
    ) -> ProjectHead:
        """The draft state a room opens on: document, name and sequence.

        A Project the Workspace does not own is simply not there. A Project that is
        there but has no head is an integrity failure, not an empty room.
        """

        async with self._transaction() as uow:
            await self._authorize(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.VIEW_PROJECT,
                operation="collaboration.head.read",
                resource_id=str(project_id),
            )
            await self._project_or_raise(uow, workspace_id, project_id)
            head = await uow.collaboration.get_head(workspace_id, project_id)
        if head is None:
            raise MissingProjectHeadError(
                workspace_id=workspace_id, project_id=project_id
            )
        return head

    async def submit_commands(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        command_id: UUID,
        observed_sequence: int,
        observed_room_epoch: UUID,
        commands: Sequence[ProjectCommand],
        require_exact_sequence: bool = False,
        register_artifact: RegisterArtifact | None = None,
    ) -> CommandSubmission:
        """Accept one ordered batch against the head, or reject the whole of it.

        The batch is signed over its commands, the sequence the client read and the
        room epoch it read. A repeat of that promise replays the receipt; a different
        promise under the same id is refused. Callers deriving a command from
        other graph state can require the exact head they observed.

        The registration callback stages only the prepared artifact's database
        changes in the borrowed transaction. It performs no external I/O or
        commit and is never called on replay or validation failure.
        """

        if not commands:
            raise CollaborationCommandRejectedError(
                code="empty_batch",
                message="Project command batch must not be empty",
            )
        batch = tuple(commands)
        async with self._transaction() as uow:
            await self._authorize(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.EDIT_PROJECT,
                operation="collaboration.command.submit",
                resource_id=str(project_id),
            )
            await self._project_or_raise(uow, workspace_id, project_id)
            digest = self._digest(
                workspace_id=workspace_id,
                project_id=project_id,
                actor_user_id=actor.user_id,
                room_epoch=observed_room_epoch,
                observed_sequence=observed_sequence,
                commands=batch,
            )
            existing = await uow.collaboration.get_receipt(
                workspace_id,
                project_id,
                command_id,
            )
            if existing is not None and existing.command_hmac != digest:
                # Cheap pre-check before anything is locked: a reused id whose payload
                # differs is a client bug, whatever the head says. An identical
                # payload still has to be read again under the head lock below.
                raise self._reject(
                    CollaborationIdempotencyMismatchError(
                        workspace_id=workspace_id,
                        graph_id=project_id,
                        command_id=command_id,
                    ),
                    actor=actor,
                    workspace_id=workspace_id,
                    operation="collaboration.command.submit",
                    error_code="idempotency_mismatch",
                    resource_id=str(project_id),
                )

            head = await uow.collaboration.lock_head(workspace_id, project_id)
            if head is None:
                raise MissingProjectHeadError(
                    workspace_id=workspace_id, project_id=project_id
                )
            # The receipt is re-read with the head row held. Two submissions of one
            # command id arrive together, both see no receipt before the lock, and the
            # one that waits would otherwise insert a second receipt and be refused by
            # the primary key. Holding the head makes the first acceptance visible to
            # the second, so a concurrent retry replays instead of failing.
            accepted_already = await uow.collaboration.get_receipt(
                workspace_id,
                project_id,
                command_id,
            )
            if accepted_already is not None:
                if not hmac.compare_digest(accepted_already.command_hmac, digest):
                    raise self._reject(
                        CollaborationIdempotencyMismatchError(
                            workspace_id=workspace_id,
                            graph_id=project_id,
                            command_id=command_id,
                        ),
                        actor=actor,
                        workspace_id=workspace_id,
                        operation="collaboration.command.submit",
                        error_code="idempotency_mismatch",
                        resource_id=str(project_id),
                    )
                return CommandSubmission(
                    head=head,
                    receipt=accepted_already.model_copy(
                        update={"outcome": CommandReceiptOutcome.IDEMPOTENT_REPLAY}
                    ),
                )
            if head.room_epoch != observed_room_epoch or (
                head.collaboration_sequence < observed_sequence
            ):
                raise self._head_moved(
                    actor=actor,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    head=head,
                    expected_sequence=observed_sequence,
                )
            if head.collaboration_sequence > observed_sequence and (
                require_exact_sequence or command_requires_exact_sequence(batch)
            ):
                raise self._head_moved(
                    actor=actor,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    head=head,
                    expected_sequence=observed_sequence,
                )

            submission = self._prepare_batch(
                actor=actor,
                head=head,
                command_id=command_id,
                batch=batch,
                digest=digest,
            )
            await self._stage_batch(
                uow,
                actor=actor,
                submission=submission,
                operation="collaboration.command.submit",
                batch=batch,
                register_artifact=register_artifact,
            )
            await uow.commit()
            return submission

    async def submit_review_decisions(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        graph_id: str,
        node_id: str,
        observed_sequence: int,
        observed_room_epoch: UUID,
        artifact: ArtifactObject,
        register_artifact: RegisterArtifact,
    ) -> tuple[CommandSubmission, InGraphCommand]:
        """Bind one server-authored review table at the exact head it was built for.

        The reviewer cannot supply an origin or any other command. Construct
        that one binding from the locked document and the new artifact.
        The registration callback has the same contract as on submit_commands.
        """

        operation = "reviews.decisions.submit"
        async with self._transaction() as uow:
            access = await self._authorize(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.SUBMIT_DECISIONS,
                operation=operation,
                resource_id=str(project_id),
            )
            try:
                access.require(WorkspaceCapability.VIEW_PROJECT)
                access.require(WorkspaceCapability.VIEW_ARTIFACTS)
                if actor.personal_access_token_id is not None:
                    raise CapabilityDeniedError(
                        capability=WorkspaceCapability.SUBMIT_DECISIONS.value,
                        workspace_id=workspace_id,
                        user_id=actor.user_id,
                    )
            except CapabilityDeniedError as exc:
                raise self._reject(
                    exc,
                    actor=actor,
                    workspace_id=workspace_id,
                    operation=operation,
                    error_code="capability_denied",
                    resource_id=str(project_id),
                ) from exc
            await self._project_or_raise(uow, workspace_id, project_id)
            head = await uow.collaboration.lock_head(workspace_id, project_id)
            if head is None:
                raise MissingProjectHeadError(
                    workspace_id=workspace_id, project_id=project_id
                )
            if (
                head.room_epoch != observed_room_epoch
                or head.collaboration_sequence != observed_sequence
            ):
                raise self._head_moved(
                    actor=actor,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    head=head,
                    expected_sequence=observed_sequence,
                )
            try:
                command = _review_origin_command(
                    head, graph_id, node_id, artifact, actor
                )
            except CollaborationCommandRejectedError as exc:
                raise self._reject(
                    exc,
                    actor=actor,
                    workspace_id=workspace_id,
                    operation=operation,
                    error_code=exc.error_code,
                    resource_id=str(project_id),
                ) from exc
            digest = self._digest(
                workspace_id=workspace_id,
                project_id=project_id,
                actor_user_id=actor.user_id,
                room_epoch=observed_room_epoch,
                observed_sequence=observed_sequence,
                commands=(command,),
            )
            submission = self._prepare_batch(
                actor=actor,
                head=head,
                command_id=uuid4(),
                batch=(command,),
                digest=digest,
            )
            await self._stage_batch(
                uow,
                actor=actor,
                submission=submission,
                operation=operation,
                batch=(command,),
                register_artifact=register_artifact,
            )
            await uow.commit()
            return submission, command

    def _prepare_batch(
        self,
        *,
        actor: ActorContext,
        head: ProjectHead,
        command_id: UUID,
        batch: tuple[ProjectCommand, ...],
        digest: bytes,
    ) -> CommandSubmission:
        next_name, next_document = apply_project_commands(
            name=head.name,
            document=head.document,
            commands=batch,
        )
        # Do not mutate a repository's live object while preparing the write.
        head = replace(head)
        head.apply_accepted_batch(name=next_name, document=next_document)
        receipt = ProjectCommandReceipt(
            workspace_id=head.workspace_id,
            project_id=head.project_id,
            command_id=command_id,
            command_hmac=digest,
            hmac_key_version=self._command_hmac_key_version,
            actor_kind=CollaborationActorKind.USER,
            actor_user_id=actor.user_id,
            room_epoch=head.room_epoch,
            accepted_sequence=head.collaboration_sequence,
            outcome=CommandReceiptOutcome.ACCEPTED,
        )
        return CommandSubmission(head=head, receipt=receipt)

    async def _stage_batch(
        self,
        uow: CollaborationUnitOfWorkPort,
        *,
        actor: ActorContext,
        submission: CommandSubmission,
        operation: str,
        register_artifact: RegisterArtifact | None,
        batch: tuple[ProjectCommand, ...],
    ) -> None:
        if register_artifact is not None:
            if not isinstance(uow, ArtifactCollaborationUnitOfWorkPort):
                raise TypeError(
                    "Registering an artifact requires an artifact repository"
                )
            staged = await register_artifact(uow)
            # A registration may only accompany the origin it supplies. A
            # mismatched callback must roll back together with the whole batch.
            if staged.workspace_id != submission.head.workspace_id or not any(
                isinstance(command, InGraphCommand)
                and isinstance(command.command, AddOriginCommand | UpdateOriginCommand)
                and command.command.origin.value == staged.ref()
                for command in batch
            ):
                raise ValueError("The staged artifact does not match the command batch")
        head, receipt = submission
        await uow.collaboration.save_head(head)
        await uow.collaboration.add_receipt(receipt)
        await self._success(
            uow,
            actor=actor,
            workspace_id=head.workspace_id,
            operation=operation,
            resource_id=str(head.project_id),
        )

    async def checkpoint(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        expected_sequence: int,
        expected_room_epoch: UUID,
    ) -> CheckpointOutcome:
        """Snapshot the head as the next immutable Project checkpoint.

        Checkpointing is idempotent for a state already snapshotted: an already
        fully-checkpointed head returns the revision it is level with rather than
        appending a second copy of the same document.
        """

        async with self._transaction() as uow:
            await self._authorize(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.CHECKPOINT_PROJECT,
                operation="collaboration.checkpoint",
                resource_id=str(project_id),
            )
            await self._project_or_raise(uow, workspace_id, project_id)
            head = await uow.collaboration.lock_head(workspace_id, project_id)
            if head is None:
                raise MissingProjectHeadError(
                    workspace_id=workspace_id, project_id=project_id
                )
            if (
                head.room_epoch != expected_room_epoch
                or head.collaboration_sequence != expected_sequence
            ):
                raise self._head_moved(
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
                await self._append_checkpoint(uow, head)
                await self._success(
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
        return _AppendedCheckpoint(head=head, revision=revision)

    async def checkpoint_head_if_needed(
        self, *, workspace_id: UUID, project_id: UUID
    ) -> CheckpointOutcome | None:
        """Snapshot the current authoritative head for the owning server."""

        async with self._transaction() as uow:
            head = await uow.collaboration.lock_head(workspace_id, project_id)
            if head is None or head.is_fully_checkpointed:
                return None

            await self._append_checkpoint(uow, head)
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
        return _AppendedCheckpoint(head=head, revision=head.checkpoint_revision)

    async def _append_checkpoint(
        self, uow: CollaborationUnitOfWorkPort, head: ProjectHead
    ) -> None:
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

    async def restore_checkpoint(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        revision: int,
        expected_room_epoch: UUID,
        expected_sequence: int,
    ) -> CheckpointOutcome:
        """Make a retained checkpoint the current state, as a new checkpoint.

        Checkpoints are append-only, so restoring does not erase the history that
        followed: the restored document is written forward as a new revision. The room
        epoch is reset so every participant has to rehydrate the restored document, and
        uncheckpointed draft work is refused rather than silently discarded.
        """

        async with self._transaction() as uow:
            await self._authorize(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.CHECKPOINT_PROJECT,
                operation="collaboration.checkpoint.restore",
                resource_id=str(project_id),
            )
            await self._project_or_raise(uow, workspace_id, project_id)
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
                raise self._head_moved(
                    actor=actor,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    head=head,
                    expected_sequence=expected_sequence,
                )
            if not head.is_fully_checkpointed:
                raise self._uncheckpointed(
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
                await self._success(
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
        return _AppendedCheckpoint(head=reopened, revision=restored_revision)

    async def copy_project(
        self,
        *,
        actor: ActorContext,
        source_workspace_id: UUID,
        source_project_id: UUID,
        target_workspace_id: UUID,
        expected_room_epoch: UUID,
        expected_sequence: int,
        command_id: UUID | None = None,
        project_id: UUID | None = None,
        name: str | None = None,
    ) -> ProjectCopy:
        """Copy a Project's current head, into its own Workspace or another one.

        The caller needs ``view_project`` where the copy comes from and
        ``create_project`` where it goes. A copy into another Workspace has every
        Graph sanitized: workspace-scoped references cannot travel, so the files
        wired into it, the uploads in node settings and Agent links to Library
        items are left behind. A duplicate inside one Workspace crosses no tenancy
        line, so it keeps all of them, and its first Run reuses the results the
        Workspace already stored. The source head must still be where the caller
        read it, so a copy never takes a draft the source has moved on from.
        """

        self._require_id_pair(project_id=project_id, command_id=command_id)
        async with self._transaction() as uow:
            await self._authorize_pair(
                uow,
                actor=actor,
                requirements=(
                    (source_workspace_id, WorkspaceCapability.VIEW_PROJECT),
                    (target_workspace_id, WorkspaceCapability.CREATE_PROJECT),
                ),
                operation="collaboration.project.copy",
                resource_id=str(source_project_id),
            )
            await self._project_or_raise(uow, source_workspace_id, source_project_id)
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
                raise self._head_moved(
                    actor=actor,
                    workspace_id=source_workspace_id,
                    project_id=source_project_id,
                    head=source_head,
                    expected_sequence=expected_sequence,
                )

            copied_document = (
                source_head.document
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
            replay = await self._opening_replay(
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
            receipt = await self._stage_opening_receipt(
                uow,
                actor=actor,
                workspace_id=target_workspace_id,
                project_id=project.id,
                head=staged.head,
                commands=opening_batch,
                command_id=command_id,
            )
            await self._success(
                uow,
                actor=actor,
                workspace_id=target_workspace_id,
                operation="collaboration.project.copy",
                resource_id=str(project.id),
            )
            await uow.commit()
        return ProjectCopy(project=staged.project, head=staged.head, receipt=receipt)

    async def import_project(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        name: str,
        document: ProjectDocument,
        project_id: UUID | None = None,
        command_id: UUID | None = None,
    ) -> ProjectImport:
        """Create a new Project from a portable multi-graph ProjectDocument.

        Sanitizes workspace- and deployment-local references on entry (defense in
        depth), requires at least one Graph, and stages checkpoint 1, the head, and
        the checkpoint mapping atomically. Pass ``project_id`` and ``command_id``
        together to make retries idempotent.
        """

        self._require_id_pair(project_id=project_id, command_id=command_id)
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
        async with self._transaction() as uow:
            access = await self._authorize(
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
                raise self._reject(
                    exc,
                    actor=actor,
                    workspace_id=workspace_id,
                    operation="collaboration.project.import",
                    error_code="capability_denied",
                    resource_id=str(project.id),
                ) from exc

            replay = await self._opening_replay(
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
            receipt = await self._stage_opening_receipt(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                project_id=project.id,
                head=staged.head,
                commands=opening_batch,
                command_id=command_id,
            )
            await self._success(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                operation="collaboration.project.import",
                resource_id=str(project.id),
            )
            await uow.commit()
        return ProjectImport(project=staged.project, head=staged.head, receipt=receipt)

    async def delete_project(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        expected_room_epoch: UUID | None = None,
        expected_sequence: int | None = None,
    ) -> None:
        """Close a room and remove the Project. Its retained checkpoints go with it.

        With the sequence the caller read, the caller is saying "delete what I am
        looking at" and a moved head stops it. Without one, uncheckpointed draft work
        is refused instead of discarded.
        """

        async with self._transaction() as uow:
            await self._authorize(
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
                    raise self._head_moved(
                        actor=actor,
                        workspace_id=workspace_id,
                        project_id=project_id,
                        head=head,
                        expected_sequence=expected_sequence,
                    )
            elif not head.is_fully_checkpointed:
                raise self._uncheckpointed(
                    actor=actor,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    head=head,
                )
            await uow.collaboration.remove_head(workspace_id, project_id)
            await uow.projects.remove(workspace_id, project)
            await self._success(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                operation="collaboration.project.delete",
                resource_id=str(project_id),
            )
            await uow.commit()

    async def _project_or_raise(
        self,
        unit_of_work: CollaborationUnitOfWorkPort,
        workspace_id: UUID,
        project_id: UUID,
    ) -> Project:
        """Tenancy before anything else: this Workspace has no such Project."""

        project = await unit_of_work.projects.get(workspace_id, project_id)
        if project is None:
            raise NotFoundError("Project", str(project_id))
        return project

    def _require_id_pair(
        self,
        *,
        project_id: UUID | None,
        command_id: UUID | None,
    ) -> None:
        """A replayable opening needs an id the retry can find the receipt under."""

        if command_id is not None and project_id is None:
            raise ValueError(
                "A command id replays only when the caller also fixes project_id"
            )

    def _digest(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        actor_user_id: UUID | None,
        room_epoch: UUID,
        observed_sequence: int,
        commands: Sequence[ProjectCommand],
    ) -> bytes:
        return command_hmac_digest(
            self._command_hmac_key,
            key_version=self._command_hmac_key_version,
            workspace_id=workspace_id,
            project_id=project_id,
            actor_user_id=actor_user_id,
            room_epoch=room_epoch,
            observed_sequence=observed_sequence,
            commands=commands,
        )

    async def _opening_replay(
        self,
        unit_of_work: CollaborationUnitOfWorkPort,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        name: str,
        commands: Sequence[ProjectCommand],
        command_id: UUID | None,
        operation: str,
    ) -> ProjectCreation | None:
        """The Project an already-accepted opening created, or ``None``.

        The room epoch is written here rather than read from the client, so a retry
        re-signs with the epoch stored in the receipt: what has to match is the
        payload, the actor and the sequence, not a fresh random epoch.
        """

        if command_id is None:
            return None
        existing = await unit_of_work.collaboration.get_receipt(
            workspace_id,
            project_id,
            command_id,
        )
        if existing is None:
            return None
        head = await unit_of_work.collaboration.get_head(workspace_id, project_id)
        project = await unit_of_work.projects.get(workspace_id, project_id)
        if head is None or project is None:
            raise MissingProjectHeadError(
                workspace_id=workspace_id, project_id=project_id
            )
        digest = self._digest(
            workspace_id=workspace_id,
            project_id=project_id,
            actor_user_id=actor.user_id,
            room_epoch=existing.room_epoch,
            observed_sequence=0,
            commands=commands,
        )
        if not hmac.compare_digest(existing.command_hmac, digest) or head.name != name:
            raise self._reject(
                CollaborationIdempotencyMismatchError(
                    workspace_id=workspace_id,
                    graph_id=project_id,
                    command_id=command_id,
                ),
                actor=actor,
                workspace_id=workspace_id,
                operation=operation,
                error_code="idempotency_mismatch",
                resource_id=str(project_id),
            )
        return ProjectCreation(
            project=project,
            head=head,
            receipt=existing.model_copy(
                update={"outcome": CommandReceiptOutcome.IDEMPOTENT_REPLAY}
            ),
        )

    async def _stage_opening_receipt(
        self,
        unit_of_work: CollaborationUnitOfWorkPort,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        head: ProjectHead,
        commands: Sequence[ProjectCommand],
        command_id: UUID | None,
    ) -> ProjectCommandReceipt | None:
        """Record the batch an opening accepted, when the caller gave a command id."""

        if command_id is None:
            return None
        receipt = ProjectCommandReceipt(
            workspace_id=workspace_id,
            project_id=project_id,
            command_id=command_id,
            command_hmac=self._digest(
                workspace_id=workspace_id,
                project_id=project_id,
                actor_user_id=actor.user_id,
                room_epoch=head.room_epoch,
                observed_sequence=0,
                commands=commands,
            ),
            hmac_key_version=self._command_hmac_key_version,
            actor_kind=CollaborationActorKind.USER,
            actor_user_id=actor.user_id,
            room_epoch=head.room_epoch,
            accepted_sequence=head.collaboration_sequence,
            outcome=CommandReceiptOutcome.ACCEPTED,
        )
        await unit_of_work.collaboration.add_receipt(receipt)
        return receipt

    async def _authorize(
        self,
        unit_of_work: CollaborationUnitOfWorkPort,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        capability: WorkspaceCapability,
        operation: str,
        resource_id: str | None,
    ) -> WorkspaceAccess:
        try:
            return await authorize_workspace(
                unit_of_work.identity,
                actor=actor,
                workspace_id=workspace_id,
                capability=capability,
            )
        except (UserDisabledError, NotFoundError, CapabilityDeniedError) as exc:
            raise self._reject(
                exc,
                actor=actor,
                workspace_id=workspace_id,
                operation=operation,
                error_code=_rejection_code(exc),
                resource_id=resource_id,
            ) from exc

    async def _authorize_pair(
        self,
        unit_of_work: CollaborationUnitOfWorkPort,
        *,
        actor: ActorContext,
        requirements: Sequence[tuple[UUID, WorkspaceCapability]],
        operation: str,
        resource_id: str | None,
    ) -> None:
        """Authorize both ends of a copy in a stable order, so they cannot deadlock."""

        for workspace_id, capability in sorted(
            requirements, key=lambda requirement: str(requirement[0])
        ):
            await self._authorize(
                unit_of_work,
                actor=actor,
                workspace_id=workspace_id,
                capability=capability,
                operation=operation,
                resource_id=resource_id,
            )

    def _head_moved(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        head: ProjectHead,
        expected_sequence: int,
    ) -> _Rejected:
        return self._reject(
            CollaborationHeadConflictError(
                workspace_id=workspace_id,
                graph_id=project_id,
                expected_sequence=expected_sequence,
                actual_sequence=head.collaboration_sequence,
                room_epoch=head.room_epoch,
            ),
            actor=actor,
            workspace_id=workspace_id,
            operation="collaboration.head.conflict",
            error_code="head_moved",
            resource_id=str(project_id),
        )

    def _uncheckpointed(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        head: ProjectHead,
    ) -> _Rejected:
        return self._reject(
            CollaborationUncheckpointedError(
                workspace_id=workspace_id,
                graph_id=project_id,
                head_sequence=head.collaboration_sequence,
                checkpoint_sequence=head.checkpoint_sequence,
            ),
            actor=actor,
            workspace_id=workspace_id,
            operation="collaboration.head.uncheckpointed",
            error_code="uncheckpointed_head",
            resource_id=str(project_id),
        )

    def _reject(
        self,
        reason: Exception,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        operation: str,
        error_code: str,
        resource_id: str | None,
    ) -> _Rejected:
        return _Rejected(
            reason,
            self._audit_event(
                actor=actor,
                workspace_id=workspace_id,
                operation=operation,
                outcome=SecurityAuditOutcome.FAILURE,
                resource_id=resource_id,
                error_code=error_code,
            ),
        )

    async def _success(
        self,
        unit_of_work: CollaborationUnitOfWorkPort,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        operation: str,
        resource_id: str,
    ) -> None:
        await unit_of_work.security_audit.add(
            self._audit_event(
                actor=actor,
                workspace_id=workspace_id,
                operation=operation,
                outcome=SecurityAuditOutcome.SUCCESS,
                resource_id=resource_id,
            )
        )

    def _audit_event(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        operation: str,
        outcome: SecurityAuditOutcome,
        resource_id: str | None,
        error_code: str | None = None,
    ) -> SecurityAuditEvent:
        """Metadata-only: never a command body, a config value or a secret."""

        return SecurityAuditEvent(
            actor_kind=SecurityAuditActorKind.AUTHENTICATED,
            user_id=actor.user_id,
            credential_reference=actor.credential_reference,
            workspace_id=workspace_id,
            operation=operation,
            outcome=outcome,
            resource_type="project",
            resource_id=resource_id,
            error_code=error_code,
        )


def _review_origin_command(
    head: ProjectHead,
    graph_id: str,
    node_id: str,
    artifact: ArtifactObject,
    actor: ActorContext,
) -> InGraphCommand:
    """A reviewer may advance only the review step's cardless decisions input."""

    def rejected() -> CollaborationCommandRejectedError:
        return CollaborationCommandRejectedError(
            code="invalid_review_target",
            message="This input cannot accept review decisions",
        )

    if (
        artifact.workspace_id != head.workspace_id
        or artifact.ref().key() != TABLE_DATA.key
        or not artifact.sha256
        or artifact.metadata.get("authored_by") != "user"
        or artifact.metadata.get("authored_by_user_id") != str(actor.user_id)
    ):
        raise rejected()
    try:
        document = head.document.get_graph(graph_id).document
    except UnknownGraphError as exc:
        raise rejected() from exc
    node = next((node for node in document.nodes if node.id == node_id), None)
    if (
        node is None
        or node.kind != "builtin"
        or node.operator_id != "table.apply_decisions"
        or node.operator_version != 1
    ):
        raise rejected()
    if any(
        edge.to_node == node_id and edge.to_port == "decisions"
        for edge in document.edges
    ):
        raise rejected()
    origins = [
        origin
        for origin in document.origins
        if origin.to_node == node_id and origin.to_port == "decisions"
    ]
    parent = artifact.metadata.get("derived_from_artifact_id")
    if not origins:
        if parent is not None:
            raise rejected()
        return InGraphCommand(
            graph_id=graph_id,
            command=AddOriginCommand(
                origin=GraphOrigin(
                    id=f"decisions-{uuid4().hex[:12]}",
                    to_node=node_id,
                    to_port="decisions",
                    value=artifact.ref(),
                )
            ),
        )
    prior = origins[0]
    if (
        len(origins) != 1
        or prior.to_plug is not None
        or prior.collection_mode != "direct"
        or prior.conversion_path
        or any(prior.source_card_ids or ())
        or not isinstance(prior.value, ArtifactRef)
        or prior.value.key() != TABLE_DATA.key
        or str(prior.value.artifact_id) != parent
    ):
        raise rejected()
    return InGraphCommand(
        graph_id=graph_id,
        command=UpdateOriginCommand(
            origin=prior.model_copy(update={"value": artifact.ref()}),
            expected_origin=prior,
        ),
    )


def _rejection_code(exc: Exception) -> str:
    if isinstance(exc, UserDisabledError):
        return "disabled_user"
    if isinstance(exc, NotFoundError):
        return "not_found"
    return "capability_denied"


__all__ = [
    "CheckpointOutcome",
    "CollaborationService",
    "CommandSubmission",
    "ProjectCopy",
    "ProjectCreation",
    "ProjectImport",
    "RegisterArtifact",
]
