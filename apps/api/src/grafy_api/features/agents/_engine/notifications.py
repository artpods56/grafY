"""Fan-out to the room: ordered, bounded, and never a turn's fact."""

import asyncio
import logging
from collections.abc import Awaitable, Callable

from grafy_core.domain.agent_conversations import AgentConversationEvent
from grafy_core.domain.agent_turns import AgentTurn

from grafy_api.features.agents.events import AgentConversationNotice, AgentTurnPublisher

logger = logging.getLogger(__name__)

MAX_AGENT_TURN_NOTIFICATIONS_QUEUED = 256
"""How far behind its readers fan-out may fall before frames start being lost.

At the default coalescing interval that is a couple of seconds of one turn's text, or a
hundred turns' start-and-finish tellings: enough for a reconnect, and bounded so a room that
has stopped reading costs a fixed amount of memory instead of as much as the model emits.
"""

type Notification = Callable[[AgentTurnPublisher], Awaitable[None]]


class TurnNotifications:
    """One queue of tellings, delivered in the order the turns produced them.

    Fan-out travels on a queue of its own and a bounded one: a room that has stopped reading
    loses frames and counts them, and is never the reason a turn waits, a receipt goes
    unwritten or shutdown runs out.
    """

    def __init__(self, publisher: AgentTurnPublisher) -> None:
        self._publisher = publisher
        self._queue: asyncio.Queue[Notification] = asyncio.Queue(
            maxsize=MAX_AGENT_TURN_NOTIFICATIONS_QUEUED
        )
        self._pump: asyncio.Task[None] | None = None
        self._dropped = 0
        self._stopped = False

    def publish(self, notify: Notification) -> None:
        """Queue one telling, in order, behind everything already queued.

        The notification is never a turn's fact: the receipt and the events are, and a
        publisher that raises, blocks or is not there at all changes what a reader sees and
        not what happened. So the queue is bounded and the overflow is dropped: backpressure
        that reached the turn would be the worse bug, and a reader who joins late reads the
        durable events and the in-flight snapshot rather than a frame nobody kept.
        """

        if self._stopped:
            return
        try:
            self._queue.put_nowait(notify)
        except asyncio.QueueFull:
            self._dropped += 1
            logger.warning(
                "agent_turn_notification_dropped queued=%s dropped=%s",
                self._queue.qsize(),
                self._dropped,
            )
            return
        if self._pump is None or self._pump.done():
            self._pump = asyncio.create_task(
                self._deliver(), name="agent-turn-notifications"
            )

    async def wait(self, *, timeout_seconds: float) -> None:
        """Wait for what is queued to land, or log what did not by the deadline."""

        try:
            await asyncio.wait_for(self._queue.join(), timeout_seconds)
        except (TimeoutError, asyncio.TimeoutError):
            logger.warning(
                "agent_turn_notifications_undelivered queued=%s dropped=%s",
                self._queue.qsize(),
                self._dropped,
            )

    async def stop(self) -> None:
        """Stop the fan-out task, once what was queued has gone or has been given up on."""

        self._stopped = True
        pump = self._pump
        self._pump = None
        if pump is None or pump.done():
            return
        pump.cancel()
        await asyncio.gather(pump, return_exceptions=True)

    async def discard(self) -> None:
        """Stop the fan-out task and drop what nobody delivered."""

        await self.stop()
        while True:
            try:
                self._queue.get_nowait()
            except asyncio.QueueEmpty:
                return
            self._queue.task_done()

    async def _deliver(self) -> None:
        while True:
            notify = await self._queue.get()
            try:
                await notify(self._publisher)
            except Exception:
                # A subscriber that fails loses its telling and nothing else: the next one
                # goes out, the turn keeps running, and the durable record is unaffected.
                logger.exception("agent_turn_notification_failed")
            finally:
                self._queue.task_done()


def announce(turn: AgentTurn, event: AgentConversationEvent) -> Notification:
    """One queued telling that a conversation grew by one stored event.

    The notice is built here instead of at delivery, and the notification closes over it
    rather than over a loop variable: a turn appends its answer and its ending back to back,
    and a reader told about the same sequence twice would conclude the other one never
    landed. The room it reaches is the turn's, which is the scope the conversation was read
    under in the first place.
    """

    notice = AgentConversationNotice(
        workspace_id=turn.workspace_id,
        project_id=turn.project_id,
        graph_id=turn.graph_id,
        agent_id=turn.agent_id,
        event=event,
    )

    async def notify(publisher: AgentTurnPublisher) -> None:
        await publisher.event_appended(notice)

    return notify


def started(turn: AgentTurn) -> Notification:
    """The telling that a turn is running."""

    async def notify(publisher: AgentTurnPublisher) -> None:
        await publisher.turn_started(turn)

    return notify


__all__ = [
    "MAX_AGENT_TURN_NOTIFICATIONS_QUEUED",
    "Notification",
    "TurnNotifications",
    "announce",
    "started",
]
