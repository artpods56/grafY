import asyncio
import contextlib
import logging
import time
from collections import OrderedDict, deque
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from uuid import UUID, uuid4, uuid5

from fastapi import WebSocket
from grafy_core.domain.collaboration import ProjectHead
from grafy_core.node_context import MAP_ITEMS_PROGRESS_UNIT
from grafy_shared.config import RealtimeConfig
from pydantic import BaseModel
from starlette.websockets import WebSocketDisconnect, WebSocketState

from grafy_api.realtime.view_sessions import (
    SESSION_TTL_SECONDS,
    SessionConflict,
    SessionMissing,
    ViewInspection,
)
from grafy_api.realtime.protocol import (
    ActorPresentation,
    InstanceKeyEntry,
    InstanceStateEntry,
    InstancesChangedMessage,
    NodeProgressMessage,
    ProjectCheckpointedMessage,
    ProjectCommandAcceptedMessage,
    ProjectCommandReceiptMessage,
    PresenceActivityKind,
    PresenceJoinMessage,
    PresenceLeaveMessage,
    PresenceParticipant,
    PresenceUpdateMessage,
    PresenceUpdateSubmitMessage,
    RoomRehydrateMessage,
    RunFinishedMessage,
)


logger = logging.getLogger(__name__)

OUTBOUND_QUEUE_MAXSIZE = 64
PRESENCE_DROP_QUEUE_WATERMARK = 48

#: How long a departing room waits for its single sender task to stop.
#
#: The sender is cancelled first, so this is the ceiling on an uncooperative task, not
#: on a slow client. It exists because the process that stops this hub is the process
#: that has to exit: an unbounded wait here is a shutdown that never returns, a deploy
#: that hangs, and — under the test client — a `thread.join()` that eats the CI job.
SENDER_STOP_TIMEOUT_SECONDS = 5.0

CLOSE_PERMISSIONS_CHANGED = (4003, "permissions_changed")
CLOSE_ACCESS_REVOKED = (4004, "access_revoked")
CLOSE_PROTOCOL_ERROR = (4008, "protocol_error")
CLOSE_SLOW_CONSUMER = (4009, "slow_consumer")
CLOSE_PROJECT_DELETED = (4010, "project_deleted")

DEFAULT_PRESENCE_TTL_SECONDS = 5.0
DEFAULT_PRESENCE_MAX_UPDATES_PER_SECOND = 20.0
DEFAULT_AGENT_FOCUS_SECONDS = 10.0
DEFAULT_AGENT_PRESENCE_SECONDS = 30.0

#: Agents shown at once in one Project. A token holder can mint tokens freely, so the
#: room, and every ``room.ready`` that lists it, is bounded here instead.
MAX_AGENT_PRESENCE_PER_PROJECT = 16
_AGENT_TIMER_TOLERANCE_SECONDS = 0.001
_AGENT_SESSION_NAMESPACE = UUID("8f0c7a52-3b7e-4c1d-9d2e-5a6b1f4e7c90")

# InstanceStateName is fresh, stale, queued, running, or failed. A card shows
# "working" while the instance is queued or running; those two are the active
# ones a joiner still needs progress for.
_ACTIVE_PROGRESS_STATES = frozenset({"queued", "running"})
_PROGRESS_FRAMES_PER_INSTANCE = 20
_PROGRESS_INSTANCES_PER_PROJECT = 128

type _InstanceIdentity = tuple[UUID, str, tuple[str, ...], str, int | None]
type _RoomKey = tuple[UUID, UUID]


def _instance_identity(instance: InstanceKeyEntry) -> _InstanceIdentity:
    return (
        instance.project_id,
        instance.graph_id,
        instance.call_path,
        instance.node_id,
        instance.map_index,
    )


@dataclass(slots=True)
class _ProgressFrame:
    order: int
    message: NodeProgressMessage


