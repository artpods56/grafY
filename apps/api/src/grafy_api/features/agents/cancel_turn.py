"""Cancel: stop a turn, and answer the same way however often it is asked.

Cancelling is a request, not a kill. A turn this process runs is asked to stop and writes
its own ending; a receipt nothing here is behind is closed by this call instead.
"""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from grafy_core.domain.agent_turns import AgentTurn, AgentTurnStatus
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.identity import WorkspaceAccess
from grafy_core.ports.agent_turns import AgentTurnUnitOfWorkPort

from grafy_api.features.agents._engine.notifications import TurnNotifications
from grafy_api.features.agents._engine.outcomes import close_orphan
from grafy_api.features.agents._engine.receipts import TurnReceipts
from grafy_api.features.agents._engine.runtime import TurnEngine
from grafy_api.features.agents.contracts import ORPHANED_CANCEL_DETAIL, AgentTurnScope


@dataclass(frozen=True, slots=True)
class CancelTurn:
    uow_factory: Callable[[], AgentTurnUnitOfWorkPort]
    engine: TurnEngine
    receipts: TurnReceipts
    notifications: TurnNotifications

    async def run(
        self,
        *,
        access: WorkspaceAccess,
        conversation_id: UUID,
        turn_id: UUID | None,
        scope: AgentTurnScope | None,
    ) -> AgentTurn:
        """Stop the named turn, or whatever the conversation runs. ``start_run`` is checked
        by the caller."""

        workspace_id = access.workspace_id
        turn = (
            await self.receipts.get(workspace_id, turn_id)
            if turn_id is not None
            else await self.engine.running(workspace_id, conversation_id)
        )
        if turn is None:
            # Nothing is running any more. A Stop pressed a second time, or a retry whose
            # first answer was lost on the way back, lands here - and it means the ending
            # the first press already produced, so answer with what the conversation last
            # did instead of refusing, and say "there is nothing here" only when that too
            # would be a lie.
            turn = await self.receipts.latest(workspace_id, conversation_id)
            if turn is None:
                raise NotFoundError("Agent turn for conversation", str(conversation_id))
        elif turn.conversation_id != conversation_id:
            # A Stop sent to one thread cannot stop another's turn, and the ids are the only
            # thing a body carries: the receipt has to belong to the conversation in the path
            # before its conversation's capability means anything about it.
            raise NotFoundError("Agent turn", str(turn.id))
        if scope is not None and not scope.covers(_turn_scope(turn)):
            raise NotFoundError("Agent turn", str(turn.id))
        if not turn.is_running:
            return turn
        entry = self.engine.active(workspace_id, turn.conversation_id)
        if entry is not None and entry.turn.id == turn.id:
            await self.engine.stop(entry, AgentTurnStatus.CANCELLED)
            finished = await self.receipts.get(workspace_id, turn.id)
            if finished is not None:
                return finished
            return turn.finished(
                status=AgentTurnStatus.CANCELLED, at=datetime.now(UTC), detail=None
            )
        return await close_orphan(
            self.uow_factory,
            self.notifications,
            turn,
            AgentTurnStatus.CANCELLED,
            detail=ORPHANED_CANCEL_DETAIL,
        )


def _turn_scope(turn: AgentTurn) -> AgentTurnScope:
    return AgentTurnScope(
        project_id=turn.project_id,
        graph_id=turn.graph_id,
        agent_id=turn.agent_id,
    )


__all__ = ["CancelTurn"]
