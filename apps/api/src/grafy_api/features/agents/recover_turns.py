"""Recover: close every receipt a previous API owner left running."""

import logging
from collections.abc import Callable
from dataclasses import dataclass

from grafy_core.domain.agent_turns import AgentTurn, AgentTurnStatus
from grafy_core.ports.agent_turns import AgentTurnUnitOfWorkPort

from grafy_api.features.agents._engine.notifications import TurnNotifications
from grafy_api.features.agents._engine.outcomes import close_orphan
from grafy_api.features.agents.contracts import INTERRUPTED_DETAIL

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class RecoverTurns:
    uow_factory: Callable[[], AgentTurnUnitOfWorkPort]
    notifications: TurnNotifications

    async def run(self) -> list[AgentTurn]:
        """Mark every turn this database still believes is running interrupted.

        The task that streamed a turn died with the process that owned it and its buffered
        text died with the task, so the record is the user message — committed at admission,
        which is why admission writes it durably — plus the outcome appended here. The
        conditional claim makes that happen exactly once per turn however often recovery
        runs, and moving the row out of ``running`` is what releases the conversation for
        the next send, which is the whole reason a restart is survivable rather than a
        conversation permanently stuck busy.
        """

        async with self.uow_factory() as uow:
            running = await uow.agent_turns.list_running()
            # Read only. Each turn's ending is its own transaction below, so one turn that
            # fails to be written does not take the others' interruptions back with it.
            await uow.rollback()
        interrupted: list[AgentTurn] = []
        for turn in running:
            claimed = await close_orphan(
                self.uow_factory,
                self.notifications,
                turn,
                AgentTurnStatus.INTERRUPTED,
                detail=INTERRUPTED_DETAIL,
            )
            if claimed.status is AgentTurnStatus.INTERRUPTED:
                interrupted.append(claimed)
        if interrupted:
            logger.info(
                "interrupted_agent_turns count=%s",
                [turn.id for turn in interrupted],
            )
        return interrupted


__all__ = ["RecoverTurns"]