@dataclass(slots=True)
class _InstanceProgress:
    """The frames one computation of an instance reported, for the next joiner.

    A mapped step's own count (``unit == "items"`` with an empty invocation path)
    sits in a slot of its own: each item reports its inner frames too, and those
    would push the count out of a buffer this short within a few items.
    """

    computation_id: UUID
    fingerprint: str
    frames: deque[_ProgressFrame] = field(
        default_factory=lambda: deque(maxlen=_PROGRESS_FRAMES_PER_INSTANCE)
    )
    items: _ProgressFrame | None = None

    def append(self, frame: _ProgressFrame) -> None:
        if _is_items_count(frame.message):
            self.items = frame
            return
        self.frames.append(frame)

    def replay(self) -> list[_ProgressFrame]:
        if self.items is None:
            return list(self.frames)
        return [*self.frames, self.items]


def _is_items_count(message: NodeProgressMessage) -> bool:
    return message.unit == MAP_ITEMS_PROGRESS_UNIT and message.invocation_path == ()


@dataclass(slots=True)
class _ProjectProgress:
    """Recent ``node.progress`` frames for one project, oldest frame first per instance."""

    next_order: int = 0
    instances: OrderedDict[_InstanceIdentity, _InstanceProgress] = field(
        default_factory=OrderedDict
    )

    def record(self, message: NodeProgressMessage) -> None:
        identity = _instance_identity(message.instance)
        bucket = self.instances.get(identity)
        if (
            bucket is None
            or bucket.computation_id != message.computation_id
            or bucket.fingerprint != message.fingerprint
        ):
            bucket = _InstanceProgress(
                computation_id=message.computation_id,
                fingerprint=message.fingerprint,
            )
            self.instances[identity] = bucket
        self.instances.move_to_end(identity)
        self.next_order += 1
        bucket.append(_ProgressFrame(order=self.next_order, message=message))
        while len(self.instances) > _PROGRESS_INSTANCES_PER_PROJECT:
            self.instances.popitem(last=False)

    def evict(self, message: InstancesChangedMessage) -> None:
        for entry in message.removed:
            self.instances.pop(_instance_identity(entry), None)
        for entry in message.changed:
            if entry.state not in _ACTIVE_PROGRESS_STATES:
                self.instances.pop(_instance_identity(entry), None)

    def snapshot(
        self, active_instances: Sequence[InstanceStateEntry]
    ) -> tuple[NodeProgressMessage, ...]:
        live: dict[_InstanceIdentity, str] = {}
        for entry in active_instances:
            if entry.state not in _ACTIVE_PROGRESS_STATES:
                continue
            live[_instance_identity(entry)] = entry.fingerprint
        kept: list[_ProgressFrame] = []
        for identity, bucket in list(self.instances.items()):
            fingerprint = live.get(identity)
            if fingerprint is None or bucket.fingerprint != fingerprint:
                del self.instances[identity]
                continue
            kept.extend(bucket.replay())
        kept.sort(key=lambda frame: frame.order)
        return tuple(frame.message for frame in kept)


@dataclass(slots=True)
class ProjectRoomSession:
    """Ephemeral WebSocket connection identity — not an authorization grant."""

    workspace_id: UUID
    project_id: UUID
    project_room_session_id: UUID
    actor_user_id: UUID
    credential_reference: str | None
    authorization_version: int
    actor_presentation: ActorPresentation
    websocket: WebSocket
    outbound: asyncio.Queue[BaseModel | None] = field(
        default_factory=lambda: asyncio.Queue(maxsize=OUTBOUND_QUEUE_MAXSIZE)
    )
    sender_task: asyncio.Task[None] | None = None
    closed: bool = False


@dataclass(slots=True)
class _PresenceEntry:
    participant: PresenceParticipant
    updated_at: float
    last_accept_at: float


@dataclass(frozen=True, slots=True)
class AgentActivity:
    """Where a PAT client just worked: what its accepted batch touched."""

    graph_id: str | None = None
    node_ids: tuple[str, ...] = ()
    edge_ids: tuple[str, ...] = ()
    activity: PresenceActivityKind | None = None


