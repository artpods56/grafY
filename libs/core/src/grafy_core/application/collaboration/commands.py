"""Command staging: one ordered batch goes in against the head, or none of it does."""

import hmac
from collections.abc import Sequence
from dataclasses import replace
from uuid import UUID

from grafy_core.application.collaboration.guard import (
    CollaborationGuard,
    authorize,
    head_moved,
    project_or_raise,
    record_success,
    reject,
)
from grafy_core.application.collaboration.outcomes import (
    CommandSubmission,
    RegisterArtifact,
)
from grafy_core.application.collaboration.receipts import CommandSigner, replayed
from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence
from grafy_core.domain.collaboration import (
    AddNodeCommand,
    AddOriginCommand,
    DuplicateNodesCommand,
    ProjectCommand,
    ProjectHead,
    UpdateOriginCommand,
    apply_project_commands,
    command_requires_exact_sequence,
)
from grafy_core.domain.errors import (
    CollaborationCommandRejectedError,
    CollaborationIdempotencyMismatchError,
    MissingProjectHeadError,
)
from grafy_core.domain.graph_documents import CanvasNodeDraft
from grafy_core.domain.identity import ActorContext, WorkspaceCapability
from grafy_core.kernel.expansion import UninvocableGraphError
from grafy_core.kernel.interface import CanvasInterfaces, PortResolver
from grafy_core.kernel.project import CALL_NODE_KIND, CanvasDocument
from grafy_core.ports.collaboration import (
    ArtifactCollaborationUnitOfWorkPort,
    CollaborationUnitOfWorkPort,
)


class CommandSubmitter:
    """Accepts client command batches under their signed promise."""

    def __init__(
        self,
        guard: CollaborationGuard,
        signer: CommandSigner,
        ports: PortResolver | None = None,
    ) -> None:
        self._guard = guard
        self._signer = signer
        self._ports = ports

    async def submit(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        command_id: UUID,
        observed_sequence: int,
        observed_room_epoch: UUID,
        commands: Sequence[ProjectCommand],
        require_exact_sequence: bool,
        register_artifact: RegisterArtifact | None,
    ) -> CommandSubmission:
        if not commands:
            raise CollaborationCommandRejectedError(
                code="empty_batch",
                message="Project command batch must not be empty",
            )
        batch = tuple(commands)
        async with self._guard.transaction() as uow:
            await authorize(
                uow,
                actor=actor,
                workspace_id=workspace_id,
                capability=WorkspaceCapability.EDIT_PROJECT,
                operation="collaboration.command.submit",
                resource_id=str(project_id),
            )
            await project_or_raise(uow, workspace_id, project_id)
            digest = self._signer.digest(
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
                raise reject(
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
                    raise reject(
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
                return CommandSubmission(head=head, receipt=replayed(accepted_already))
            if head.room_epoch != observed_room_epoch or (
                head.collaboration_sequence < observed_sequence
            ):
                raise head_moved(
                    actor=actor,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    head=head,
                    expected_sequence=observed_sequence,
                )
            if head.collaboration_sequence > observed_sequence and (
                require_exact_sequence or command_requires_exact_sequence(batch)
            ):
                raise head_moved(
                    actor=actor,
                    workspace_id=workspace_id,
                    project_id=project_id,
                    head=head,
                    expected_sequence=observed_sequence,
                )

            submission = prepare_batch(
                self._signer,
                actor=actor,
                head=head,
                command_id=command_id,
                batch=batch,
                digest=digest,
            )
            if self._ports is not None:
                _refuse_uninvocable_calls(batch, submission.head.document, self._ports)
            await stage_batch(
                uow,
                actor=actor,
                submission=submission,
                operation="collaboration.command.submit",
                batch=batch,
                register_artifact=register_artifact,
            )
            await uow.commit()
            return submission


def prepare_batch(
    signer: CommandSigner,
    *,
    actor: ActorContext,
    head: ProjectHead,
    command_id: UUID,
    batch: tuple[ProjectCommand, ...],
    digest: bytes,
) -> CommandSubmission:
    """The head an accepted batch leaves behind, and its receipt. Writes nothing."""

    next_name, next_document = apply_project_commands(
        name=head.name,
        document=head.document,
        commands=batch,
    )
    # Do not mutate a repository's live object while preparing the write.
    head = replace(head)
    head.apply_accepted_batch(name=next_name, document=next_document)
    receipt = signer.accepted_receipt(
        actor=actor,
        workspace_id=head.workspace_id,
        project_id=head.project_id,
        command_id=command_id,
        digest=digest,
        room_epoch=head.room_epoch,
        accepted_sequence=head.collaboration_sequence,
    )
    return CommandSubmission(head=head, receipt=receipt)


def _refuse_uninvocable_calls(
    batch: tuple[ProjectCommand, ...],
    document: CanvasDocument,
    ports: PortResolver,
) -> None:
    """Refuse a new call of a Graph that runs on the canvas but not as one step.

    The Graph is read as the whole batch leaves it, so a batch may draw a Graph and
    call it. A call that is already there stays when its Graph stops being callable:
    it reports the reason instead of running (ADR 0041).
    """
    added: list[CanvasNodeDraft] = []
    for command in batch:
        if isinstance(command, AddNodeCommand):
            added.append(command.node)
        elif isinstance(command, DuplicateNodesCommand):
            added.extend(duplicate.node for duplicate in command.duplicates)
    standing = {node.id for node in document.nodes}
    callee_ids = [
        node.operator_id
        for node in added
        if node.kind == CALL_NODE_KIND and node.id in standing
    ]
    if not callee_ids:
        return
    interfaces = CanvasInterfaces(document, ports)
    for graph_id in dict.fromkeys(callee_ids):
        issues = interfaces.issues(graph_id)
        if issues:
            raise CollaborationCommandRejectedError(
                code="uninvocable_graph",
                message=str(UninvocableGraphError(graph_id, issues)),
            )


def _supplied_artifacts(batch: tuple[ProjectCommand, ...]) -> list[ArtifactRef]:
    """Every artifact an origin of this batch holds, alone or as an item of a list."""
    supplied: list[ArtifactRef] = []
    for command in batch:
        if not isinstance(command, AddOriginCommand | UpdateOriginCommand):
            continue
        value = command.origin.value
        if isinstance(value, ArtifactRefSequence):
            supplied.extend(value.item_refs)
        else:
            supplied.append(value)
    return supplied


async def stage_batch(
    uow: CollaborationUnitOfWorkPort,
    *,
    actor: ActorContext,
    submission: CommandSubmission,
    operation: str,
    register_artifact: RegisterArtifact | None,
    batch: tuple[ProjectCommand, ...],
) -> None:
    """Stage a prepared batch, its receipt and its audit. The caller commits."""

    if register_artifact is not None:
        if not isinstance(uow, ArtifactCollaborationUnitOfWorkPort):
            raise TypeError("Registering an artifact requires an artifact repository")
        staged = await register_artifact(uow)
        # A registration may only accompany the origin it supplies. A
        # mismatched callback must roll back together with the whole batch.
        supplied = _supplied_artifacts(batch)
        if (
            staged.workspace_id != submission.head.workspace_id
            or staged.ref() not in supplied
        ):
            raise ValueError("The staged artifact does not match the command batch")
    head, receipt = submission
    await uow.collaboration.save_head(head)
    await uow.collaboration.add_receipt(receipt)
    await record_success(
        uow,
        actor=actor,
        workspace_id=head.workspace_id,
        operation=operation,
        resource_id=str(head.project_id),
    )
