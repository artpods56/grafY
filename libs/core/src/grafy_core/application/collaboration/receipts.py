"""Command signatures and the receipts that make a command id a promise."""

import hmac
from collections.abc import Sequence
from uuid import UUID

from grafy_core.application.collaboration.guard import reject
from grafy_core.application.collaboration.outcomes import ProjectCreation
from grafy_core.domain.collaboration import (
    CollaborationActorKind,
    CommandReceiptOutcome,
    ProjectCommand,
    ProjectCommandReceipt,
    ProjectHead,
    command_hmac_digest,
)
from grafy_core.domain.errors import (
    CollaborationIdempotencyMismatchError,
    MissingProjectHeadError,
)
from grafy_core.domain.identity import ActorContext
from grafy_core.ports.collaboration import CollaborationUnitOfWorkPort


class CommandSigner:
    """Signs a batch with the current command HMAC key and writes its receipt."""

    def __init__(self, *, key: bytes, key_version: int) -> None:
        if not key:
            raise ValueError("Command HMAC key must not be empty")
        if key_version < 1:
            raise ValueError("Command HMAC key version must be at least 1")
        self._key = key
        self._key_version = key_version

    def digest(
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
            self._key,
            key_version=self._key_version,
            workspace_id=workspace_id,
            project_id=project_id,
            actor_user_id=actor_user_id,
            room_epoch=room_epoch,
            observed_sequence=observed_sequence,
            commands=commands,
        )

    def accepted_receipt(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        command_id: UUID,
        digest: bytes,
        room_epoch: UUID,
        accepted_sequence: int,
    ) -> ProjectCommandReceipt:
        """The receipt of a batch a user's command id has just been accepted for."""

        return ProjectCommandReceipt(
            workspace_id=workspace_id,
            project_id=project_id,
            command_id=command_id,
            command_hmac=digest,
            hmac_key_version=self._key_version,
            actor_kind=CollaborationActorKind.USER,
            actor_user_id=actor.user_id,
            room_epoch=room_epoch,
            accepted_sequence=accepted_sequence,
            outcome=CommandReceiptOutcome.ACCEPTED,
        )


def replayed(receipt: ProjectCommandReceipt) -> ProjectCommandReceipt:
    """The stored receipt as a retry of the same promise sees it."""

    return receipt.model_copy(
        update={"outcome": CommandReceiptOutcome.IDEMPOTENT_REPLAY}
    )


async def opening_replay(
    signer: CommandSigner,
    uow: CollaborationUnitOfWorkPort,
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
    existing = await uow.collaboration.get_receipt(
        workspace_id,
        project_id,
        command_id,
    )
    if existing is None:
        return None
    head = await uow.collaboration.get_head(workspace_id, project_id)
    project = await uow.projects.get(workspace_id, project_id)
    if head is None or project is None:
        raise MissingProjectHeadError(workspace_id=workspace_id, project_id=project_id)
    digest = signer.digest(
        workspace_id=workspace_id,
        project_id=project_id,
        actor_user_id=actor.user_id,
        room_epoch=existing.room_epoch,
        observed_sequence=0,
        commands=commands,
    )
    if not hmac.compare_digest(existing.command_hmac, digest) or head.name != name:
        raise reject(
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
    return ProjectCreation(project=project, head=head, receipt=replayed(existing))


async def stage_opening_receipt(
    signer: CommandSigner,
    uow: CollaborationUnitOfWorkPort,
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
    receipt = signer.accepted_receipt(
        actor=actor,
        workspace_id=workspace_id,
        project_id=project_id,
        command_id=command_id,
        digest=signer.digest(
            workspace_id=workspace_id,
            project_id=project_id,
            actor_user_id=actor.user_id,
            room_epoch=head.room_epoch,
            observed_sequence=0,
            commands=commands,
        ),
        room_epoch=head.room_epoch,
        accepted_sequence=head.collaboration_sequence,
    )
    await uow.collaboration.add_receipt(receipt)
    return receipt
