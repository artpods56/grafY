"""Values and limits the agents feature shares with its callers (ADR 0021, issue #202).

Everything here is data a route, the composition root or a sibling slice may hold without
reaching into the turn engine: the scope a request addressed, what a configuration surface
may say about a key or a model, and the fixed accounts a turn's ending carries. A leaf:
it imports no implementation module of the feature (`tests/architecture`).
"""

from dataclasses import dataclass
from uuid import UUID

from grafy_api.ports.agent_model import AgentModelSource

MAX_AGENT_TURN_TOOL_CALLS = 10
"""How many tool calls a turn makes before it asks a person to go on.

A model with a tool and a vague question can call it for a long time. The limit is on the
calls a turn has already made, checked before a batch runs: the batch that would pass it is
not run and not stored, a confirmation request is, and the person's reply is the next turn.
"""

SHUTDOWN_STOP_TIMEOUT_SECONDS = 10.0
"""How long an owned turn is asked to stop on its own before it is cancelled."""

INTERRUPTED_DETAIL = "the API owner restarted while this turn was running"
ORPHANED_CANCEL_DETAIL = "cancelled with no turn running in this API owner"


@dataclass(frozen=True, slots=True)
class AgentTurnScope:
    """The Project, Graph and Agent a request addressed its conversation to.

    A Workspace holds many Projects, so the Workspace a receipt was read under answers
    nothing on its own: the conversation the caller's id found also has to sit in the Project
    named in the path, on the Graph named there, and next to the Agent named there. The route
    checks this before it calls down and the runtime checks it again on the row it loaded, so
    the rule is a property of the owner rather than a convention each new caller has to
    remember. Anything outside the scope reads as absent, which is how the rest of the
    tenancy rules answer a guess.
    """

    project_id: UUID
    graph_id: str
    agent_id: str

    def covers(self, scope: "AgentTurnScope") -> bool:
        return (
            self.project_id == scope.project_id
            and self.graph_id == scope.graph_id
            and self.agent_id == scope.agent_id
        )


@dataclass(frozen=True, slots=True)
class AgentKeyState:
    """What the configuration surface may say about one Agent's key."""

    agent_id: str
    configured: bool


@dataclass(frozen=True, slots=True)
class AgentModelDescription:
    """What a surface may say about an Agent's model."""

    source: AgentModelSource
    model_name: str
    base_url: str
    key_configured: bool


__all__ = [
    "INTERRUPTED_DETAIL",
    "MAX_AGENT_TURN_TOOL_CALLS",
    "ORPHANED_CANCEL_DETAIL",
    "SHUTDOWN_STOP_TIMEOUT_SECONDS",
    "AgentKeyState",
    "AgentModelDescription",
    "AgentTurnScope",
]
