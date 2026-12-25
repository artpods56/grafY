"""Show a personal-access-token client in the Project room (ADR 0023, issue #503).

The MCP adapter edits a canvas by submitting command batches to the REST route, so a
person watching the room sees the edit land but not who made it, and an agent that
holds no socket is in no presence list. This module is the one place that turns an
*accepted* batch from such a client into presence: where it worked, and on what.

Three rules keep it honest:

* **Presence follows authority, never leads it.** It is published after the batch was
  accepted under the token's own capabilities, so nothing here grants or checks
  anything, and a refused batch shows nobody. A credential that is not a personal
  access token (a browser session) is never shown as an agent.
* **It is ephemeral.** The hub keeps it in memory with a focus lifetime and an avatar
  lifetime and ends it by timer; it is not in the document, a checkpoint or an export.
* **It says what the batch touched, nothing it did not.** Focus is the nodes that exist
  after the batch, not the ones it removed, and reading tools (which submit nothing)
  show nothing at all.

A failed publication is a log line, like the Run and agent fan-out: the batch is already
committed and its caller is owed the answer.
"""

import logging
from collections.abc import Sequence
from uuid import UUID

from grafy_core.domain.collaboration import (
    AddEdgeCommand,
    AddNodeCommand,
    AssignToGraphCommand,
    ClearNodeArtifactTypeBindingCommand,
    CreateGraphCommand,
    DuplicateNodesCommand,
    GraphMemberAssignment,
    MoveNodesCommand,
    ProjectCommand,
    RefreshNodeCommand,
    RemoveEdgesCommand,
    RemoveGraphCommand,
    RemoveNodesCommand,
    SetNodeArtifactTypeBindingCommand,
    SetNodeInputPlugsCommand,
    UpdateEdgeCommand,
    UpdateNodeConfigurationAndInputPlugsCommand,
    UpdateNodeConfigurationCommand,
    UpdateNodeLayoutCommand,
)
from grafy_core.domain.identity import ActorContext

from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.realtime.pat_presence import AgentActivity
from grafy_api.realtime.protocol import (
    PRESENCE_ID_MAX_LENGTH,
    PRESENCE_MAX_ACTIVITY_TARGET_IDS,
    ActorPresentation,
    PresenceActivityKind,
)

logger = logging.getLogger(__name__)

_EDITING_COMMANDS = (
    UpdateNodeConfigurationCommand,
    UpdateNodeLayoutCommand,
    SetNodeInputPlugsCommand,
    UpdateNodeConfigurationAndInputPlugsCommand,
    SetNodeArtifactTypeBindingCommand,
    ClearNodeArtifactTypeBindingCommand,
    RefreshNodeCommand,
)


class _Focus:
    """What the batch touched on the canvas, minus what it then removed."""

    def __init__(self) -> None:
        self.node_ids: list[str] = []
        # Edge id to its two nodes, so removing either node takes the edge with it.
        self.edges: dict[str, tuple[str, str]] = {}
        self.activity: PresenceActivityKind | None = None

    def touch(self, node_id: str) -> None:
        if node_id not in self.node_ids:
            self.node_ids.append(node_id)

    def touch_members(self, members: Sequence[GraphMemberAssignment]) -> None:
        for member in members:
            if member.kind == "node":
                self.touch(member.id)
                self.activity = PresenceActivityKind.EDITING_NODE

    def forget(self, node_ids: Sequence[str]) -> None:
        removed = set(node_ids)
        self.node_ids = [item for item in self.node_ids if item not in removed]
        self.edges = {
            edge_id: ends
            for edge_id, ends in self.edges.items()
            if removed.isdisjoint(ends)
        }

    def add(self, command: ProjectCommand) -> None:
        if isinstance(command, MoveNodesCommand):
            for position in command.positions:
                self.touch(position.node_id)
            self.activity = PresenceActivityKind.MOVING_NODES
        elif isinstance(command, AddEdgeCommand | UpdateEdgeCommand):
            edge = command.edge
            self.touch(edge.from_node)
            self.touch(edge.to_node)
            self.edges[edge.id] = (edge.from_node, edge.to_node)
            self.activity = PresenceActivityKind.CONNECTING
        elif isinstance(command, RemoveEdgesCommand):
            for edge_id in command.edge_ids:
                _ = self.edges.pop(edge_id, None)
        elif isinstance(command, RemoveNodesCommand):
            self.forget(command.node_ids)
        elif isinstance(command, RemoveGraphCommand):
            self.forget(command.expected_member_ids)
        elif isinstance(command, AddNodeCommand):
            self.touch(command.node.id)
            self.activity = PresenceActivityKind.EDITING_NODE
        elif isinstance(command, DuplicateNodesCommand):
            for duplicate in command.duplicates:
                self.touch(duplicate.node.id)
            self.activity = PresenceActivityKind.EDITING_NODE
        elif isinstance(command, CreateGraphCommand):
            self.touch_members(command.member_assignments)
        elif isinstance(command, AssignToGraphCommand):
            self.touch_members(command.assignments)
        elif isinstance(command, _EDITING_COMMANDS):
            self.touch(command.node_id)
            self.activity = PresenceActivityKind.EDITING_NODE

    def result(self) -> AgentActivity:
        node_ids = _bounded(self.node_ids)
        edge_ids = _bounded(list(self.edges))
        activity = self.activity
        if activity is PresenceActivityKind.CONNECTING and not edge_ids:
            activity = None
        if not node_ids:
            activity = None
        return AgentActivity(
            node_ids=node_ids,
            edge_ids=edge_ids,
            activity=activity,
        )


def _bounded(ids: list[str]) -> tuple[str, ...]:
    fitting = (item for item in ids if len(item) <= PRESENCE_ID_MAX_LENGTH)
    return tuple(fitting)[:PRESENCE_MAX_ACTIVITY_TARGET_IDS]


def agent_activity_of(commands: Sequence[ProjectCommand]) -> AgentActivity:
    """Where an accepted batch worked: the steps it touched and left standing."""

    focus = _Focus()
    for command in commands:
        focus.add(command)
    return focus.result()


async def publish_agent_presence(
    hub: ProjectRoomHub,
    *,
    actor: ActorContext,
    presentation: ActorPresentation,
    workspace_id: UUID,
    project_id: UUID,
    commands: Sequence[ProjectCommand],
) -> None:
    """Show the token behind an accepted batch in the room, if it is one."""

    if actor.personal_access_token_id is None or actor.credential_reference is None:
        return
    try:
        _ = await hub.apply_agent_activity(
            workspace_id=workspace_id,
            project_id=project_id,
            actor=presentation,
            user_id=actor.user_id,
            credential_reference=actor.credential_reference,
            activity=agent_activity_of(commands),
        )
    except Exception:
        logger.exception(
            "agent_presence_publish_failed workspace_id=%s project_id=%s",
            workspace_id,
            project_id,
        )
