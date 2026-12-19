from asyncio import Lock, Task
from collections.abc import Collection
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import datetime
from typing import TYPE_CHECKING, Callable, Self
from uuid import UUID

if TYPE_CHECKING:
    from grafy_core.domain.uploads import Upload

from grafy_core.artifacts import ArtifactObject
from grafy_core.domain.agent_conversations import (
    AgentConversation,
    AgentConversationEvent,
)
from grafy_core.domain.agent_turns import AgentTurn
from grafy_core.domain.collaboration import (
    ProjectCheckpointMapping,
    ProjectCommandReceipt,
    ProjectHead,
)
from grafy_core.domain.library import LibraryFolder
from grafy_core.domain.projects import (
    Project,
    ProjectBrowserLocation,
    ProjectCheckpoint,
    ProjectFolder,
    ProjectOrganization,
    UserProjectState,
)
from grafy_core.domain.runs import Run
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.results import (
    InstanceHistoryEntry,
    InstancePointer,
    StoredItemResult,
    StoredResult,
)
from grafy_core.ports.output_checks import OutputCheck, OutputPortRef


def clone[T](value: T) -> T:
    return deepcopy(value)


def newest_first[T](
    rows: Collection[T], *, stamp: Callable[[T], datetime], ident: Callable[[T], UUID]
) -> list[T]:
    """Order like ``ORDER BY <stamp> DESC, id ASC``.

    Python's sort is stable, so ordering by id first and then by the timestamp
    descending leaves ids ascending inside one timestamp.
    """

    return sorted(
        sorted(rows, key=lambda row: str(ident(row))), key=stamp, reverse=True
    )


