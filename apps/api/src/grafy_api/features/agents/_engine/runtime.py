"""The live turns of this API owner: who is running them, and how they are let go.

The receipt is the rule; this registry is who is obeying it, and what a cancel, a partial
read or a shutdown finds. It is keyed by Workspace and conversation because one turn runs per
conversation, and a task's ending removes its entry so the conversation can be sent to
again.
"""

import asyncio
import logging
import time
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from uuid import UUID, uuid4

from grafy_core.artifacts import ArtifactRef
from grafy_core.domain.agent_conversations import (
    AgentConversationEvent,
    ToolResultPayload,
)
from grafy_core.domain.agent_turns import AgentTurn, AgentTurnStatus
from grafy_core.ports.agent_turns import AgentTurnUnitOfWorkPort

from grafy_api.features.agents.events import AgentTextPartial
from grafy_api.features.agents.publishing import AGENT_TEXT_PARTIAL_INTERVAL_SECONDS
from grafy_api.ports import agent_model as agent_model_port

from grafy_api.features.agents.context import AgentContextReader
from grafy_api.features.agents.errors import AgentTurnStoppingError
from grafy_api.features.agents.history import history_messages
from grafy_api.features.agents.tool_definitions import output_artifact_refs
from grafy_api.features.agents.toolbox import AgentToolbox, AgentToolboxFactory
from grafy_api.features.agents._engine.notifications import TurnNotifications, started
from grafy_api.features.agents._engine.receipts import TurnReceipts
from grafy_api.features.agents._engine.running import RunningTurn, TurnAdmission
from grafy_api.features.agents._engine.turn_task import TurnRunner

logger = logging.getLogger(__name__)


