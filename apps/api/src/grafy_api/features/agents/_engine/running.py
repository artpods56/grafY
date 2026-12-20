"""What one admitted send decided, and the live turn it becomes."""

import asyncio
from collections.abc import Sequence
from dataclasses import dataclass, field
from uuid import UUID

from grafy_core.domain.agent_conversations import (
    AgentConversationEvent,
    ToolResultPayload,
)
from grafy_core.domain.agent_turns import AgentTurn, AgentTurnStatus
from grafy_core.domain.graph_documents import GraphAgent, GraphDocument
from pydantic_ai import CancellationToken
from pydantic_ai.messages import ModelMessage

from grafy_api.features.agents.events import AgentTextPartial, AgentTurnSnapshot
from grafy_api.features.agents.publishing import AgentTextPartialCoalescer
from grafy_api.ports import agent_model as agent_model_port

from grafy_api.features.agents.toolbox import AgentToolbox


@dataclass(frozen=True, slots=True)
class TurnAdmission:
    """What one admitted send decided.

    The user message is part of the answer rather than a detail of the transaction: a reader
    of the thread has to be told the question was stored, and `turn_started` on its own looks
    like an answer with nothing behind it.
    """

    turn: AgentTurn
    resolved: agent_model_port.ResolvedAgentModel
    history: Sequence[AgentConversationEvent]
    user_message: AgentConversationEvent
    user_text: str
    agent: GraphAgent
    graph_document: GraphDocument


@dataclass
class RunningTurn:
    """One live turn: its identity, the text it has streamed, and the handle that stops it."""

    turn: AgentTurn
    user_text: str
    history: list[ModelMessage]
    model: agent_model_port.AgentTurnModel
    partial: AgentTextPartial
    coalescer: AgentTextPartialCoalescer
    message_id: UUID
    token: CancellationToken = field(default_factory=CancellationToken)
    task: asyncio.Task[None] | None = None
    done: asyncio.Event = field(default_factory=asyncio.Event)
    stop_requested: AgentTurnStatus | None = None
    text: list[str] = field(default_factory=list[str])
    thinking: list[str] = field(default_factory=list[str])
    published_chars: int = 0
    secrets: tuple[str, ...] = ()
    toolbox: AgentToolbox | None = None
    agent: GraphAgent | None = None
    graph_document: GraphDocument | None = None
    tool_calls: int = 0
    tool_work: "asyncio.Future[list[ToolResultPayload]] | None" = None

    @property
    def received_text(self) -> str:
        return "".join(self.text)

    @property
    def received_thinking(self) -> str:
        return "".join(self.thinking)

    def snapshot(self) -> AgentTurnSnapshot:
        return AgentTurnSnapshot(
            turn=self.turn,
            partial_text=self.received_text,
            partial_offset=self.published_chars,
            partial_message_id=self.message_id,
        )

    def request_stop(self, status: AgentTurnStatus) -> None:
        """Ask this turn to end. Idempotent, and the first request names the ending.

        A turn the person cancelled should not be rewritten as an interruption because the
        server also happened to stop while it was going, so a later request only re-issues
        the cancellation and leaves the recorded status alone.
        """

        if self.stop_requested is None:
            self.stop_requested = status
        self.token.cancel()
        if self.tool_work is not None and not self.tool_work.done():
            # A tool call in flight is the turn's work too: withdrawing it is what lets the
            # kernel drop a computation nobody else wants.
            self.tool_work.cancel()


__all__ = ["RunningTurn", "TurnAdmission"]
