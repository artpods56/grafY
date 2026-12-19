import asyncio
from collections.abc import Callable, Sequence
from uuid import UUID, uuid4

from grafy_core.domain.collaboration import ProjectHead
from grafy_shared.config import RealtimeConfig
from pydantic import BaseModel

from grafy_api.features.view_sessions.contracts import (
    ViewInspection,
)
from grafy_api.realtime.pat_presence import (
    DEFAULT_AGENT_FOCUS_SECONDS,
    DEFAULT_AGENT_PRESENCE_SECONDS,
    AgentActivity,
    AgentPresence,
)
from grafy_api.realtime.presence import (
    DEFAULT_PRESENCE_MAX_UPDATES_PER_SECOND,
    DEFAULT_PRESENCE_TTL_SECONDS,
    RoomPresence,
)
from grafy_api.realtime.progress import RoomProgress
from grafy_api.realtime.protocol import (
    ActorPresentation,
    InstancesChangedMessage,
    InstanceStateEntry,
    NodeProgressMessage,
    PresenceParticipant,
    PresenceUpdateSubmitMessage,
    ProjectCheckpointedMessage,
    ProjectCommandAcceptedMessage,
    ProjectCommandReceiptMessage,
    RoomRehydrateMessage,
    RunFinishedMessage,
)
from grafy_api.realtime.sender import RoomSender
from grafy_api.realtime.sessions import (
    CLOSE_PROJECT_DELETED,
    ProjectRoomSession,
    RoomSessions,
)


