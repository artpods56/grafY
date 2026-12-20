"""The Agent turn runtime (ADR 0021, issue #202).

One send, one turn, one task. Everything the routes and the room will need about running a
turn goes through `AgentService`, and four things are deliberately this owner's rather than
the caller's:

* **The task outlives the request.** `send` admits the turn, starts a task this service
  owns, and returns the receipt. A tab that closes, a proxy that times out or a client that
  retries does not stop a model that has already started talking, and the answer lands in
  the conversation for whoever is reading it.
* **Admission is a database fact** (`send_turn`): the receipt and the user message are one
  transaction, and the busy state is a row, not a flag in this process's memory.
* **What a turn was told is fixed when it is accepted.** The Agent's instructions and model
  are snapshotted into the receipt and the history is rebuilt from Grafy's stored events at
  that moment, so an Agent renamed or re-pointed mid-turn cannot rewrite a turn in flight —
  and pydantic-ai messages are never persisted, only derived per turn and thrown away.
* **Text that streamed is worth keeping.** A completed, cancelled, failed and interrupted
  turn all store what arrived, followed by the outcome that says whether it was the whole
  answer (`_engine.turn_task`). That is what lets the next turn's history be rebuilt from
  the durable record alone, which is the only record that survives a restart.

Reading is authorised by ``view_project`` and sending and cancelling by ``start_run``,
re-checked here on the caller's ``WorkspaceAccess``. The route above must declare the same
capability: a service re-check consults the role only, and a scoped token would otherwise
slip under it.

The workflows (`send_turn`, `cancel_turn`, `recover_turns`) decide; the engine (`_engine`)
runs what they decided after they have returned. This class wires the two together and is
the only thing a caller holds.
"""

import time
from collections.abc import Callable
from uuid import UUID

from grafy_core.domain.agent_turns import AgentTurn
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability
from grafy_core.ports.agent_turns import AgentTurnUnitOfWorkPort

from grafy_api.features.agents.events import AgentTurnPublisher, AgentTurnSnapshot
from grafy_api.features.agents.publishing import (
    AGENT_TEXT_PARTIAL_INTERVAL_SECONDS,
    NullAgentTurnPublisher,
)
from grafy_api.ports import agent_model as agent_model_port

from grafy_api.features.agents._engine.notifications import TurnNotifications
from grafy_api.features.agents._engine.receipts import TurnReceipts
from grafy_api.features.agents._engine.runtime import TurnEngine
from grafy_api.features.agents.cancel_turn import CancelTurn
from grafy_api.features.agents.context import AgentContextReader
from grafy_api.features.agents.contracts import (
    SHUTDOWN_STOP_TIMEOUT_SECONDS,
    AgentTurnScope,
)
from grafy_api.features.agents.recover_turns import RecoverTurns
from grafy_api.features.agents.send_turn import SendTurn
from grafy_api.features.agents.toolbox import AgentToolboxFactory


