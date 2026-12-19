import asyncio
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from uuid import UUID

from fastapi import WebSocket
from pydantic import BaseModel

from grafy_api.realtime.protocol import (
    ActorPresentation,
    PresenceParticipant,
)

OUTBOUND_QUEUE_MAXSIZE = 64
CLOSE_PERMISSIONS_CHANGED = (4003, "permissions_changed")
CLOSE_ACCESS_REVOKED = (4004, "access_revoked")
CLOSE_PROTOCOL_ERROR = (4008, "protocol_error")
CLOSE_SLOW_CONSUMER = (4009, "slow_consumer")
CLOSE_PROJECT_DELETED = (4010, "project_deleted")
type RoomKey = tuple[UUID, UUID]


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
class PresenceEntry:
    participant: PresenceParticipant
    updated_at: float
    last_accept_at: float


@dataclass(slots=True)
class RoomMember:
    """A registered room participant co-located with its ephemeral presence.

    Presence lives on the member so a delayed update cannot recreate it after
    the member has closed; TTL expiry clears presence, never membership.
    """

    session: ProjectRoomSession
    presence: PresenceEntry | None = None


class RoomSessions:
    """Membership and delivery admission, protected by the hub's shared lock."""

    def __init__(self, lock: asyncio.Lock) -> None:
        self.lock = lock
        self._rooms: dict[RoomKey, dict[UUID, RoomMember]] = {}
        self.on_room_empty: Callable[[UUID, UUID], None] | None = None

    def members(self, key: RoomKey) -> Mapping[UUID, RoomMember]:
        return self._rooms.get(key, {})

    def ensure_member(self, session: ProjectRoomSession) -> RoomMember:
        key = (session.workspace_id, session.project_id)
        return self._rooms.setdefault(key, {}).setdefault(
            session.project_room_session_id, RoomMember(session=session)
        )

    async def join(self, session: ProjectRoomSession) -> None:
        """Register a session while keeping outbound delivery gated.

        Messages published after registration are buffered until ``activate``.
        This lets the room route take its authoritative head snapshot and send
        ``room.ready`` before any live event can reach the joining client.
        """

        key = (session.workspace_id, session.project_id)
        async with self.lock:
            room = self._rooms.setdefault(key, {})
            room[session.project_room_session_id] = RoomMember(session=session)

    async def activate(
        self, session: ProjectRoomSession, start: Callable[[ProjectRoomSession], None]
    ) -> None:
        """Release buffered outbound messages for a registered session."""

        key = (session.workspace_id, session.project_id)
        async with self.lock:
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
            start(session)

    def remove(
        self, session: ProjectRoomSession, *, notify: bool
    ) -> list[ProjectRoomSession]:
        """Unregister the exact socket, returning peers owed a departure frame."""

        key = (session.workspace_id, session.project_id)
        room = self._rooms.get(key)
        if room is None:
            return []
        member = room.get(session.project_room_session_id)
        if member is None or member.session is not session:
            return []
        del room[session.project_room_session_id]
        if not room:
            self._rooms.pop(key)
            if self.on_room_empty is not None:
                self.on_room_empty(*key)
        if not notify or member.presence is None:
            return []
        return [peer.session for peer in room.values() if peer.session is not session]

    def registered(self) -> list[ProjectRoomSession]:
        return [
            member.session for room in self._rooms.values() for member in room.values()
        ]

    def drain_locked(self) -> list[ProjectRoomSession]:
        sessions = self.registered()
        self._rooms.clear()
        return sessions

    async def sessions_for(
        self,
        workspace_id: UUID,
        project_id: UUID,
    ) -> list[ProjectRoomSession]:
        async with self.lock:
            room = self._rooms.get((workspace_id, project_id), {})
            return [member.session for member in room.values()]

    async def sessions_for_workspace_user(
        self,
        workspace_id: UUID,
        user_id: UUID,
    ) -> list[ProjectRoomSession]:
        async with self.lock:
            matched: list[ProjectRoomSession] = []
            for (room_workspace_id, _project_id), room in self._rooms.items():
                if room_workspace_id != workspace_id:
                    continue
                for member in room.values():
                    if member.session.actor_user_id == user_id:
                        matched.append(member.session)
            return matched