class ProjectRoomHub:
    """In-process hub keyed by (workspace_id, project_id)."""

    def __init__(
        self,
        *,
        presence_ttl_seconds: float = DEFAULT_PRESENCE_TTL_SECONDS,
        presence_max_updates_per_second: float = DEFAULT_PRESENCE_MAX_UPDATES_PER_SECOND,
        heartbeat_seconds: float = 0.0,
        agent_focus_seconds: float = DEFAULT_AGENT_FOCUS_SECONDS,
        agent_presence_seconds: float = DEFAULT_AGENT_PRESENCE_SECONDS,
    ) -> None:
        self._lock = asyncio.Lock()
        self._heartbeat_seconds = heartbeat_seconds
        self._sessions = RoomSessions(self._lock)
        self._sender = RoomSender(self._sessions)
        self._agents = AgentPresence(
            self._sessions,
            self._sender,
            agent_focus_seconds=agent_focus_seconds,
            agent_presence_seconds=agent_presence_seconds,
        )
        self._presence = RoomPresence(
            self._sessions,
            self._sender,
            presence_ttl_seconds=presence_ttl_seconds,
            presence_max_updates_per_second=presence_max_updates_per_second,
            agents=self._agents,
        )
        self._progress = RoomProgress()

    @property
    def on_room_empty(self) -> Callable[[UUID, UUID], None] | None:
        return self._sessions.on_room_empty

    @on_room_empty.setter
    def on_room_empty(self, callback: Callable[[UUID, UUID], None] | None) -> None:
        self._sessions.on_room_empty = callback

    @classmethod
    def from_settings(cls, cfg: RealtimeConfig) -> "ProjectRoomHub":
        """Build the hub from the deployment's realtime section."""

        return cls(
            presence_ttl_seconds=cfg.graph_room_presence_ttl_seconds,
            presence_max_updates_per_second=(
                cfg.graph_room_presence_max_updates_per_second
            ),
            heartbeat_seconds=cfg.graph_room_heartbeat_seconds,
            agent_focus_seconds=cfg.graph_room_agent_focus_seconds,
            agent_presence_seconds=cfg.graph_room_agent_presence_seconds,
        )

    @property
    def heartbeat_seconds(self) -> float:
        """How often a room revalidates membership. Zero disables heartbeats."""

        return self._heartbeat_seconds

    async def join(self, session: ProjectRoomSession) -> None:
        """Register a session while keeping outbound delivery gated.

        Messages published after registration are buffered until ``activate``.
        This lets the room route take its authoritative head snapshot and send
        ``room.ready`` before any live event can reach the joining client.
        """

        await self._sessions.join(session)

    async def activate(self, session: ProjectRoomSession) -> None:
        """Release buffered outbound messages for a registered session."""

        await self._sessions.activate(session, self._sender.start)

    async def leave(self, session: ProjectRoomSession) -> None:
        await self._sender.close_session(session, code=1000, reason="left")

    def leave_now(self, session: ProjectRoomSession) -> None:
        """Depart without awaiting: for a caller that may be cancelled mid-departure.

        The registry, the sender task and the peers are settled here, synchronously; what
        this gives up is the bounded wait for the sender and the close frame, both of which
        belong to a socket that a cancelled caller has already lost.
        """

        self._sender.retire(session)

    async def close_session(
        self,
        session: ProjectRoomSession,
        *,
        code: int,
        reason: str,
    ) -> None:
        await self._sender.close_session(session, code=code, reason=reason)

    def new_session_id(self) -> UUID:
        return uuid4()

    async def register_presence(
        self, session: ProjectRoomSession
    ) -> PresenceParticipant:
        return await self._presence.register_presence(session)

    async def participants_for(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
    ) -> list[PresenceParticipant]:
        return await self._presence.participants_for(
            workspace_id=workspace_id, project_id=project_id
        )

    async def apply_presence_update(
        self,
        session: ProjectRoomSession,
        message: PresenceUpdateSubmitMessage,
    ) -> PresenceParticipant | None:
        return await self._presence.apply_presence_update(session, message)

    async def apply_agent_activity(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        actor: ActorPresentation,
        user_id: UUID,
        credential_reference: str,
        activity: AgentActivity,
        inspection: ViewInspection | None = None,
    ) -> PresenceParticipant:
        return await self._agents.apply_agent_activity(
            workspace_id=workspace_id,
            project_id=project_id,
            actor=actor,
            user_id=user_id,
            credential_reference=credential_reference,
            activity=activity,
            inspection=inspection,
        )

    async def view_inspection(
        self,
        workspace_id: UUID,
        project_id: UUID,
        session_id: UUID,
        *,
        credential_reference: str | None,
    ) -> ViewInspection:
        return await self._agents.view_inspection(
            workspace_id,
            project_id,
            session_id,
            credential_reference=credential_reference,
        )

    async def close_view_inspection(
        self,
        workspace_id: UUID,
        project_id: UUID,
        session_id: UUID,
        *,
        credential_reference: str,
    ) -> None:
        return await self._agents.close_view_inspection(
            workspace_id,
            project_id,
            session_id,
            credential_reference=credential_reference,
        )

    async def drop_agent_presence(
        self,
        *,
        workspace_id: UUID,
        credential_reference: str | None = None,
        user_id: UUID | None = None,
    ) -> None:
        return await self._agents.drop_agent_presence(
            workspace_id=workspace_id,
            credential_reference=credential_reference,
            user_id=user_id,
        )

    async def publish_accepted(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        accepted: ProjectCommandAcceptedMessage,
        receipt: ProjectCommandReceiptMessage | None = None,
        receipt_session_id: UUID | None = None,
    ) -> None:
        sessions = await self._sessions.sessions_for(workspace_id, project_id)
        for session in sessions:
            await self._sender.enqueue(session, accepted)
            if (
                receipt is not None
                and receipt_session_id is not None
                and session.project_room_session_id == receipt_session_id
            ):
                await self._sender.enqueue(session, receipt)

    async def deliver_private(
        self,
        session: ProjectRoomSession,
        message: BaseModel,
    ) -> None:
        """Deliver a private message (e.g. idempotent receipt) without fanout."""

        await self._sender.enqueue(session, message)

    async def publish_checkpointed(self, head: ProjectHead) -> None:
        await self.publish_model(
            workspace_id=head.workspace_id,
            project_id=head.project_id,
            message=ProjectCheckpointedMessage(
                room_epoch=head.room_epoch,
                checkpoint_sequence=head.checkpoint_sequence,
                checkpoint_revision=head.checkpoint_revision,
            ),
        )

    async def publish_rehydrate(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        message: RoomRehydrateMessage,
    ) -> None:
        for session in await self._sessions.sessions_for(workspace_id, project_id):
            await self._sender.enqueue(session, message)

    async def publish_model(
        self, *, workspace_id: UUID, project_id: UUID, message: BaseModel
    ) -> None:
        for session in await self._sessions.sessions_for(workspace_id, project_id):
            await self._sender.enqueue(session, message)

    async def publish_node_progress(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        message: NodeProgressMessage,
    ) -> None:
        """Fan out one progress frame and keep it for the next ``room.ready``."""

        async with self._lock:
            self._progress.record((workspace_id, project_id), message)
        await self.publish_transient(
            workspace_id=workspace_id,
            project_id=project_id,
            message=message,
        )

    async def publish_instances_changed(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        message: InstancesChangedMessage,
    ) -> None:
        """Fan out instance deltas and drop progress for instances that left the run."""

        async with self._lock:
            self._progress.evict(workspace_id, project_id, message)
        await self.publish_model(
            workspace_id=workspace_id,
            project_id=project_id,
            message=message,
        )

    async def publish_run_finished(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        message: RunFinishedMessage,
    ) -> None:
        """Fan out a finished Run.

        Which instances that Run was driving is on the following
        ``instances.changed``. Progress for a sibling Run stays until that
        delta, or until ``snapshot_node_progress`` sees they are no longer
        queued or running.
        """

        await self.publish_model(
            workspace_id=workspace_id,
            project_id=project_id,
            message=message,
        )

    async def snapshot_node_progress(
        self,
        workspace_id: UUID,
        project_id: UUID,
        active_instances: Sequence[InstanceStateEntry] = (),
    ) -> tuple[NodeProgressMessage, ...]:
        """Buffered frames for instances that are still queued or running.

        Oldest first. The match is the instance key and, when the snapshot
        carries one, the fingerprint. Anything else is dropped, so a refresh
        does not replay a computation that already finished.
        """

        async with self._lock:
            return self._progress.snapshot(workspace_id, project_id, active_instances)

    async def publish_transient(
        self, *, workspace_id: UUID, project_id: UUID, message: BaseModel
    ) -> None:
        """Fan out a frame a reader may be without: presence delivery, not command delivery.

        A streamed partial is worth exactly one frame and no more, so a subscriber that has
        stopped draining its queue loses this one and keeps its room. The alternative — the
        ``RoomSender.enqueue`` path above — closes a slow consumer, which is how one unread answer
        would turn into everyone on the Project being disconnected every time a model talks
        quickly. What a reader missed is readable: the durable message event follows, and the
        conversation route has the whole text.
        """

        for session in await self._sessions.sessions_for(workspace_id, project_id):
            self._sender.offer(session, message)

    async def close_project(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        code: int = CLOSE_PROJECT_DELETED[0],
        reason: str = CLOSE_PROJECT_DELETED[1],
    ) -> None:
        async with self._lock:
            self._progress.discard((workspace_id, project_id))
            self._agents.discard_agents_locked((workspace_id, project_id))
        for session in await self._sessions.sessions_for(workspace_id, project_id):
            await self._sender.close_session(session, code=code, reason=reason)

    async def close_workspace_user(
        self,
        *,
        workspace_id: UUID,
        user_id: UUID,
        code: int,
        reason: str,
    ) -> None:
        await self.drop_agent_presence(workspace_id=workspace_id, user_id=user_id)
        sessions = await self._sessions.sessions_for_workspace_user(
            workspace_id, user_id
        )
        for session in sessions:
            await self._sender.close_session(session, code=code, reason=reason)

    async def shutdown(self) -> None:
        """Retire every room so the process holding this hub can finish stopping.

        Every sender is cancelled *and awaited* here, within ``SENDER_STOP_TIMEOUT_SECONDS``
        each: a lifespan that returns with a live sender hands that task to the event
        loop's final cleanup, which waits for it without a deadline of its own.
        """

        async with self._lock:
            sessions = self._sessions.drain_locked()
            self._progress.clear()
            self._agents.clear_locked()
        for session in sessions:
            await self._sender.close_session(session, code=1001, reason="shutdown")
