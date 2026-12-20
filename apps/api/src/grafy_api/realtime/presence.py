import time
from uuid import UUID

from grafy_api.realtime.protocol import (
    PresenceJoinMessage,
    PresenceLeaveMessage,
    PresenceParticipant,
    PresenceUpdateMessage,
    PresenceUpdateSubmitMessage,
)
from grafy_api.realtime.sender import RoomSender
from grafy_api.realtime.sessions import (
    PresenceEntry,
    ProjectRoomSession,
    RoomSessions,
)

from grafy_api.realtime.pat_presence import AgentPresence

DEFAULT_PRESENCE_TTL_SECONDS = 5.0
DEFAULT_PRESENCE_MAX_UPDATES_PER_SECOND = 20.0


class RoomPresence:
    """Browser presence, token-based agents and their view sessions share one room lock."""

    def __init__(
        self,
        sessions: RoomSessions,
        sender: RoomSender,
        *,
        presence_ttl_seconds: float,
        presence_max_updates_per_second: float,
        agents: AgentPresence,
    ) -> None:
        self._sessions = sessions
        self._sender = sender
        self._lock = sessions.lock
        self._agents = agents
        self._presence_ttl_seconds = presence_ttl_seconds
        self._presence_min_interval = (
            0.0
            if presence_max_updates_per_second <= 0
            else 1.0 / presence_max_updates_per_second
        )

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
            member = self._sessions.ensure_member(session)
            room = self._sessions.members(key)
            member.presence = PresenceEntry(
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
            self._sender.offer(peer, join_message)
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
            room = self._sessions.members(key)
            participants = [
                member.presence.participant
                for member in room.values()
                if member.presence is not None
            ]
            participants.extend(self._agents.participants_locked(key, now))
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
            room = self._sessions.members(key)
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
                    entry = PresenceEntry(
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
            self._sender.offer(peer, update_message)
        return participant

    def _expire_locked(
        self,
        key: tuple[UUID, UUID],
        now: float,
    ) -> tuple[list[UUID], list[PresenceParticipant]]:
        """Clear stale cursor/activity fields; clear presence idle past 2× TTL.

        TTL expiry clears presence but never room membership, so a participant
        that stops updating stays registered until it closes.
        """

        room = self._sessions.members(key)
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
        sessions = await self._sessions.sessions_for(workspace_id, project_id)
        for session_id in removed:
            message = PresenceLeaveMessage(project_room_session_id=session_id)
            for session in sessions:
                self._sender.offer(session, message)
        for participant in cleared:
            message = PresenceUpdateMessage(participant=participant)
            for session in sessions:
                if (
                    session.project_room_session_id
                    == participant.project_room_session_id
                ):
                    continue
                self._sender.offer(session, message)
