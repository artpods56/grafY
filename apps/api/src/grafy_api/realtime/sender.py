import asyncio
import contextlib
import logging

from pydantic import BaseModel
from starlette.websockets import WebSocketDisconnect, WebSocketState

from grafy_api.realtime.protocol import (
    PresenceLeaveMessage,
)
from grafy_api.realtime.sessions import (
    CLOSE_PROTOCOL_ERROR,
    CLOSE_SLOW_CONSUMER,
    ProjectRoomSession,
    RoomSessions,
)

logger = logging.getLogger(__name__)

PRESENCE_DROP_QUEUE_WATERMARK = 48

#: How long a departing room waits for its single sender task to stop.
#
#: The sender is cancelled first, so this is the ceiling on an uncooperative task, not
#: on a slow client. It exists because the process that stops this hub is the process
#: that has to exit: an unbounded wait here is a shutdown that never returns, a deploy
#: that hangs, and — under the test client — a `thread.join()` that eats the CI job.
SENDER_STOP_TIMEOUT_SECONDS = 5.0


class RoomSender:
    """Serialize each socket's writes and bound how long a departing room can wait."""

    def __init__(self, sessions: RoomSessions) -> None:
        self._sessions = sessions

    def start(self, session: ProjectRoomSession) -> None:
        session.sender_task = asyncio.create_task(self._sender_loop(session))

    async def enqueue(self, session: ProjectRoomSession, message: BaseModel) -> None:
        if session.closed:
            return
        try:
            session.outbound.put_nowait(message)
        except asyncio.QueueFull:
            logger.warning(
                "graph_room_slow_consumer workspace_id=%s project_id=%s "
                "project_room_session_id=%s",
                session.workspace_id,
                session.project_id,
                session.project_room_session_id,
            )
            await self.close_session(
                session,
                code=CLOSE_SLOW_CONSUMER[0],
                reason=CLOSE_SLOW_CONSUMER[1],
            )

    def offer(self, session: ProjectRoomSession, message: BaseModel) -> None:
        """Best-effort presence delivery; drop under backpressure before disconnect.

        Synchronous because a departing room has to be able to announce itself from a
        context that is being cancelled and cannot await.
        """

        if session.closed:
            return
        if session.outbound.qsize() >= PRESENCE_DROP_QUEUE_WATERMARK:
            return
        with contextlib.suppress(asyncio.QueueFull):
            session.outbound.put_nowait(message)

    def _cancel_sender(self, session: ProjectRoomSession) -> None:
        """Ask the room's single sender task to stop, awaiting nothing."""

        task = session.sender_task
        if task is None or task is asyncio.current_task() or task.done():
            return
        task.cancel()

    async def _stop_sender(self, session: ProjectRoomSession) -> None:
        """Wait for the room's single sender task to stop, with a deadline.

        ``_cancel_sender`` owns the request; this is the part that has to yield, and it is
        bounded. Waiting is the point: a sender that was only cancelled is still a live
        task when the call returns, and a task left on the loop at shutdown is waited on
        unconditionally by whoever closes that loop — with no deadline of its own. A sender
        still running past this deadline is reported on the room's own failure key rather
        than dropped quietly, because the frames it held are gone with it.
        """

        task = session.sender_task
        self._cancel_sender(session)
        if task is None or task is asyncio.current_task() or task.done():
            return
        with contextlib.suppress(asyncio.CancelledError):
            await asyncio.wait({task}, timeout=SENDER_STOP_TIMEOUT_SECONDS)
        if not task.done():
            logger.error(
                "graph_room_sender_failed workspace_id=%s project_id=%s "
                "project_room_session_id=%s reason=sender_did_not_stop "
                "deadline_seconds=%s undelivered_frames=%s",
                session.workspace_id,
                session.project_id,
                session.project_room_session_id,
                SENDER_STOP_TIMEOUT_SECONDS,
                session.outbound.qsize(),
            )

    async def _sender_loop(self, session: ProjectRoomSession) -> None:
        """The room's single writer, from queue to socket.

        Whatever ends this loop, the session leaves the hub with it. A sender that stopped
        while its session stayed registered is the worst of both: that peer is still
        counted in presence and still fanned out to, so its queue fills to 64 and its
        frames go nowhere, and the only thing that notices is a slow-consumer close much
        later — or nothing at all, if it was the last participant out.
        """

        try:
            while True:
                message = await session.outbound.get()
                if message is None or session.closed:
                    return
                if session.websocket.application_state != WebSocketState.CONNECTED:
                    logger.debug(
                        "graph_room_sender_stopped workspace_id=%s project_id=%s "
                        "project_room_session_id=%s reason=socket_closed",
                        session.workspace_id,
                        session.project_id,
                        session.project_room_session_id,
                    )
                    await self.close_session(session, code=1000, reason="disconnected")
                    return
                await session.websocket.send_json(message.model_dump(mode="json"))
        except WebSocketDisconnect:
            logger.debug(
                "graph_room_sender_stopped workspace_id=%s project_id=%s "
                "project_room_session_id=%s reason=client_disconnect",
                session.workspace_id,
                session.project_id,
                session.project_room_session_id,
            )
            await self.close_session(session, code=1000, reason="disconnected")
        except Exception:
            logger.exception(
                "graph_room_sender_failed workspace_id=%s project_id=%s "
                "project_room_session_id=%s",
                session.workspace_id,
                session.project_id,
                session.project_room_session_id,
            )
            await self.close_session(
                session,
                code=CLOSE_PROTOCOL_ERROR[0],
                reason=CLOSE_PROTOCOL_ERROR[1],
            )

    def retire(self, session: ProjectRoomSession) -> bool:
        """Mark the session dead, drop it from its room, and tell the peers it left.

        Returns whether it was already closed. Every line here runs without awaiting, which
        is the whole point: a room ends under cancellation as often as under an exception,
        and a departure that still had a registry pop or a ``presence.leave`` behind an
        await would leave a participant that is dead, listed, and never missed.

        No hub lock: every critical section in the hub is await-free, so the loop already
        serialises it, and taking the lock would put an await in the one path that must not
        have one.
        """

        already_closed = session.closed
        session.closed = True
        self._cancel_sender(session)

        peers = self._sessions.remove(session, notify=not already_closed)
        if peers:
            leave_message = PresenceLeaveMessage(
                project_room_session_id=session.project_room_session_id,
            )
            for peer in peers:
                self.offer(peer, leave_message)
        return already_closed

    async def close_session(
        self,
        session: ProjectRoomSession,
        *,
        code: int,
        reason: str,
    ) -> None:
        already_closed = self.retire(session)
        await self._stop_sender(session)
        if already_closed:
            return
        try:
            session.outbound.put_nowait(None)
        except asyncio.QueueFull:
            pass
        if session.websocket.application_state == WebSocketState.CONNECTED:
            try:
                await session.websocket.close(code=code, reason=reason[:123])
            except Exception:
                logger.debug(
                    "graph_room_close_failed workspace_id=%s project_id=%s "
                    "project_room_session_id=%s",
                    session.workspace_id,
                    session.project_id,
                    session.project_room_session_id,
                    exc_info=True,
                )
