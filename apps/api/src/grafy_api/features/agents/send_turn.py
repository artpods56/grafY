"""Send: admit one turn and start it, or answer with the turn this send already made.

Admission is a database fact. The receipt and the turn's user message are written in one
transaction, so a send is either fully admitted or not admitted at all, and a
conversation's busy state is a row another writer cannot miss rather than a flag in this
process's memory. A repeated send is answered from the receipt: the same id with the same
text returns the same turn, with no model call and no second event; the same id with
different text is a conflict rather than a silent replay of a message nobody just sent; a
fresh id against a conversation that is already running is refused.

What a turn was told is fixed when it is accepted. The Agent's instructions and model are
snapshotted into the receipt and the history is rebuilt from Grafy's stored events at that
moment, inside the admitting transaction, and so is the Agent's own key: it is read through
that transaction, not one of its own.
"""

import logging
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID, uuid4

from grafy_core.domain.agent_conversations import AgentConversation, UserMessagePayload
from grafy_core.domain.agent_turns import AgentTurn, AgentTurnStatus
from grafy_core.domain.collaboration import ProjectHead
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.graph_documents import GraphAgent
from grafy_core.domain.identity import WorkspaceAccess
from grafy_core.kernel.project import ProjectDocumentError
from grafy_core.ports.agent_turns import (
    AgentTurnAlreadyAdmittedError,
    AgentTurnBusyError,
    AgentTurnUnitOfWorkPort,
)

from grafy_api.ports import agent_model as agent_model_port