class TurnEngine:
    """Owns every turn task this process started, from admission to its ending."""

    def __init__(
        self,
        *,
        uow_factory: Callable[[], AgentTurnUnitOfWorkPort],
        receipts: TurnReceipts,
        notifications: TurnNotifications,
        turn_model_factory: Callable[
            [agent_model_port.ResolvedAgentModel], agent_model_port.AgentTurnModel
        ],
        toolbox_factory: AgentToolboxFactory | None = None,
        context_reader: AgentContextReader | None = None,
        partial_interval_seconds: float = AGENT_TEXT_PARTIAL_INTERVAL_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._receipts = receipts
        self._notifications = notifications
        self._turn_model_factory = turn_model_factory
        self._toolbox_factory = toolbox_factory
        self._runner = TurnRunner(
            uow_factory=uow_factory,
            notifications=notifications,
            publish_partial=self._publish_partial,
            partial_interval_seconds=partial_interval_seconds,
            clock=clock,
            context_reader=context_reader,
        )
        self._active: dict[tuple[UUID, UUID], RunningTurn] = {}
        self._admissions: set[asyncio.Future[None]] = set()
        self._stopping = False

    @property
    def running_turn_ids(self) -> tuple[UUID, ...]:
        return tuple(entry.turn.id for entry in self._active.values())

    @property
    def stopping(self) -> bool:
        """Whether this owner has begun shutting down and takes no new turn."""

        return self._stopping

    @contextmanager
    def admission(self) -> Iterator[None]:
        """Let shutdown wait for a send without cancelling the request's transaction."""

        if self._stopping:
            raise AgentTurnStoppingError("this API owner is stopping")
        done = asyncio.get_running_loop().create_future()
        self._admissions.add(done)
        try:
            yield
        finally:
            self._admissions.remove(done)
            done.set_result(None)

    def active(self, workspace_id: UUID, conversation_id: UUID) -> RunningTurn | None:
        """The turn this process runs for a conversation, if it runs one."""

        return self._active.get((workspace_id, conversation_id))

    def runs(self, turn_id: UUID) -> bool:
        """Whether a task of this process is behind this receipt."""

        return any(entry.turn.id == turn_id for entry in self._active.values())

    async def running(
        self, workspace_id: UUID, conversation_id: UUID
    ) -> AgentTurn | None:
        """The conversation's running turn: this process's if it has one, else the row's."""

        entry = self.active(workspace_id, conversation_id)
        if entry is not None:
            return entry.turn
        return await self._receipts.running(workspace_id, conversation_id)

    def start(self, admission: TurnAdmission) -> None:
        """Hand an admitted turn to a task this engine owns until it ends.

        Synchronous on purpose: `turn_started` is queued before the task can run, and the
        caller queues the user message right behind it with nothing awaited in between.
        """

        turn = admission.turn
        toolbox = self._toolbox_for(admission)
        if toolbox is not None:
            # Tool results already stored, from earlier turns. This turn's own
            # results are allowed as each call returns.
            toolbox.allow(_history_artifact_refs(admission.history))
        message_id = uuid4()
        partial = AgentTextPartial(
            workspace_id=turn.workspace_id,
            project_id=turn.project_id,
            graph_id=turn.graph_id,
            agent_id=turn.agent_id,
            conversation_id=turn.conversation_id,
            turn_id=turn.id,
            message_id=message_id,
            offset=0,
            text="",
        )
        entry = RunningTurn(
            turn=turn,
            user_text=admission.user_text,
            history=history_messages(list(admission.history)),
            model=self._turn_model_factory(admission.resolved),
            partial=partial,
            coalescer=self._runner.coalescer(),
            message_id=message_id,
            secrets=_dial_secrets(admission.resolved),
            toolbox=toolbox,
            agent=admission.agent,
            graph_document=admission.graph_document,
        )
        self._active[(turn.workspace_id, turn.conversation_id)] = entry
        entry.task = asyncio.create_task(
            self._runner.run(entry), name=f"agent-turn-{turn.id}"
        )
        entry.task.add_done_callback(lambda _task: self._forget(turn, entry))
        self._notifications.publish(started(turn))

    async def stop(self, entry: RunningTurn, status: AgentTurnStatus) -> None:
        """Ask one live turn to end and wait until it has written its own ending."""

        entry.request_stop(status)
        await entry.done.wait()

    async def close(self, *, timeout_seconds: float) -> None:
        """Stop owning every turn, and wait for the ones that were running.

        Ask, wait, then insist. A task cancelled out of a database write can abandon the
        connection it was holding, which is how a restart becomes a hang; so each turn is
        first asked to stop where it stands and writes its own ending, and only a task still
        alive after the deadline is cancelled, and named in the log. The clients are the
        turns' own to close, and each of them closes its client on the way out — including
        a turn that ends because this deadline did.
        """

        self._stopping = True
        entries = list(self._active.values())
        self._active.clear()
        for entry in entries:
            entry.request_stop(AgentTurnStatus.INTERRUPTED)
        tasks = [entry.task for entry in entries if entry.task is not None]
        work: list[asyncio.Future[None]] = [*tasks, *self._admissions]
        if work:
            _, pending = await asyncio.wait(work, timeout=timeout_seconds)
            if self._admissions:
                logger.warning(
                    "agent_admission_close_timeout pending=%s deadline_seconds=%s",
                    len(self._admissions),
                    timeout_seconds,
                )
            overdue = [task for task in tasks if task in pending and not task.done()]
            for task in overdue:
                logger.warning(
                    "agent_turn_close_timeout task=%s deadline_seconds=%s",
                    task.get_name(),
                    timeout_seconds,
                )
                task.cancel()
            if overdue:
                await asyncio.gather(*overdue, return_exceptions=True)
        # A forced cancellation writes its outcome and enqueues its last notifications.
        # Stop the pump only after every owned task has finished producing them.
        await self._notifications.wait(timeout_seconds=timeout_seconds)
        await self._notifications.stop()

    def _toolbox_for(self, admission: TurnAdmission) -> AgentToolbox | None:
        """The tools this turn may call, fixed when it starts like its instructions are."""

        if self._toolbox_factory is None:
            return None
        turn = admission.turn
        return self._toolbox_factory(
            turn.workspace_id,
            turn.project_id,
            turn.graph_id,
            admission.agent,
            admission.graph_document,
        )

    def _forget(self, turn: AgentTurn, entry: RunningTurn) -> None:
        """Let go of a finished turn, so its conversation can be sent to again."""

        key = (turn.workspace_id, turn.conversation_id)
        if self._active.get(key) is entry:
            del self._active[key]
        entry.done.set()

    async def _publish_partial(self, partial: AgentTextPartial) -> None:
        entry = self.active(partial.workspace_id, partial.conversation_id)
        if entry is not None:
            entry.published_chars = partial.next_offset
        self._notifications.publish(lambda publisher: publisher.text_partial(partial))


def _history_artifact_refs(
    history: Sequence[AgentConversationEvent],
) -> list[ArtifactRef]:
    """Artifacts tools returned before this turn. A page may name them."""

    refs: list[ArtifactRef] = []
    for event in history:
        payload = event.payload
        if not isinstance(payload, ToolResultPayload):
            continue
        for item in payload.artifacts:
            refs.extend(output_artifact_refs(item.artifact))
    return refs


def _dial_secrets(
    resolved: agent_model_port.ResolvedAgentModel,
) -> tuple[str, ...]:
    """What must never appear in a failure account, named so the redaction has a list."""

    return (resolved.api_key.get_secret_value(),)


__all__ = ["TurnEngine"]