@dataclass(slots=True)
class InMemoryDataStore:
    artifacts: dict[UUID, ArtifactObject] = field(
        default_factory=dict[UUID, ArtifactObject]
    )
    uploads: dict[tuple[UUID, UUID], "Upload"] = field(
        default_factory=dict[tuple[UUID, UUID], "Upload"]
    )
    library_folders: dict[UUID, LibraryFolder] = field(
        default_factory=dict[UUID, LibraryFolder]
    )
    # (workspace_id, artifact_id) → folder_id. An artifact with no key sits at
    # the Library root, exactly like the SQL placement table.
    library_placements: dict[tuple[UUID, UUID], UUID] = field(
        default_factory=dict[tuple[UUID, UUID], UUID]
    )
    projects: dict[UUID, Project] = field(default_factory=dict[UUID, Project])
    # (workspace_id, project_id, revision). The composite key is the append-only
    # guard: a repeated revision is a lost race, never an update.
    project_checkpoints: dict[tuple[UUID, UUID, int], ProjectCheckpoint] = field(
        default_factory=dict[tuple[UUID, UUID, int], ProjectCheckpoint]
    )
    project_folders: dict[UUID, ProjectFolder] = field(
        default_factory=dict[UUID, ProjectFolder]
    )
    project_organizations: dict[tuple[UUID, UUID], ProjectOrganization] = field(
        default_factory=dict[tuple[UUID, UUID], ProjectOrganization]
    )
    user_project_states: dict[tuple[UUID, UUID, UUID], UserProjectState] = field(
        default_factory=dict[tuple[UUID, UUID, UUID], UserProjectState]
    )
    project_heads: dict[tuple[UUID, UUID], ProjectHead] = field(
        default_factory=dict[tuple[UUID, UUID], ProjectHead]
    )
    project_command_receipts: dict[tuple[UUID, UUID, UUID], ProjectCommandReceipt] = (
        field(default_factory=dict[tuple[UUID, UUID, UUID], ProjectCommandReceipt])
    )
    project_checkpoint_mappings: dict[
        tuple[UUID, UUID, UUID, int], ProjectCheckpointMapping
    ] = field(
        default_factory=dict[tuple[UUID, UUID, UUID, int], ProjectCheckpointMapping]
    )
    runs: dict[UUID, Run] = field(default_factory=dict[UUID, Run])
    # (workspace_id, conversation_id). The conversation row carries the sequence its
    # next event takes, exactly like the SQL table, so append races the same way here.
    agent_conversations: dict[tuple[UUID, UUID], AgentConversation] = field(
        default_factory=dict[tuple[UUID, UUID], AgentConversation]
    )
    # (workspace_id, conversation_id, sequence). An event is never edited in place and
    # never evicted: the sequence is the address of history.
    agent_conversation_events: dict[tuple[UUID, UUID, int], AgentConversationEvent] = (
        field(default_factory=dict[tuple[UUID, UUID, int], AgentConversationEvent])
    )
    # (turn.id). A send's receipt: keyed for a client turn id by the repository, which is
    # where "one turn at a time per conversation" and "this send was already admitted" are
    # decided, exactly as the partial unique index decides them in SQL.
    agent_turns: dict[UUID, AgentTurn] = field(default_factory=dict[UUID, AgentTurn])
    # (workspace_id, fingerprint). Two Workspaces never share a fingerprint's result.
    node_results: dict[tuple[UUID, str], StoredResult] = field(
        default_factory=dict[tuple[UUID, str], StoredResult]
    )
    pointers: dict[tuple[UUID, InstanceKey], InstancePointer] = field(
        default_factory=dict[tuple[UUID, InstanceKey], InstancePointer]
    )
    # (workspace_id, item_fingerprint). Remembered map items, append-only like
    # node_results (ADR 0027).
    map_item_results: dict[tuple[UUID, str], StoredItemResult] = field(
        default_factory=dict[tuple[UUID, str], StoredItemResult]
    )
    # (workspace_id, instance) -> output history, newest first, trimmed on append.
    instance_history: dict[tuple[UUID, InstanceKey], list[InstanceHistoryEntry]] = (
        field(
            default_factory=dict[tuple[UUID, InstanceKey], list[InstanceHistoryEntry]]
        )
    )
    # (output port, item_key). A Checked mark is replaced in place and removed
    # outright, like the SQL table: marks are not history.
    output_checks: dict[tuple[OutputPortRef, str], OutputCheck] = field(
        default_factory=dict[tuple[OutputPortRef, str], OutputCheck]
    )
    # The browser read joins identity in: which Workspaces a user can see, what
    # each is called, and what its users are called. This store holds no User or
    # Workspace aggregate, so a test states those three things outright. A user
    # with no membership entry sees no Projects, which is what a non-member sees
    # through the SQL adapter.
    workspace_locations: dict[UUID, ProjectBrowserLocation] = field(
        default_factory=dict[UUID, ProjectBrowserLocation]
    )
    workspace_packs: dict[tuple[UUID, str], tuple[datetime, UUID | None]] = field(
        default_factory=dict[tuple[UUID, str], tuple[datetime, UUID | None]]
    )
    workspace_members: dict[UUID, set[UUID]] = field(
        default_factory=dict[UUID, set[UUID]]
    )
    user_display_names: dict[UUID, str] = field(default_factory=dict[UUID, str])

    # All transactions over this store must serialize their snapshot and commit.
    transaction_lock: Lock = field(
        default_factory=Lock, init=False, repr=False, compare=False
    )
    transaction_owner: Task[object] | None = field(
        default=None, init=False, repr=False, compare=False
    )

    def clone(self) -> Self:
        snapshot = type(self)()
        snapshot.replace_with(self)
        return snapshot

    def replace_with(self, other: Self) -> None:
        self.artifacts = clone(other.artifacts)
        self.uploads = clone(other.uploads)
        self.library_folders = clone(other.library_folders)
        self.library_placements = clone(other.library_placements)
        self.projects = clone(other.projects)
        self.project_checkpoints = clone(other.project_checkpoints)
        self.project_folders = clone(other.project_folders)
        self.project_organizations = clone(other.project_organizations)
        self.user_project_states = clone(other.user_project_states)
        self.project_heads = clone(other.project_heads)
        self.project_command_receipts = clone(other.project_command_receipts)
        self.project_checkpoint_mappings = clone(other.project_checkpoint_mappings)
        self.runs = clone(other.runs)
        self.agent_conversations = clone(other.agent_conversations)
        self.agent_conversation_events = clone(other.agent_conversation_events)
        self.agent_turns = clone(other.agent_turns)
        self.node_results = clone(other.node_results)
        self.pointers = clone(other.pointers)
        self.map_item_results = clone(other.map_item_results)
        self.output_checks = clone(other.output_checks)
        self.instance_history = clone(other.instance_history)
        self.workspace_locations = clone(other.workspace_locations)
        self.workspace_packs = clone(other.workspace_packs)
        self.workspace_members = clone(other.workspace_members)
        self.user_display_names = clone(other.user_display_names)
