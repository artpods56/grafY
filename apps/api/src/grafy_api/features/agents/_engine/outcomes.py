"""How a turn's ending is written: claimed once, appended in order, told after commit."""

from collections.abc import Callable
from datetime import UTC, datetime

from grafy_core.domain.agent_conversations import (
    MAX_AGENT_MESSAGE_CHARS,
    AgentConversationEvent,
    AgentConversationTurnOutcome,
    AssistantMessagePayload,
    AssistantThinkingPayload,
    TurnOutcomePayload,
)
from grafy_core.domain.agent_turns import AgentTurn, AgentTurnStatus
from grafy_core.ports.agent_turns import AgentTurnUnitOfWorkPort

from grafy_api.features.agents.events import AgentTurnPublisher

from grafy_api.features.agents._engine.notifications import (
    Notification,
    TurnNotifications,
)

# A turn's status and the outcome event it ends with are the same four words plus
# `running`, which never reaches a conversation: only a claimed terminal turn writes one.
OUTCOME_EVENTS: dict[AgentTurnStatus, AgentConversationTurnOutcome] = {
    AgentTurnStatus.COMPLETED: AgentConversationTurnOutcome.COMPLETED,
    AgentTurnStatus.CANCELLED: AgentConversationTurnOutcome.CANCELLED,
    AgentTurnStatus.FAILED: AgentConversationTurnOutcome.FAILED,
    AgentTurnStatus.INTERRUPTED: AgentConversationTurnOutcome.INTERRUPTED,
}


def finished(turn: AgentTurn) -> Notification:
    """The telling that a turn has ended, with the ending its receipt claimed."""

    async def notify(publisher: AgentTurnPublisher) -> None:
        await publisher.turn_finished(
            turn,
            outcome=OUTCOME_EVENTS[turn.status],
            detail=turn.outcome_detail,
        )

    return notify


def thinking_payload(thinking: str) -> AssistantThinkingPayload:
    """The reasoning as an event, cut to the most one event keeps."""

    return AssistantThinkingPayload(text=thinking[:MAX_AGENT_MESSAGE_CHARS])


async def record_outcome(
    uow_factory: Callable[[], AgentTurnUnitOfWorkPort],
    turn: AgentTurn,
    status: AgentTurnStatus,
    *,
    text: str,
    thinking: str = "",
    detail: str | None,
) -> tuple[AgentTurn, list[AgentConversationEvent]] | None:
    """Claim the turn's terminal state and append its events in one transaction.

    The claim is the first write, so a turn someone else already finished costs this
    transaction nothing at all rather than a rolled-back pair of events. The events are
    written against the locked conversation, so the sequence they take is the one that
    row is waiting for even if another turn was admitted in the meantime. The appended
    events come back with the claim because the room is told about each one, in order,
    once the transaction that wrote them has committed.
    """

    at = datetime.now(UTC)
    appended: list[AgentConversationEvent] = []
    async with uow_factory() as uow:
        claimed = await uow.agent_turns.finish(
            turn.workspace_id, turn.id, status=status, at=at, detail=detail
        )
        if claimed is None:
            await uow.rollback()
            return None
        store = uow.agent_conversations
        conversation = await store.lock(turn.workspace_id, turn.conversation_id)
        if conversation is not None:
            if thinking:
                thought = conversation.event(
                    turn_id=turn.id, payload=thinking_payload(thinking), at=at
                )
                await store.append(thought)
                appended.append(thought)
                conversation = conversation.appended(at=at)
            if text:
                event = conversation.event(
                    turn_id=turn.id,
                    payload=AssistantMessagePayload(text=text),
                    at=at,
                )
                await store.append(event)
                appended.append(event)
                conversation = conversation.appended(at=at)
            outcome_event = conversation.event(
                turn_id=turn.id,
                payload=TurnOutcomePayload(
                    outcome=OUTCOME_EVENTS[status], detail=detail
                ),
                at=at,
            )
            await store.append(outcome_event)
            appended.append(outcome_event)
        await uow.commit()
    return claimed, appended


async def close_orphan(
    uow_factory: Callable[[], AgentTurnUnitOfWorkPort],
    notifications: TurnNotifications,
    turn: AgentTurn,
    status: AgentTurnStatus,
    *,
    detail: str,
) -> AgentTurn:
    """End a receipt no task in this process is behind.

    A cancel of a turn an earlier owner left running and a restart's recovery both land
    here. The conditional claim picks one writer of the ending; a caller that lost it is
    answered with the receipt as the winner left it, read after this transaction closed.
    """

    at = datetime.now(UTC)
    async with uow_factory() as uow:
        claimed = await uow.agent_turns.finish(
            turn.workspace_id, turn.id, status=status, at=at, detail=detail
        )
        if claimed is not None:
            store = uow.agent_conversations
            conversation = await store.lock(turn.workspace_id, turn.conversation_id)
            if conversation is not None:
                await store.append(
                    conversation.event(
                        turn_id=turn.id,
                        payload=TurnOutcomePayload(
                            outcome=OUTCOME_EVENTS[status], detail=detail
                        ),
                        at=at,
                    )
                )
        await uow.commit()
    if claimed is None:
        async with uow_factory() as uow:
            raced = await uow.agent_turns.get(turn.workspace_id, turn.id)
        return raced or turn
    notifications.publish(finished(claimed))
    return claimed


__all__ = [
    "OUTCOME_EVENTS",
    "close_orphan",
    "finished",
    "record_outcome",
    "thinking_payload",
]
