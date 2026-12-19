import asyncio
from uuid import UUID

from grafy_core.application.identity import IdentityService
from grafy_core.domain.errors import (
    CapabilityDeniedError,
    NotFoundError,
    UserDisabledError,
)
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceCapability,
)

from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.realtime.protocol import (
    PresenceUpdateSubmitMessage,
    RoomHeartbeatMessage,
)
from grafy_api.realtime.sessions import (
    CLOSE_ACCESS_REVOKED,
    CLOSE_PERMISSIONS_CHANGED,
    ProjectRoomSession,
)


async def authorize_room(
    identity: IdentityService,
    *,
    actor: ActorContext,
    workspace_id: UUID,
) -> WorkspaceAccess:
    """Membership for the room only: the document and the Run list come after it."""

    access = await identity.authorize(
        actor=actor,
        workspace_id=workspace_id,
        capability=WorkspaceCapability.JOIN_PROJECT_ROOM,
    )
    access.require(WorkspaceCapability.VIEW_PROJECT)
    return access


async def heartbeat_loop(
    *,
    session: ProjectRoomSession,
    actor: ActorContext,
    hub: ProjectRoomHub,
    identity: IdentityService,
    interval: float,
) -> None:
    """Keepalive and membership revalidation for a quiet-or-busy room.

    Returning here means the room is closed: the receive loop then ends on the closed
    socket the same way it ends on any disconnect.
    """

    while True:
        await asyncio.sleep(interval)
        still_open = await _revalidate_and_heartbeat(
            session=session,
            actor=actor,
            hub=hub,
            identity=identity,
        )
        if not still_open:
            return


async def _revalidate_and_heartbeat(
    *,
    session: ProjectRoomSession,
    actor: ActorContext,
    hub: ProjectRoomHub,
    identity: IdentityService,
) -> bool:
    """Reauthorize membership and emit ``room.heartbeat``.

    Covers lost post-commit invalidation (auth tenancy design). Role or view changes
    close with the stable protocol reasons rather than updating capabilities in place.
    """

    if session.closed:
        return False
    try:
        access = await authorize_room(
            identity,
            actor=actor,
            workspace_id=session.workspace_id,
        )
    except (NotFoundError, CapabilityDeniedError, UserDisabledError):
        await hub.close_session(
            session,
            code=CLOSE_ACCESS_REVOKED[0],
            reason=CLOSE_ACCESS_REVOKED[1],
        )
        return False
    if access.membership.authorization_version != session.authorization_version:
        await hub.close_session(
            session,
            code=CLOSE_PERMISSIONS_CHANGED[0],
            reason=CLOSE_PERMISSIONS_CHANGED[1],
        )
        return False
    await hub.deliver_private(
        session,
        RoomHeartbeatMessage(
            authorization_version=access.membership.authorization_version,
        ),
    )
    return True


async def handle_presence_update(
    *,
    session: ProjectRoomSession,
    actor: ActorContext,
    hub: ProjectRoomHub,
    identity: IdentityService,
    message: PresenceUpdateSubmitMessage,
) -> None:
    try:
        access = await identity.authorize(
            actor=actor,
            workspace_id=session.workspace_id,
            capability=WorkspaceCapability.PUBLISH_PRESENCE,
        )
        access.require(WorkspaceCapability.PUBLISH_PRESENCE)
    except CapabilityDeniedError:
        # Best-effort channel: lack of publish_presence drops the update only.
        return
    except (NotFoundError, UserDisabledError):
        await hub.close_session(
            session,
            code=CLOSE_ACCESS_REVOKED[0],
            reason=CLOSE_ACCESS_REVOKED[1],
        )
        return
    await hub.apply_presence_update(session, message)