from grafy_api.features.agents._engine.notifications import TurnNotifications, announce
from grafy_api.features.agents._engine.outcomes import close_orphan
from grafy_api.features.agents._engine.receipts import TurnReceipts
from grafy_api.features.agents._engine.running import TurnAdmission
from grafy_api.features.agents._engine.runtime import TurnEngine
from grafy_api.features.agents.contracts import INTERRUPTED_DETAIL, AgentTurnScope
from grafy_api.features.agents.errors import (
    AgentTurnConflictError,
    AgentTurnRequestError,
    AgentTurnStoppingError,
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True, slots=True)
class SendTurn:
    uow_factory: Callable[[], AgentTurnUnitOfWorkPort]
    models: agent_model_port.AgentModelReader
    engine: TurnEngine
    receipts: TurnReceipts
    notifications: TurnNotifications

    async def run(
        self,
        *,
        access: WorkspaceAccess,
        conversation_id: UUID,
        client_turn_id: str,
        text: str,
        scope: AgentTurnScope | None,
    ) -> AgentTurn:
        """Admit and start, or replay. The caller has already checked ``start_run``."""

        if not text.strip():
            raise AgentTurnRequestError("An Agent turn needs a message to send")
        with self.engine.admission():
            admitted = await self._admit(
                access=access,
                conversation_id=conversation_id,
                client_turn_id=client_turn_id,
                text=text,
                scope=scope,
            )
            if admitted is None:
                # A send this conversation already has. The receipt was read inside `_admit`,
                # which is also where it decided replay from conflict.
                return await self._replay(access, conversation_id, client_turn_id, text)
            if self.engine.stopping:
                # Shutdown began during commit. The user message is durable, so leave a
                # terminal receipt without creating a model client or a new turn task.
                return await close_orphan(
                    self.uow_factory,
                    self.notifications,
                    admitted.turn,
                    AgentTurnStatus.INTERRUPTED,
                    detail=INTERRUPTED_DETAIL,
                )
            self.engine.start(admitted)
            # The question is durable now, so the thread is told about it: a reader that only
            # saw `turn_started` would be watching an answer arrive for a question it cannot see.
            self.notifications.publish(announce(admitted.turn, admitted.user_message))
            return admitted.turn

    async def _admit(
        self,
        *,
        access: WorkspaceAccess,
        conversation_id: UUID,
        client_turn_id: str,
        text: str,
        scope: AgentTurnScope | None,
    ) -> TurnAdmission | None:
        """Write the receipt and the user message together, or write nothing.

        The conversation row is locked first: it is the row whose sequence the message
        takes, so the lock is what makes "is this conversation busy, and at which sequence"
        one decision instead of two reads with a window between them. Everything decided
        under that lock is read through this one transaction, the Agent's key included; a
        lost race is answered only once the transaction has closed, because the answer reads
        the winner's receipt in a transaction of its own.
        """

        async with self.uow_factory() as uow:
            store = uow.agent_conversations
            turns = uow.agent_turns
            conversation = await store.lock(access.workspace_id, conversation_id)
            if conversation is None:
                raise NotFoundError("Agent conversation", str(conversation_id))
            if scope is not None and not scope.covers(
                _conversation_scope(conversation)
            ):
                raise NotFoundError("Agent conversation", str(conversation_id))
            already = await turns.get_by_client_turn_id(
                access.workspace_id, conversation_id, client_turn_id
            )
            if already is not None:
                # Deliberately no model call and no event: a retry is answered from what
                # the first send recorded. `_replay` decides whether it is the same request.
                return None
            active = self.engine.active(access.workspace_id, conversation_id)
            if active is not None:
                raise AgentTurnBusyError(conversation_id, active.turn.id)

            head = await uow.collaboration.get_head(
                access.workspace_id, conversation.project_id
            )
            if head is None:
                raise NotFoundError("Project", str(conversation.project_id))
            agent = _agent_on_graph(head, conversation)
            history = await store.list_events(
                access.workspace_id, conversation_id, after_sequence=0
            )
            resolved = await self.models.resolve(
                uow=uow,
                workspace_id=access.workspace_id,
                project_id=conversation.project_id,
                graph_id=conversation.graph_id,
                agent=agent,
            )
            at = datetime.now(UTC)
            turn_id = uuid4()
            event = conversation.event(
                turn_id=turn_id, payload=UserMessagePayload(text=text), at=at
            )
            await store.append(event)
            turn = AgentTurn.admit(
                workspace_id=access.workspace_id,
                project_id=conversation.project_id,
                graph_id=conversation.graph_id,
                agent_id=conversation.agent_id,
                conversation_id=conversation_id,
                client_turn_id=client_turn_id,
                requested_by_user_id=access.actor.user_id,
                user_text=text,
                user_message_sequence=event.sequence,
                instructions=agent.instructions,
                model_source=resolved.source,
                model_name=resolved.model_name,
                turn_id=turn_id,
                at=at,
            )
            try:
                await turns.add(turn)
            except (AgentTurnAlreadyAdmittedError, AgentTurnBusyError):
                # Another send committed inside the window above. This transaction wrote
                # neither receipt nor message; the loser's answer comes from a fresh read
                # of the winner's, below, once this transaction is closed.
                await uow.rollback()
            else:
                if self.engine.stopping:
                    raise AgentTurnStoppingError("this API owner is stopping")
                await uow.commit()
                return TurnAdmission(
                    turn=turn,
                    resolved=resolved,
                    history=history,
                    user_message=event,
                    user_text=text,
                    agent=agent,
                    graph_document=head.document.get_graph(
                        conversation.graph_id
                    ).document,
                )
        await self._lose_admission_race(
            access=access,
            conversation_id=conversation_id,
            client_turn_id=client_turn_id,
            text=text,
        )
        return None

    async def _lose_admission_race(
        self,
        *,
        access: WorkspaceAccess,
        conversation_id: UUID,
        client_turn_id: str,
        text: str,
    ) -> None:
        raced = await self.receipts.by_client_turn_id(
            access.workspace_id, conversation_id, client_turn_id
        )
        if raced is None:
            # The refusal was the busy rule, not the id: the conversation has a live turn
            # and this send is not it.
            running = await self.engine.running(access.workspace_id, conversation_id)
            raise AgentTurnBusyError(conversation_id, running.id if running else None)
        if not raced.matches_request(user_text=text):
            raise AgentTurnConflictError(raced.id)

    async def _replay(
        self,
        access: WorkspaceAccess,
        conversation_id: UUID,
        client_turn_id: str,
        text: str,
    ) -> AgentTurn:
        already = await self.receipts.by_client_turn_id(
            access.workspace_id, conversation_id, client_turn_id
        )
        if already is None:
            raise NotFoundError("Agent turn", f"{client_turn_id} of {conversation_id}")
        if not already.matches_request(user_text=text):
            raise AgentTurnConflictError(already.id)
        if already.is_running and not self.engine.runs(already.id):
            # A receipt that says running with nothing running it here: either this owner
            # restarted over it, or another owner holds it. Both are worth a log line,
            # because the send that follows will be refused by the busy rule.
            logger.warning(
                "agent_turn_receipt_running_without_task workspace_id=%s "
                "conversation_id=%s turn_id=%s",
                access.workspace_id,
                conversation_id,
                already.id,
            )
        return already


def _conversation_scope(conversation: AgentConversation) -> AgentTurnScope:
    return AgentTurnScope(
        project_id=conversation.project_id,
        graph_id=conversation.graph_id,
        agent_id=conversation.agent_id,
    )


def _agent_on_graph(head: ProjectHead, conversation: AgentConversation) -> GraphAgent:
    try:
        graph = head.document.get_graph(conversation.graph_id)
    except ProjectDocumentError as exc:
        raise NotFoundError("Graph", conversation.graph_id) from exc
    agent = next(
        (agent for agent in graph.document.agents if agent.id == conversation.agent_id),
        None,
    )
    if agent is None:
        raise NotFoundError("Agent", conversation.agent_id)
    return agent


__all__ = ["SendTurn"]
