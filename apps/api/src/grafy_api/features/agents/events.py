"""Durable and transient Agent events consumed by Project rooms."""

from dataclasses import dataclass
from typing import Protocol
from uuid import UUID

from grafy_core.domain.agent_conversations import (
    AgentConversationEvent,
    AgentConversationTurnOutcome,
)
from grafy_core.domain.agent_turns import AgentTurn


@dataclass(frozen=True, slots=True)
class AgentTextPartial:
    """Streamed text that is not stored yet. Nobody may treat it as the answer."""

    workspace_id: UUID
    project_id: UUID
    graph_id: str
    agent_id: str
    conversation_id: UUID
    turn_id: UUID
    message_id: UUID
    # The offset this fragment starts at, in characters of the final message. A reader who
    # missed a frame can tell exactly how much it is missing.
    offset: int
    text: str

    @property
    def next_offset(self) -> int:
        return self.offset + len(self.text)


@dataclass(frozen=True, slots=True)
class AgentTurnSnapshot:
    """What a surface needs about a turn, all of it readable or durable state."""

    turn: AgentTurn
    # The in-flight text of a running turn, and the offset it reaches. Both are empty for a
    # turn that is finished or belongs to another API owner.
    partial_text: str = ""
    partial_offset: int = 0
    partial_message_id: UUID | None = None


@dataclass(frozen=True, slots=True)
class AgentConversationNotice:
    """One event that has just become durable, with the room it belongs to.

    The event names its conversation and nothing above it, so the scope travels alongside:
    a Project room is addressed by ``(workspace_id, project_id)``, and a reader inside it
    needs the Graph and the Agent to know which card this thread is answering.
    """

    workspace_id: UUID
    project_id: UUID
    graph_id: str
    agent_id: str
    event: AgentConversationEvent


class AgentTurnPublisher(Protocol):
    """Fan-out for one conversation's turns. The Project room adapter implements this.

    Implementations must not raise into the turn: a failed publication is logged here and
    never reaches the run, and a turn's durable events are written whatever a subscriber
    does with them.

    The order the runtime calls these in is part of the contract: `turn_started`, the
    question's `event_appended`, the streamed `text_partial`s, the answer's and the ending's
    `event_appended`s, then `turn_finished`. A reader that has seen `turn_finished` has been
    told every durable event of that turn, and a reader that missed one of them recovers the
    same content from the conversation events the route serves.
    """

    async def turn_started(self, turn: AgentTurn) -> None: ...

    async def event_appended(self, notice: AgentConversationNotice) -> None: ...

    async def text_partial(self, partial: AgentTextPartial) -> None: ...

    async def turn_finished(
        self,
        turn: AgentTurn,
        *,
        outcome: AgentConversationTurnOutcome,
        detail: str | None,
    ) -> None: ...