class AgentService:
    """Turns: their durable receipts, their streaming, their ending."""

    def __init__(
        self,
        *,
        unit_of_work_factory: Callable[[], AgentTurnUnitOfWorkPort],
        models: agent_model_port.AgentModelReader,
        publisher: AgentTurnPublisher | None = None,
        turn_model_factory: Callable[
            [agent_model_port.ResolvedAgentModel], agent_model_port.AgentTurnModel
        ],
        partial_interval_seconds: float = AGENT_TEXT_PARTIAL_INTERVAL_SECONDS,
        clock: Callable[[], float] = time.monotonic,
        toolbox_factory: AgentToolboxFactory | None = None,
        context_reader: AgentContextReader | None = None,
    ) -> None:
        self._uow_factory = unit_of_work_factory
        self._notifications = TurnNotifications(
            publisher if publisher is not None else NullAgentTurnPublisher()
        )
        self._receipts = TurnReceipts(unit_of_work_factory)
        self._engine = TurnEngine(
            uow_factory=unit_of_work_factory,
            receipts=self._receipts,
            notifications=self._notifications,
            turn_model_factory=turn_model_factory,
            toolbox_factory=toolbox_factory,
            context_reader=context_reader,
            partial_interval_seconds=partial_interval_seconds,
            clock=clock,
        )
        self._send_turn = SendTurn(
            uow_factory=unit_of_work_factory,
            models=models,
            engine=self._engine,
            receipts=self._receipts,
            notifications=self._notifications,
        )
        self._cancel_turn = CancelTurn(
            uow_factory=unit_of_work_factory,
            engine=self._engine,
            receipts=self._receipts,
            notifications=self._notifications,
        )
        self._recover_turns = RecoverTurns(
            uow_factory=unit_of_work_factory,
            notifications=self._notifications,
        )

    @property
    def running_turn_ids(self) -> tuple[UUID, ...]:
        """The turns this process is running right now. For lifecycle tests and logs."""

        return self._engine.running_turn_ids

    # Send and cancel -------------------------------------------------------

    async def send(
        self,
        *,
        access: WorkspaceAccess,
        conversation_id: UUID,
        client_turn_id: str,
        text: str,
        scope: AgentTurnScope | None = None,
    ) -> AgentTurn:
        """Admit one turn and run it, or answer with the turn this send already made.

        The conversation names the scope: its row carries the Project, the Graph and the
        Agent, so there is nothing for a caller to get wrong about who will answer and no
        way to address a conversation of another Workspace. A *new* turn does need the Agent
        still on the canvas, because its instructions and model are what the turn is built
        from: history outlives the canvas, a fresh question addressed to a removed Agent does
        not.

        `scope` is what the caller addressed rather than what it hoped for: a conversation
        that turns out to live in another Project of the same Workspace, or under another
        Agent, is answered as the absence the path claims.
        """

        access.require(WorkspaceCapability.START_RUN)
        return await self._send_turn.run(
            access=access,
            conversation_id=conversation_id,
            client_turn_id=client_turn_id,
            text=text,
            scope=scope,
        )

    async def cancel(
        self,
        *,
        access: WorkspaceAccess,
        conversation_id: UUID,
        turn_id: UUID | None = None,
        scope: AgentTurnScope | None = None,
    ) -> AgentTurn:
        """Stop a turn, and answer the same way however often it is asked.

        With no `turn_id` this stops whatever the conversation is running, which is what a
        Stop button means. A turn this process runs is asked to stop and awaited, so the
        caller gets the record the turn wrote itself, text included. A turn that is already
        terminal is returned untouched, which is what makes a button pressed twice, or a
        retry after a dropped response, harmless. A receipt still marked running with
        nothing running it here is an orphan of an earlier owner, and this call is the one
        allowed to close it: leaving it running would hold the conversation busy with
        nothing left to stop.

        `scope` is the caller's address, not a hint: a `turn_id` that belongs to another
        Project, Graph or Agent is refused as the absence it is, because a Workspace holds
        many Projects and a Stop pressed on one card must not stop a turn on another.
        """

        access.require(WorkspaceCapability.START_RUN)
        return await self._cancel_turn.run(
            access=access,
            conversation_id=conversation_id,
            turn_id=turn_id,
            scope=scope,
        )

    # Reading ---------------------------------------------------------------

    async def get_turn(self, *, access: WorkspaceAccess, turn_id: UUID) -> AgentTurn:
        """One turn's receipt, for whoever may read the conversation it belongs to."""

        access.require(WorkspaceCapability.VIEW_PROJECT)
        turn = await self._receipts.get(access.workspace_id, turn_id)
        if turn is None:
            raise NotFoundError("Agent turn", str(turn_id))
        return turn

    async def list_turns(
        self,
        *,
        access: WorkspaceAccess,
        conversation_id: UUID,
        limit: int | None = None,
    ) -> list[AgentTurn]:
        """This conversation's sends, newest first — the receipts behind the events."""

        access.require(WorkspaceCapability.VIEW_PROJECT)
        async with self._uow_factory() as uow:
            store = uow.agent_conversations
            if await store.get(access.workspace_id, conversation_id) is None:
                raise NotFoundError("Agent conversation", str(conversation_id))
            return await uow.agent_turns.list_for_conversation(
                access.workspace_id, conversation_id, limit=limit
            )

    async def wait_for_turn(
        self, *, access: WorkspaceAccess, conversation_id: UUID
    ) -> AgentTurn:
        """Wait for this conversation's turn here to end, and return its receipt.

        Whoever must not proceed until a turn is over — a shutdown sequence, an import that
        wants the answer in the thread before it continues — asks for this instead of reading
        the service's bookkeeping. A conversation with nothing running here is answered from
        the durable receipt, which by then is all there is and all there needs to be.
        """

        access.require(WorkspaceCapability.VIEW_PROJECT)
        entry = self._engine.active(access.workspace_id, conversation_id)
        if entry is not None:
            await entry.done.wait()
        still_running = await self._engine.running(access.workspace_id, conversation_id)
        if still_running is not None:
            return still_running
        async with self._uow_factory() as uow:
            store = uow.agent_conversations
            if await store.get(access.workspace_id, conversation_id) is None:
                raise NotFoundError("Agent conversation", str(conversation_id))
            turns = await uow.agent_turns.list_for_conversation(
                access.workspace_id, conversation_id, limit=1
            )
        if not turns:
            raise NotFoundError("Agent turn of conversation", str(conversation_id))
        return turns[0]

    async def active_turn_snapshot(
        self, *, access: WorkspaceAccess, conversation_id: UUID
    ) -> AgentTurnSnapshot | None:
        """The turn running now, with the text streamed so far. Nothing when idle.

        This is what a reader who joined mid-turn asks for. The durable events say what a
        turn ended with; this says what it has said so far, and whose message id the
        offsets belong to. A turn another API owner runs has no in-flight text to show, so
        the receipt is answered without one rather than with an empty answer that looks
        finished.
        """

        access.require(WorkspaceCapability.VIEW_PROJECT)
        entry = self._engine.active(access.workspace_id, conversation_id)
        if entry is not None:
            return entry.snapshot()
        async with self._uow_factory() as uow:
            if (
                await uow.agent_conversations.get(access.workspace_id, conversation_id)
            ) is None:
                raise NotFoundError("Agent conversation", str(conversation_id))
            running = await uow.agent_turns.running_for_conversation(
                access.workspace_id, conversation_id
            )
        return None if running is None else AgentTurnSnapshot(turn=running)

    # Recovery and shutdown -------------------------------------------------

    async def recover_after_restart(self) -> list[AgentTurn]:
        """Mark every turn this database still believes is running interrupted."""

        return await self._recover_turns.run()

    async def close(
        self, *, timeout_seconds: float = SHUTDOWN_STOP_TIMEOUT_SECONDS
    ) -> None:
        """Stop owning every turn, and wait for the ones that were running.

        Each turn is asked to stop and writes its own ending; only a task still alive after
        the deadline is cancelled. What the turns had to tell the room is delivered, within
        the same deadline, before the fan-out task stops.
        """

        await self._engine.close(timeout_seconds=timeout_seconds)

    async def aclose(self) -> None:
        """Give up on this service: stop the fan-out task, drop what nobody delivered.

        Whoever is finished with an `AgentService` for good — a test that is finished with
        it, or a shutdown that has already stopped its turns — says so here, so nothing is
        left waiting on a room that will not be read again.
        """

        await self._notifications.discard()

    async def wait_for_notifications(self, *, timeout_seconds: float = 5.0) -> None:
        """Wait for the fan-out this service has queued to land.

        Nothing about a turn waits on its reader: the receipt and the events are the facts,
        and a partial frame or a start-or-finish telling is only what someone sees. A reader
        that must know the telling has happened - a test, or a shutdown that would like the
        room caught up - says so here, with a deadline, because "eventually" is not a
        promise anyone can keep when the subscriber is wedged.
        """

        await self._notifications.wait(timeout_seconds=timeout_seconds)


__all__ = ["AgentService"]
