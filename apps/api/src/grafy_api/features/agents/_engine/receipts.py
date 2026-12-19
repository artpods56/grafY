"""Reads of the durable turn receipts, each in a transaction of its own."""

from collections.abc import Callable
from dataclasses import dataclass
from uuid import UUID

from grafy_core.domain.agent_turns import AgentTurn
from grafy_core.ports.agent_turns import AgentTurnUnitOfWorkPort


@dataclass(frozen=True, slots=True)
class TurnReceipts:
    """The receipts as the database holds them, with nothing this process remembers.

    Every read opens and closes its own unit of work, so none of them may be called from
    inside another one: a workflow that holds a transaction reads through that instead.
    """

    uow_factory: Callable[[], AgentTurnUnitOfWorkPort]

    async def get(self, workspace_id: UUID, turn_id: UUID) -> AgentTurn | None:
        async with self.uow_factory() as uow:
            return await uow.agent_turns.get(workspace_id, turn_id)

    async def by_client_turn_id(
        self, workspace_id: UUID, conversation_id: UUID, client_turn_id: str
    ) -> AgentTurn | None:
        async with self.uow_factory() as uow:
            return await uow.agent_turns.get_by_client_turn_id(
                workspace_id, conversation_id, client_turn_id
            )

    async def running(
        self, workspace_id: UUID, conversation_id: UUID
    ) -> AgentTurn | None:
        async with self.uow_factory() as uow:
            return await uow.agent_turns.running_for_conversation(
                workspace_id, conversation_id
            )

    async def latest(
        self, workspace_id: UUID, conversation_id: UUID
    ) -> AgentTurn | None:
        """The conversation's most recent turn, running or finished, if it has one."""

        async with self.uow_factory() as uow:
            turns = await uow.agent_turns.list_for_conversation(
                workspace_id, conversation_id, limit=1
            )
        return turns[0] if turns else None


__all__ = ["TurnReceipts"]