@dataclass(slots=True)
class _AgentPresence:
    """A PAT client in a room: a participant with no socket and a timer instead.

    ``credential_reference`` and ``user_id`` stay here, never in the participant, so a
    revoked token or a removed member can take its agent out of the room without the
    wire ever naming a credential.
    """

    participant: PresenceParticipant
    user_id: UUID
    credential_reference: str
    focus_until: float
    expires_at: float
    inspection: ViewInspection | None = None
    timer: asyncio.TimerHandle | None = None

    def timer_cancel(self) -> None:
        if self.timer is not None:
            self.timer.cancel()
            self.timer = None


def agent_session_id(project_id: UUID, credential_reference: str) -> UUID:
    """The opaque id a PAT client shows under: stable per token and Project, not a socket's.

    A hash, so the id reveals nothing about the token and the same token is a different
    participant in every Project.
    """

    return uuid5(_AGENT_SESSION_NAMESPACE, f"{project_id}:{credential_reference}")


def _has_focus(participant: PresenceParticipant) -> bool:
    return bool(
        participant.selected_node_ids
        or participant.selected_edge_ids
        or participant.activity is not None
        or participant.activity_target_ids
    )


@dataclass(slots=True)
class _RoomMember:
    """A registered room participant co-located with its ephemeral presence.

    Presence lives on the member so a delayed update cannot recreate it after
    the member has closed; TTL expiry clears presence, never membership.
    """

    session: ProjectRoomSession
    presence: _PresenceEntry | None = None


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
        self._rooms: dict[tuple[UUID, UUID], dict[UUID, _RoomMember]] = {}
        self._agents: dict[_RoomKey, dict[UUID, _AgentPresence]] = {}
        self._agent_focus_seconds = agent_focus_seconds
        self._agent_presence_seconds = agent_presence_seconds
        self._lock = asyncio.Lock()
        self._presence_ttl_seconds = presence_ttl_seconds
        self._presence_min_interval = (
            0.0
            if presence_max_updates_per_second <= 0
            else 1.0 / presence_max_updates_per_second
        )
        self._heartbeat_seconds = heartbeat_seconds
        self.on_room_empty: Callable[[UUID, UUID], None] | None = None
        self._progress: dict[_RoomKey, _ProjectProgress] = {}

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

        key = (session.workspace_id, session.project_id)
        async with self._lock:
            room = self._rooms.setdefault(key, {})
            room[session.project_room_session_id] = _RoomMember(session=session)

    async def activate(self, session: ProjectRoomSession) -> None:
        """Release buffered outbound messages for a registered session."""

        key = (session.workspace_id, session.project_id)
        async with self._lock:
            room = self._rooms.get(key)
            member = (
                room.get(session.project_room_session_id) if room is not None else None
            )
            if (
                session.closed
                or member is None
                or member.session is not session
                or session.sender_task is not None
            ):
                return
            session.sender_task = asyncio.create_task(self._sender_loop(session))

    async def leave(self, session: ProjectRoomSession) -> None:
        await self._close_session(session, code=1000, reason="left")

    def leave_now(self, session: ProjectRoomSession) -> None:
        """Depart without awaiting: for a caller that may be cancelled mid-departure.

        The registry, the sender task and the peers are settled here, synchronously; what
        this gives up is the bounded wait for the sender and the close frame, both of which
        belong to a socket that a cancelled caller has already lost.
        """

        self._retire(session)

    async def close_session(
        self,
        session: ProjectRoomSession,
        *,
        code: int,
        reason: str,
    ) -> None:
        await self._close_session(session, code=code, reason=reason)

    def new_session_id(self) -> UUID:
        return uuid4()

    async def register_presence(
        self, session: ProjectRoomSession
    ) -> PresenceParticipant:
        """Add the session to ephemeral presence and fan out ``presence.join``."""

        now = time.monotonic()
        participant = PresenceParticipant(
            project_room_session_id=session.project_room_session_id,
            actor=session.actor_presentation,
            presence_sequence=0,
        )
        key = (session.workspace_id, session.project_id)
        async with self._lock:
            removed, cleared = self._expire_locked(key, now)
            room = self._rooms.setdefault(key, {})
            member = room.setdefault(
                session.project_room_session_id,
                _RoomMember(session=session),
            )
            member.presence = _PresenceEntry(
                participant=participant,
                updated_at=now,
                last_accept_at=0.0,
            )
            recipients = [
                peer.session
                for peer in room.values()
                if peer.session.project_room_session_id
                != session.project_room_session_id
                and not peer.session.closed
            ]
        await self._fanout_expiry(
            workspace_id=session.workspace_id,
            project_id=session.project_id,
            removed=removed,
            cleared=cleared,
        )
        join_message = PresenceJoinMessage(participant=participant)
        for peer in recipients:
            await self._enqueue_presence(peer, join_message)
        return participant

    async def participants_for(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
    ) -> list[PresenceParticipant]:
        now = time.monotonic()
        key = (workspace_id, project_id)
        async with self._lock:
            removed, cleared = self._expire_locked(key, now)
            self._sweep_agents(key, now)
            room = self._rooms.get(key, {})
            participants = [
                member.presence.participant
                for member in room.values()
                if member.presence is not None
            ]
            participants.extend(
                self._agent_snapshot(agent, now)
                for agent in self._agents.get(key, {}).values()
            )
        await self._fanout_expiry(
            workspace_id=workspace_id,
            project_id=project_id,
            removed=removed,
            cleared=cleared,
        )
        return participants

    async def apply_presence_update(
        self,
        session: ProjectRoomSession,
        message: PresenceUpdateSubmitMessage,
    ) -> PresenceParticipant | None:
        """Accept a rate-limited presence update and fan it out.

        Returns ``None`` when the update is dropped as stale or over budget.
        """

        now = time.monotonic()
        key = (session.workspace_id, session.project_id)
        async with self._lock:
            removed, cleared = self._expire_locked(key, now)
            room = self._rooms.get(key) or {}
            member = room.get(session.project_room_session_id)
            # A delayed update must match the exact open registered session; it
            # must never recreate presence for an already-closed member.
            if member is None or member.session is not session or session.closed:
                drop = True
                participant = None
                recipients: list[ProjectRoomSession] = []
            else:
                entry = member.presence
                if entry is None:
                    entry = _PresenceEntry(
                        participant=PresenceParticipant(
                            project_room_session_id=session.project_room_session_id,
                            actor=session.actor_presentation,
                            presence_sequence=0,
                        ),
                        updated_at=now,
                        last_accept_at=0.0,
                    )
                    member.presence = entry
                if message.presence_sequence <= entry.participant.presence_sequence:
                    drop = True
                    participant = None
                    recipients = []
                elif (
                    self._presence_min_interval > 0
                    and entry.last_accept_at > 0
                    and (now - entry.last_accept_at) < self._presence_min_interval
                ):
                    drop = True
                    participant = None
                    recipients = []
                else:
                    drop = False
                    participant = PresenceParticipant(
                        project_room_session_id=session.project_room_session_id,
                        actor=session.actor_presentation,
                        graph_id=message.graph_id,
                        presence_sequence=message.presence_sequence,
                        cursor=message.cursor,
                        selected_node_ids=message.selected_node_ids,
                        selected_edge_ids=message.selected_edge_ids,
                        activity=message.activity,
                        activity_target_ids=message.activity_target_ids,
                        transient_node_positions=message.transient_node_positions,
                    )
                    entry.participant = participant
                    entry.updated_at = now
                    entry.last_accept_at = now
                    recipients = [
                        peer.session
                        for peer in room.values()
                        if peer.session.project_room_session_id
                        != session.project_room_session_id
                        and not peer.session.closed
                    ]
        await self._fanout_expiry(
            workspace_id=session.workspace_id,
            project_id=session.project_id,
            removed=removed,
            cleared=cleared,
        )
        if drop or participant is None:
            return None
        update_message = PresenceUpdateMessage(participant=participant)
        for peer in recipients:
            await self._enqueue_presence(peer, update_message)
        return participant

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
        """Show a PAT client in the room where its accepted batch landed.

        The caller has already had the batch accepted under the token's authority; this
        only tells the room. The first activity announces the agent (``presence.join``),
        every one after it moves its focus and restarts its lifetime, and a timer, not a
        socket, takes both away again.
        """

        now = time.monotonic()
        key = (workspace_id, project_id)
        canvas_id = agent_session_id(project_id, credential_reference)
        session_id = canvas_id
        lifetime = self._agent_presence_seconds
        async with self._lock:
            self._sweep_agents(key, now)
            if inspection is not None:
                lifetime = SESSION_TTL_SECONDS
                session_id = inspection.state.session_id
                if inspection.state.revision > 1:
                    # A call may have been running while the owner moved on or
                    # revoked its token. Never resurrect an expired session.
                    current = self._lookup_inspection(
                        key, session_id, credential_reference
                    )
                    if current.state.revision + 1 != inspection.state.revision:
                        raise SessionConflict("Session changed while updating")
                self._remove_agent(key, canvas_id)
            agents = self._agents.setdefault(key, {})
            previous = agents.get(session_id)
            if previous is None:
                while len(agents) >= MAX_AGENT_PRESENCE_PER_PROJECT:
                    oldest = min(agents, key=lambda item: agents[item].expires_at)
                    self._remove_agent(key, oldest)
                joined = PresenceParticipant(
                    project_room_session_id=session_id,
                    source="agent",
                    expires_in_seconds=lifetime,
                    actor=actor,
                    presence_sequence=0,
                )
                self._offer_room(key, PresenceJoinMessage(participant=joined))
                sequence = 1
            else:
                previous.timer_cancel()
                sequence = previous.participant.presence_sequence + 1
            participant = PresenceParticipant(
                project_room_session_id=session_id,
                source="agent",
                expires_in_seconds=lifetime,
                actor=actor,
                graph_id=activity.graph_id,
                view_session=None if inspection is None else inspection.state.focus(),
                presence_sequence=sequence,
                selected_node_ids=activity.node_ids,
                selected_edge_ids=activity.edge_ids,
                activity=activity.activity,
                activity_target_ids=activity.node_ids if activity.activity else (),
            )
            entry = _AgentPresence(
                participant=participant,
                user_id=user_id,
                credential_reference=credential_reference,
                focus_until=now + self._agent_focus_seconds,
                expires_at=now + lifetime,
                inspection=inspection,
            )
            agents[session_id] = entry
            self._arm_agent_timer(key, session_id, entry)
            self._offer_room(key, PresenceUpdateMessage(participant=participant))
        return participant

    def _lookup_inspection(
        self,
        key: _RoomKey,
        session_id: UUID,
        credential_reference: str | None,
    ) -> ViewInspection:
        entry = self._agents.get(key, {}).get(session_id)
        if entry is None or entry.inspection is None:
            raise SessionMissing
        if (
            credential_reference is not None
            and entry.credential_reference != credential_reference
        ):
            raise SessionMissing
        return entry.inspection

    async def view_inspection(
        self,
        workspace_id: UUID,
        project_id: UUID,
        session_id: UUID,
        *,
        credential_reference: str | None,
    ) -> ViewInspection:
        """A project browser may follow. A PAT can only read its own session."""
        key = (workspace_id, project_id)
        async with self._lock:
            self._sweep_agents(key, time.monotonic())
            return self._lookup_inspection(key, session_id, credential_reference)

    async def close_view_inspection(
        self,
        workspace_id: UUID,
        project_id: UUID,
        session_id: UUID,
        *,
        credential_reference: str,
    ) -> None:
        key = (workspace_id, project_id)
        async with self._lock:
            self._sweep_agents(key, time.monotonic())
            _ = self._lookup_inspection(key, session_id, credential_reference)
            self._remove_agent(key, session_id)

    async def drop_agent_presence(
        self,
        *,
        workspace_id: UUID,
        credential_reference: str | None = None,
        user_id: UUID | None = None,
    ) -> None:
        """Take PAT clients out of every room of a Workspace.

        For a token that was revoked, or a member whose access ended: either filter, or
        both, narrows which agents go. With neither nothing is dropped.
        """

        if credential_reference is None and user_id is None:
            return
        async with self._lock:
            for key, agents in list(self._agents.items()):
                if key[0] != workspace_id:
                    continue
                for session_id, entry in list(agents.items()):
                    if (
                        credential_reference is not None
                        and entry.credential_reference != credential_reference
                    ):
                        continue
                    if user_id is not None and entry.user_id != user_id:
                        continue
                    self._remove_agent(key, session_id)

    async def publish_accepted(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        accepted: ProjectCommandAcceptedMessage,
        receipt: ProjectCommandReceiptMessage | None = None,
        receipt_session_id: UUID | None = None,
    ) -> None:
        sessions = await self._sessions_for(workspace_id, project_id)
        for session in sessions:
            await self._enqueue(session, accepted)
            if (
                receipt is not None
                and receipt_session_id is not None
                and session.project_room_session_id == receipt_session_id
            ):
                await self._enqueue(session, receipt)

    async def deliver_private(
        self,
        session: ProjectRoomSession,
        message: BaseModel,
    ) -> None:
        """Deliver a private message (e.g. idempotent receipt) without fanout."""

        await self._enqueue(session, message)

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
        for session in await self._sessions_for(workspace_id, project_id):
            await self._enqueue(session, message)

    async def publish_model(
        self, *, workspace_id: UUID, project_id: UUID, message: BaseModel
    ) -> None:
        for session in await self._sessions_for(workspace_id, project_id):
            await self._enqueue(session, message)

    async def publish_node_progress(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        message: NodeProgressMessage,
    ) -> None:
        """Fan out one progress frame and keep it for the next ``room.ready``."""

        async with self._lock:
            room = self._progress.setdefault(
                (workspace_id, project_id), _ProjectProgress()
            )
            room.record(message)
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
            self._evict_progress(workspace_id, project_id, message)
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
            room = self._progress.get((workspace_id, project_id))
            if room is None:
                return ()
            frames = room.snapshot(active_instances)
            self._drop_progress_if_empty(workspace_id, project_id)
            return frames

    def _evict_progress(
        self,
        workspace_id: UUID,
        project_id: UUID,
        message: InstancesChangedMessage,
    ) -> None:
        room = self._progress.get((workspace_id, project_id))
        if room is None:
            return
        room.evict(message)
        self._drop_progress_if_empty(workspace_id, project_id)

    def _drop_progress_if_empty(self, workspace_id: UUID, project_id: UUID) -> None:
        room = self._progress.get((workspace_id, project_id))
        if room is not None and not room.instances:
            self._progress.pop((workspace_id, project_id), None)

    async def publish_transient(
        self, *, workspace_id: UUID, project_id: UUID, message: BaseModel
    ) -> None:
        """Fan out a frame a reader may be without: presence delivery, not command delivery.

        A streamed partial is worth exactly one frame and no more, so a subscriber that has
        stopped draining its queue loses this one and keeps its room. The alternative — the
        ``_enqueue`` path above — closes a slow consumer, which is how one unread answer
        would turn into everyone on the Project being disconnected every time a model talks
        quickly. What a reader missed is readable: the durable message event follows, and the
        conversation route has the whole text.
        """

        for session in await self._sessions_for(workspace_id, project_id):
            self._offer(session, message)

    async def close_project(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        code: int = CLOSE_PROJECT_DELETED[0],
        reason: str = CLOSE_PROJECT_DELETED[1],
    ) -> None:
        async with self._lock:
            self._progress.pop((workspace_id, project_id), None)
            self._discard_agents((workspace_id, project_id))
        for session in await self._sessions_for(workspace_id, project_id):
            await self._close_session(session, code=code, reason=reason)

    async def close_workspace_user(
        self,
        *,
        workspace_id: UUID,
        user_id: UUID,
        code: int,
        reason: str,
    ) -> None:
        await self.drop_agent_presence(workspace_id=workspace_id, user_id=user_id)
        sessions = await self._sessions_for_workspace_user(workspace_id, user_id)
        for session in sessions:
            await self._close_session(session, code=code, reason=reason)

    async def shutdown(self) -> None:
        """Retire every room so the process holding this hub can finish stopping.

        Every sender is cancelled *and awaited* here, within ``SENDER_STOP_TIMEOUT_SECONDS``
        each: a lifespan that returns with a live sender hands that task to the event
        loop's final cleanup, which waits for it without a deadline of its own.
        """

        async with self._lock:
            sessions = [
                member.session
                for room in self._rooms.values()
                for member in room.values()
            ]
            self._rooms.clear()
            self._progress.clear()
            for key in list(self._agents):
                self._discard_agents(key)
        for session in sessions:
            await self._close_session(session, code=1001, reason="shutdown")

    async def _sessions_for(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> list[ProjectRoomSession]:
        async with self._lock:
            room = self._rooms.get((workspace_id, project_id), {})
            return [member.session for member in room.values()]

    async def _sessions_for_workspace_user(
        self,
        workspace_id: UUID,
        user_id: UUID,
    ) -> list[ProjectRoomSession]:
        async with self._lock:
            matched: list[ProjectRoomSession] = []
            for (room_workspace_id, _project_id), room in self._rooms.items():
                if room_workspace_id != workspace_id:
                    continue
                for member in room.values():
                    if member.session.actor_user_id == user_id:
                        matched.append(member.session)
            return matched

    def _offer_room(self, key: _RoomKey, message: BaseModel) -> None:
        """Offer a frame to every open session of a room; await-free, so any timer may call it."""

        for member in self._rooms.get(key, {}).values():
            self._offer(member.session, message)

    @staticmethod
    def _agent_snapshot(entry: _AgentPresence, now: float) -> PresenceParticipant:
        return entry.participant.model_copy(
            update={"expires_in_seconds": max(0.0, entry.expires_at - now)}
        )

    def _remove_agent(self, key: _RoomKey, session_id: UUID) -> None:
        agents = self._agents.get(key)
        entry = agents.pop(session_id, None) if agents is not None else None
        if agents is not None and not agents:
            self._agents.pop(key, None)
        if entry is None:
            return
        entry.timer_cancel()
        self._offer_room(key, PresenceLeaveMessage(project_room_session_id=session_id))

    def _discard_agents(self, key: _RoomKey) -> None:
        """Forget a room's agents without announcing: its sessions are going too."""

        for entry in self._agents.pop(key, {}).values():
            entry.timer_cancel()

    def _sweep_agents(self, key: _RoomKey, now: float) -> None:
        """Clear the focus of agents past it and remove agents past their lifetime."""

        agents = self._agents.get(key)
        if not agents:
            return
        slack = _AGENT_TIMER_TOLERANCE_SECONDS
        for session_id, entry in list(agents.items()):
            if now + slack >= entry.expires_at:
                self._remove_agent(key, session_id)
                continue
            if _has_focus(entry.participant) and now + slack >= entry.focus_until:
                entry.participant = entry.participant.model_copy(
                    update={
                        "presence_sequence": entry.participant.presence_sequence + 1,
                        "selected_node_ids": (),
                        "selected_edge_ids": (),
                        "activity": None,
                        "activity_target_ids": (),
                        "expires_in_seconds": max(0.0, entry.expires_at - now),
                    }
                )
                self._offer_room(
                    key, PresenceUpdateMessage(participant=entry.participant)
                )

    def _arm_agent_timer(
        self, key: _RoomKey, session_id: UUID, entry: _AgentPresence
    ) -> None:
        """Wake at the next moment this agent's focus or lifetime runs out."""

        entry.timer_cancel()
        deadline = entry.expires_at
        if _has_focus(entry.participant):
            deadline = min(deadline, entry.focus_until)
        delay = max(0.0, deadline - time.monotonic())
        entry.timer = asyncio.get_running_loop().call_later(
            delay, self._agent_tick, key, session_id
        )

    def _agent_tick(self, key: _RoomKey, session_id: UUID) -> None:
        entry = self._agents.get(key, {}).get(session_id)
        if entry is None:
            return
        entry.timer = None
        self._sweep_agents(key, time.monotonic())
        entry = self._agents.get(key, {}).get(session_id)
        if entry is not None:
            self._arm_agent_timer(key, session_id, entry)

    def _expire_locked(
        self,
        key: tuple[UUID, UUID],
        now: float,
    ) -> tuple[list[UUID], list[PresenceParticipant]]:
        """Clear stale cursor/activity fields; clear presence idle past 2× TTL.

        TTL expiry clears presence but never room membership, so a participant
        that stops updating stays registered until it closes.
        """

        room = self._rooms.get(key)
        if not room:
            return [], []
        removed: list[UUID] = []
        cleared: list[PresenceParticipant] = []
        ttl = self._presence_ttl_seconds
        remove_after = ttl * 2
        for session_id, member in list(room.items()):
            entry = member.presence
            if entry is None:
                continue
            age = now - entry.updated_at
            if age >= remove_after:
                member.presence = None
                removed.append(session_id)
                continue
            if age < ttl:
                continue
            participant = entry.participant
            if (
                participant.cursor is None
                and not participant.selected_node_ids
                and not participant.selected_edge_ids
                and participant.activity is None
                and not participant.activity_target_ids
                and not participant.transient_node_positions
            ):
                continue
            entry.participant = PresenceParticipant(
                project_room_session_id=participant.project_room_session_id,
                actor=participant.actor,
                presence_sequence=participant.presence_sequence,
            )
            cleared.append(entry.participant)
        return removed, cleared

    async def _fanout_expiry(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        removed: list[UUID],
        cleared: list[PresenceParticipant],
    ) -> None:
        if not removed and not cleared:
            return
        sessions = await self._sessions_for(workspace_id, project_id)
        for session_id in removed:
            message = PresenceLeaveMessage(project_room_session_id=session_id)
            for session in sessions:
                await self._enqueue_presence(session, message)
        for participant in cleared:
            message = PresenceUpdateMessage(participant=participant)
            for session in sessions:
                if (
                    session.project_room_session_id
                    == participant.project_room_session_id
                ):
                    continue
                await self._enqueue_presence(session, message)

    async def _enqueue(self, session: ProjectRoomSession, message: BaseModel) -> None:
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
            await self._close_session(
                session,
                code=CLOSE_SLOW_CONSUMER[0],
                reason=CLOSE_SLOW_CONSUMER[1],
            )

    def _offer(self, session: ProjectRoomSession, message: BaseModel) -> None:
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

    async def _enqueue_presence(
        self,
        session: ProjectRoomSession,
        message: BaseModel,
    ) -> None:
        self._offer(session, message)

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
                    await self._close_session(session, code=1000, reason="disconnected")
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
            await self._close_session(session, code=1000, reason="disconnected")
        except Exception:
            logger.exception(
                "graph_room_sender_failed workspace_id=%s project_id=%s "
                "project_room_session_id=%s",
                session.workspace_id,
                session.project_id,
                session.project_room_session_id,
            )
            await self._close_session(
                session,
                code=CLOSE_PROTOCOL_ERROR[0],
                reason=CLOSE_PROTOCOL_ERROR[1],
            )

    def _retire(self, session: ProjectRoomSession) -> bool:
        """Mark the session dead, drop it from its room, and tell the peers it left.

        Returns whether it was already closed. Every line here runs without awaiting, which
        is the whole point: a room ends under cancellation as often as under an exception,
        and a departure that still had a registry pop or a ``presence.leave`` behind an
        await would leave a participant that is dead, listed, and never missed.

        No hub lock: every critical section in this class is await-free, so the loop already
        serialises it, and taking the lock would put an await in the one path that must not
        have one.
        """

        already_closed = session.closed
        session.closed = True
        self._cancel_sender(session)
        key = (session.workspace_id, session.project_id)
        room = self._rooms.get(key)
        if room is not None:
            member = room.get(session.project_room_session_id)
            if member is not None and member.session is session:
                had_presence = member.presence is not None
                room.pop(session.project_room_session_id, None)
                if had_presence and not already_closed:
                    leave_message = PresenceLeaveMessage(
                        project_room_session_id=session.project_room_session_id,
                    )
                    for peer in room.values():
                        if peer.session is not session:
                            self._offer(peer.session, leave_message)
            if not room:
                self._rooms.pop(key, None)
                if self.on_room_empty is not None:
                    self.on_room_empty(*key)
        return already_closed

    async def _close_session(
        self,
        session: ProjectRoomSession,
        *,
        code: int,
        reason: str,
    ) -> None:
        already_closed = self._retire(session)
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
