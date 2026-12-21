"""The collaborative life of a Project: head, command batches, checkpoints (ADR 0020).

One Project, one room, one command sequence. :class:`CollaborationService` is the only
writer of a Project head: it opens rooms (``create_project``, ``copy_project``,
``import_project``), accepts command batches (``submit_commands``), records immutable
snapshots (``checkpoint``), brings a retained checkpoint back as the current state
(``restore_checkpoint``) and closes rooms (``delete_project``).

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

Each concern has one owner module: ``guard`` (authorization, the transaction and the
audit of refusals), ``receipts`` (command signatures and receipts), ``commands``
(batch staging), ``review`` (binding review decisions), ``checkpoints`` (snapshots and
restore) and ``rooms`` (opening, reading and closing a Project).
"""

from collections.abc import Callable, Sequence
from uuid import UUID

from grafy_core.application.collaboration.checkpoints import Checkpoints
from grafy_core.application.collaboration.commands import CommandSubmitter
from grafy_core.application.collaboration.guard import CollaborationGuard
from grafy_core.application.collaboration.outcomes import (
    CheckpointOutcome,
    CommandSubmission,
    ProjectCopy,
    ProjectCreation,
    ProjectImport,
    RegisterArtifact,
)
from grafy_core.application.collaboration.receipts import CommandSigner
from grafy_core.application.collaboration.review import ReviewDecisionSubmitter
from grafy_core.application.collaboration.rooms import ProjectRooms
from grafy_core.application.project_creation import MAIN_GRAPH_ID, MAIN_GRAPH_NAME
from grafy_core.artifacts import ArtifactObject
from grafy_core.domain.projects import ProjectBrowserItem
from grafy_core.domain.collaboration import InGraphCommand, ProjectCommand, ProjectHead
from grafy_core.domain.graph_documents import GraphDocument
from grafy_core.domain.identity import ActorContext
from grafy_core.kernel.project import ProjectDocument
from grafy_core.ports.collaboration import CollaborationUnitOfWorkPort


class CollaborationService:
    """Command acceptance, checkpointing and restore for Project documents."""

    def __init__(
        self,
        uow_factory: Callable[[], CollaborationUnitOfWorkPort],
        *,
        command_hmac_key: bytes,
        command_hmac_key_version: int,
    ) -> None:
        signer = CommandSigner(
            key=command_hmac_key, key_version=command_hmac_key_version
        )
        guard = CollaborationGuard(uow_factory)
        self._rooms = ProjectRooms(guard, signer)
        self._commands = CommandSubmitter(guard, signer)
        self._reviews = ReviewDecisionSubmitter(guard, signer)
        self._checkpoints = Checkpoints(guard)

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

        return await self._rooms.create(
            actor=actor,
            workspace_id=workspace_id,
            name=name,
            graph_id=graph_id,
            graph_name=graph_name,
            graph_document=graph_document,
            project_id=project_id,
            command_id=command_id,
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

        return await self._rooms.read_head(
            actor=actor, workspace_id=workspace_id, project_id=project_id
        )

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

        return await self._commands.submit(
            actor=actor,
            workspace_id=workspace_id,
            project_id=project_id,
            command_id=command_id,
            observed_sequence=observed_sequence,
            observed_room_epoch=observed_room_epoch,
            commands=commands,
            require_exact_sequence=require_exact_sequence,
            register_artifact=register_artifact,
        )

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

        return await self._reviews.submit(
            actor=actor,
            workspace_id=workspace_id,
            project_id=project_id,
            graph_id=graph_id,
            node_id=node_id,
            observed_sequence=observed_sequence,
            observed_room_epoch=observed_room_epoch,
            artifact=artifact,
            register_artifact=register_artifact,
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

        return await self._checkpoints.checkpoint(
            actor=actor,
            workspace_id=workspace_id,
            project_id=project_id,
            expected_sequence=expected_sequence,
            expected_room_epoch=expected_room_epoch,
        )

    async def checkpoint_head_if_needed(
        self, *, workspace_id: UUID, project_id: UUID
    ) -> CheckpointOutcome | None:
        """Snapshot the current authoritative head for the owning server."""

        return await self._checkpoints.checkpoint_head_if_needed(
            workspace_id=workspace_id, project_id=project_id
        )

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

        return await self._checkpoints.restore(
            actor=actor,
            workspace_id=workspace_id,
            project_id=project_id,
            revision=revision,
            expected_room_epoch=expected_room_epoch,
            expected_sequence=expected_sequence,
        )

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

        return await self._rooms.copy(
            actor=actor,
            source_workspace_id=source_workspace_id,
            source_project_id=source_project_id,
            target_workspace_id=target_workspace_id,
            expected_room_epoch=expected_room_epoch,
            expected_sequence=expected_sequence,
            command_id=command_id,
            project_id=project_id,
            name=name,
        )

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

        return await self._rooms.import_document(
            actor=actor,
            workspace_id=workspace_id,
            name=name,
            document=document,
            project_id=project_id,
            command_id=command_id,
        )

    async def list_project_trash(
        self, *, actor: ActorContext, workspace_id: UUID
    ) -> list[ProjectBrowserItem]:
        return await self._rooms.list_project_trash(
            actor=actor, workspace_id=workspace_id
        )

    async def restore_from_trash(
        self, *, actor: ActorContext, workspace_id: UUID, project_id: UUID
    ) -> None:
        await self._rooms.restore_from_trash(
            actor=actor, workspace_id=workspace_id, project_id=project_id
        )

    async def delete_project(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
        expected_room_epoch: UUID | None = None,
        expected_sequence: int | None = None,
    ) -> None:
        """Close the room and retain the Project in its Workspace trash.

        With the sequence the caller read, the caller is saying "delete what I am
        looking at" and a moved head stops it. Without one, uncheckpointed draft work
        is refused instead of discarded.
        """

        await self._rooms.delete(
            actor=actor,
            workspace_id=workspace_id,
            project_id=project_id,
            expected_room_epoch=expected_room_epoch,
            expected_sequence=expected_sequence,
        )
