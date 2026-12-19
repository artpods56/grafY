import asyncio
import time
from dataclasses import dataclass
from uuid import UUID, uuid5

from pydantic import BaseModel

from grafy_api.features.view_sessions.contracts import (
    SESSION_TTL_SECONDS,
    ViewInspection,
)
from grafy_api.realtime.protocol import (
    ActorPresentation,
    PresenceActivityKind,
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
    RoomKey,
    RoomSessions,
)
from grafy_api.realtime.view_sessions import ViewSessionStore, inspection_focus

DEFAULT_PRESENCE_TTL_SECONDS = 5.0
DEFAULT_PRESENCE_MAX_UPDATES_PER_SECOND = 20.0
DEFAULT_AGENT_FOCUS_SECONDS = 10.0
DEFAULT_AGENT_PRESENCE_SECONDS = 30.0

#: Agents shown at once in one Project. A token holder can mint tokens freely, so the
#: room, and every ``room.ready`` that lists it, is bounded here instead.
MAX_AGENT_PRESENCE_PER_PROJECT = 16
_AGENT_TIMER_TOLERANCE_SECONDS = 0.001
_AGENT_SESSION_NAMESPACE = UUID("8f0c7a52-3b7e-4c1d-9d2e-5a6b1f4e7c90")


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


class RoomPresence:
    """Browser presence, token-based agents and their view sessions share one room lock."""

    def __init__(
        self,
        sessions: RoomSessions,
        sender: RoomSender,
        *,
        presence_ttl_seconds: float,
        presence_max_updates_per_second: float,
        agent_focus_seconds: float,
        agent_presence_seconds: float,
    ) -> None:
        self._sessions = sessions
        self._sender = sender
        self._lock = sessions.lock
        self._agents: dict[RoomKey, dict[UUID, _AgentPresence]] = {}
        self._agent_focus_seconds = agent_focus_seconds
        self._agent_presence_seconds = agent_presence_seconds
        self._view_sessions = ViewSessionStore(
            entries=self._agents,
            lock=self._lock,
            sweep=self._sweep_agents,
            remove=self._remove_agent,
        )
        self._presence_ttl_seconds = presence_ttl_seconds
        self._presence_min_interval = (
            0.0
            if presence_max_updates_per_second <= 0
            else 1.0 / presence_max_updates_per_second
        )

    def clear_locked(self) -> None:
        for key in list(self._agents):
            self.discard_agents_locked(key)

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
            self._sweep_agents(key, now)
            room = self._sessions.members(key)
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
                self._view_sessions.check_revision_locked(
                    key, credential_reference, inspection
                )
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
                view_session=inspection_focus(inspection),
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

    async def view_inspection(
        self,
        workspace_id: UUID,
        project_id: UUID,
        session_id: UUID,
        *,
        credential_reference: str | None,
    ) -> ViewInspection:
        """A project browser may follow. A PAT can only read its own session."""
        return await self._view_sessions.read(
            (workspace_id, project_id), session_id, credential_reference
        )

    async def close_view_inspection(
        self,
        workspace_id: UUID,
        project_id: UUID,
        session_id: UUID,
        *,
        credential_reference: str,
    ) -> None:
        await self._view_sessions.close(
            (workspace_id, project_id), session_id, credential_reference
        )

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

    def _offer_room(self, key: RoomKey, message: BaseModel) -> None:
        """Offer a frame to every open session of a room; await-free, so any timer may call it."""

        for member in self._sessions.members(key).values():
            self._sender.offer(member.session, message)

    @staticmethod
    def _agent_snapshot(entry: _AgentPresence, now: float) -> PresenceParticipant:
        return entry.participant.model_copy(
            update={"expires_in_seconds": max(0.0, entry.expires_at - now)}
        )

    def _remove_agent(self, key: RoomKey, session_id: UUID) -> None:
        agents = self._agents.get(key)
        entry = agents.pop(session_id, None) if agents is not None else None
        if agents is not None and not agents:
            self._agents.pop(key, None)
        if entry is None:
            return
        entry.timer_cancel()
        self._offer_room(key, PresenceLeaveMessage(project_room_session_id=session_id))

    def discard_agents_locked(self, key: RoomKey) -> None:
        """Forget a room's agents without announcing: its sessions are going too."""

        for entry in self._agents.pop(key, {}).values():
            entry.timer_cancel()

    def _sweep_agents(self, key: RoomKey, now: float) -> None:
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
        self, key: RoomKey, session_id: UUID, entry: _AgentPresence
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

    def _agent_tick(self, key: RoomKey, session_id: UUID) -> None:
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
