"""Project room sessions and sockets for hub and sender tests."""

from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

from grafy_api.realtime.protocol import ActorPresentation
from grafy_api.realtime.sessions import ProjectRoomSession
from starlette.websockets import WebSocketState


def session(
    websocket: AsyncMock,
    *,
    project_id: UUID,
    actor_id: UUID = UUID(int=1),
    display_name: str = "Owner",
    color: str = "indigo",
) -> ProjectRoomSession:
    return ProjectRoomSession(
        workspace_id=UUID(int=7),
        project_id=project_id,
        project_room_session_id=uuid4(),
        actor_user_id=actor_id,
        credential_reference="test-session",
        authorization_version=1,
        actor_presentation=ActorPresentation(
            actor_id=actor_id,
            display_name=display_name,
            color=color,
        ),
        websocket=websocket,
    )


def mock_socket() -> AsyncMock:
    websocket = AsyncMock()
    websocket.application_state = WebSocketState.CONNECTED
    return websocket


def raising_socket(
    *, error: BaseException | None = None, disconnected: bool = False
) -> AsyncMock:
    """A socket the moment it is written to proves it is gone.

    ``disconnected`` is the quiet one: the peer closed its side, so the socket reports a
    disconnect instead of an error, and the sender has nothing to complain about.
    """

    websocket = mock_socket()
    if disconnected:
        websocket.application_state = WebSocketState.DISCONNECTED
        return websocket

    async def _dead(_payload: dict[str, Any]) -> None:
        raise error or RuntimeError("stream is closed")

    websocket.send_json.side_effect = _dead
    return websocket
