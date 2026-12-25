"""The Project room: one WebSocket per participant (ADR 0020).

A Project is the collaborative document, so a Project is what a room is for. The
route keeps the shape the graph room earned and changes only its nouns:

* **Admission is authorization.** Origin, then ``join_project_room`` with
  ``view_project``, then the head. A Project of another Workspace is a 404, the same
  answer as one that was never opened.
* **The snapshot comes first.** The session registers with the hub, the head is read,
  ``room.ready`` is written straight to the socket, and only then is the session
  activated — so a command committed while the head was being read arrives after
  the head it moved past, never instead of it.
* **One writer after activation.** Everything the room sends goes through the hub's
  single sender task, which is what keeps fanout, private receipts and heartbeats in
  one FIFO and keeps a slow consumer bounded.
* **Edits and Runs share one room.** An accepted batch is fanned out and then handed
  to the Run service, which re-derives instance state and publishes
  ``instances.changed``. A Run is announced by the Run service itself, over the same
  hub, whether or not anyone is watching.

Nothing here runs a computation, holds the document, or refuses an edit because
something is computing.
"""

import asyncio
import contextlib
import logging
from typing import Annotated, cast
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, WebSocket, status
from grafy_core.domain.errors import (
    CapabilityDeniedError,
    MissingProjectHeadError,
    NotFoundError,
    UserDisabledError,
)
from grafy_core.domain.identity import (
    ActorContext,
)
from opentelemetry.trace import SpanKind
from pydantic import ValidationError
from starlette.websockets import WebSocketDisconnect

from grafy_api.features.auth.contracts import SESSION_COOKIE
from grafy_api.features.collaboration.dependencies import (
    AuthServiceWsDependency,
    CollaborationWsDependency,
    IdentityServiceWsDependency,
    IdentityUnitOfWorkFactoryWsDependency,
    ProjectRoomHubWsDependency,
    RoomOpening,
    RunServiceWsDependency,
)
from grafy_api.features.projects.contracts import ProjectHeadResponse
from grafy_api.features.runs.contracts import RunAccess, RunRejectedError
from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.realtime.protocol import (
    CLIENT_ROOM_MESSAGE_ADAPTER,
    ActiveRunSummary,
    CapabilitySnapshot,
    InstanceStateEntry,
    ProjectCommandRejectedMessage,
    ProjectCommandSubmitMessage,
    RoomReadyMessage,
)
from grafy_api.realtime.publish import actor_presentation_for
from grafy_api.realtime.run_events import instance_state_entry, run_summaries
from grafy_api.realtime.sessions import CLOSE_PROTOCOL_ERROR, ProjectRoomSession
from grafy_api.shared.app_state import get_identity, get_resources
from grafy_api.shared.auth_dependencies import browser_actor, require_browser_origin
from grafy_api.shared.tracing import tracer

from grafy_api.features.collaboration.commands import (
    bounded_detail,
    handle_command_submit,
)
from grafy_api.features.collaboration.presence import (
    authorize_room,
    handle_presence_update,
    heartbeat_loop,
)

logger = logging.getLogger(__name__)

router = APIRouter(tags=["collaboration"])


def _http_request_from_websocket(websocket: WebSocket) -> Request:
    """Build a GET Request view of the handshake for cookie/session helpers."""

    scope = dict(websocket.scope)
    scope["type"] = "http"
    scope["method"] = "GET"
    scope.setdefault("extensions", {})
    return Request(scope)


async def websocket_browser_actor(
    websocket: WebSocket,
    auth: AuthServiceWsDependency,
) -> ActorContext:
    """Resolve the browser actor for WebSocket admission.

    This dependency is the WebSocket counterpart of the HTTP ``browser_actor`` seam:
    tests override it (or its ``auth_service_ws`` inner dependency) the same way they
    override HTTP dependencies, instead of production code reaching into
    ``app.dependency_overrides``.
    """

    request = _http_request_from_websocket(websocket)
    return await browser_actor(
        request,
        auth,
        request.cookies.get(SESSION_COOKIE),
    )


def _require_websocket_origin(websocket: WebSocket) -> None:
    auth = get_identity(websocket.app).auth_service
    require_browser_origin(
        websocket.headers.get("origin"), auth.trusted_browser_origins
    )


@router.websocket("/workspaces/{workspace_id}/projects/{project_id}/room")
async def join_project_room(
    websocket: WebSocket,
    workspace_id: UUID,
    project_id: UUID,
    # First, so that signing in is part of opening the room.
    opening: RoomOpening,
    hub: ProjectRoomHubWsDependency,
    collaboration: CollaborationWsDependency,
    runs: RunServiceWsDependency,
    identity: IdentityServiceWsDependency,
    uow_factory: IdentityUnitOfWorkFactoryWsDependency,
    actor: Annotated[ActorContext, Depends(websocket_browser_actor)],
) -> None:
    _require_websocket_origin(websocket)
    auto_checkpointer = get_resources(websocket.app).auto_checkpointer
    try:
        access = await authorize_room(identity, actor=actor, workspace_id=workspace_id)
        presentation = await actor_presentation_for(uow_factory, actor)
    except HTTPException:
        raise
    except NotFoundError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except CapabilityDeniedError as exc:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=str(exc),
        ) from exc
    except UserDisabledError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
        ) from exc

    session = ProjectRoomSession(
        workspace_id=workspace_id,
        project_id=project_id,
        project_room_session_id=hub.new_session_id(),
        actor_user_id=actor.user_id,
        credential_reference=actor.credential_reference,
        authorization_version=access.membership.authorization_version,
        actor_presentation=presentation,
        websocket=websocket,
    )
    await hub.join(session)
    try:
        head = await collaboration.get_head(
            actor=actor,
            workspace_id=workspace_id,
            project_id=project_id,
        )
    except (NotFoundError, MissingProjectHeadError) as exc:
        await hub.leave(session)
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=str(exc),
        ) from exc
    except CapabilityDeniedError as exc:
        await hub.leave(session)
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=str(exc),
        ) from exc
    except UserDisabledError as exc:
        await hub.leave(session)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication required",
        ) from exc
    except Exception:
        await hub.leave(session)
        raise

    try:
        await websocket.accept()
        await hub.register_presence(session)
        participants = await hub.participants_for(
            workspace_id=workspace_id,
            project_id=project_id,
        )

        instances = await _instances(runs, workspace_id, project_id)
        ready = RoomReadyMessage(
            workspace_id=workspace_id,
            project_id=project_id,
            project_room_session_id=session.project_room_session_id,
            actor=presentation,
            capabilities=CapabilitySnapshot(
                capabilities=tuple(
                    sorted(access.capabilities, key=lambda item: item.value)
                ),
                authorization_version=access.membership.authorization_version,
            ),
            head=ProjectHeadResponse.from_head(head),
            participants=participants,
            active_runs=await _active_runs(runs, workspace_id, project_id, uow_factory),
            instances=instances,
            node_progress=await hub.snapshot_node_progress(
                workspace_id,
                project_id,
                active_instances=instances,
            ),
        )
        heartbeat_seconds = hub.heartbeat_seconds
        await websocket.send_json(ready.model_dump(mode="json"))
        await hub.activate(session)
        opening.close()
        heartbeat_task: asyncio.Task[None] | None = None
        if heartbeat_seconds > 0:
            # A timer task, not a timeout around the receive: the ASGI receive is an
            # anyio checkpoint, and cancelling it from asyncio raises TypeError on the
            # way out instead of timing out, which killed the room on its first quiet
            # window. A timer also cannot be starved by a chatty client, so membership
            # revalidation happens on schedule however busy the socket is.
            heartbeat_task = asyncio.create_task(
                heartbeat_loop(
                    session=session,
                    actor=actor,
                    hub=hub,
                    identity=identity,
                    interval=heartbeat_seconds,
                )
            )
        try:
            while True:
                raw = await websocket.receive_json()
                try:
                    message = CLIENT_ROOM_MESSAGE_ADAPTER.validate_python(raw)
                except ValidationError as exc:
                    command_id = _unreadable_submit_command_id(raw)
                    if command_id is not None:
                        # A batch the server cannot read is refused like one the
                        # document refuses. Closing instead would hand the client
                        # back the same batch to replay into every new socket.
                        await hub.deliver_private(
                            session,
                            ProjectCommandRejectedMessage(
                                command_id=command_id,
                                error_code="invalid_command",
                                detail=bounded_detail(_validation_detail(exc)),
                            ),
                        )
                        continue
                    await hub.close_session(
                        session,
                        code=CLOSE_PROTOCOL_ERROR[0],
                        reason=CLOSE_PROTOCOL_ERROR[1],
                    )
                    return
                if isinstance(message, ProjectCommandSubmitMessage):
                    with tracer().start_as_current_span(
                        "room.command",
                        kind=SpanKind.SERVER,
                        attributes={
                            "grafy.workspace_id": str(workspace_id),
                            "grafy.project_id": str(project_id),
                            "grafy.room_session_id": str(
                                session.project_room_session_id
                            ),
                            "grafy.command_id": str(message.command_id),
                            "grafy.command_count": len(message.commands),
                        },
                    ):
                        await handle_command_submit(
                            session=session,
                            actor=actor,
                            collaboration=collaboration,
                            runs=runs,
                            hub=hub,
                            message=message,
                            auto_checkpointer=auto_checkpointer,
                        )
                else:
                    await handle_presence_update(
                        session=session,
                        actor=actor,
                        hub=hub,
                        identity=identity,
                        message=message,
                    )
        finally:
            if heartbeat_task is not None:
                heartbeat_task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await heartbeat_task
    except WebSocketDisconnect:
        # The departure itself is the finally's job; this arm only says why.
        pass
    except Exception:
        logger.exception(
            "project_room_failed workspace_id=%s project_id=%s "
            "project_room_session_id=%s",
            workspace_id,
            project_id,
            session.project_room_session_id,
        )
    finally:
        await _depart_room(hub, session)


async def _depart_room(hub: ProjectRoomHub, session: ProjectRoomSession) -> None:
    """Leave the room, whatever ended it — including a cancelled room task.

    Cancellation is the normal way a WebSocket handler ends: an ASGI server cancels it
    when the peer goes away, and the test client cancels its session scope on exit. A
    departure written only in the `except` arms is therefore a leak with a schedule: the
    session stays registered, so its peers never receive ``presence.leave``, keep fanning
    out to a socket that is gone, and its sender task outlives that socket. The hub's
    shutdown is then the only thing that cleans up, and it inherits the wait.

    The bookkeeping therefore happens with no await in it at all, and only then does this
    await the part that needs to — the sender's stop and the close frame — shielded, so a
    cancellation that is already in flight cannot interrupt it halfway.
    """

    hub.leave_now(session)
    try:
        await asyncio.shield(hub.leave(session))
    except asyncio.CancelledError:
        logger.debug(
            "project_room_departure_cancelled workspace_id=%s project_id=%s "
            "project_room_session_id=%s",
            session.workspace_id,
            session.project_id,
            session.project_room_session_id,
        )


async def _active_runs(
    runs: RunAccess,
    workspace_id: UUID,
    project_id: UUID,
    uow_factory: IdentityUnitOfWorkFactoryWsDependency,
) -> tuple[ActiveRunSummary, ...]:
    """The Runs a joiner cannot see any other way: they started before it joined."""

    listed = await runs.list_runs(
        workspace_id=workspace_id,
        project_id=project_id,
        active_only=True,
    )
    return await run_summaries(listed, uow_factory)


async def _instances(
    runs: RunAccess,
    workspace_id: UUID,
    project_id: UUID,
) -> tuple[InstanceStateEntry, ...]:
    """Instance state for every Graph of the head the joiner is about to load.

    A document this build cannot compute fingerprints for — it names an operator this
    deployment does not register — must not lock a participant out of the room that is
    the only way to repair it, so a failed derivation is logged and the room opens
    with no instances rather than not at all.
    """

    try:
        snapshots = await runs.instance_states(
            workspace_id=workspace_id,
            project_id=project_id,
        )
    except RunRejectedError:
        logger.exception(
            "project_room_instance_state_unavailable workspace_id=%s project_id=%s",
            workspace_id,
            project_id,
        )
        return ()
    return tuple(instance_state_entry(snapshot) for snapshot in snapshots)


def _unreadable_submit_command_id(raw: object) -> UUID | None:
    """The command id of a submit frame whose batch failed validation, if it has one.

    Only a frame that names itself ``project.command.submit`` and carries a readable
    id can be answered with a rejection the client correlates; anything else is a
    protocol error.
    """

    if not isinstance(raw, dict):
        return None
    frame = cast("dict[str, object]", raw)
    if frame.get("type") != "project.command.submit":
        return None
    command_id = frame.get("command_id")
    if not isinstance(command_id, str):
        return None
    try:
        return UUID(command_id)
    except ValueError:
        return None


def _validation_detail(exc: ValidationError) -> str:
    """Where a refused batch broke, without echoing the values it carried."""

    errors = exc.errors(include_input=False, include_url=False)
    locations = "; ".join(
        f"{'.'.join(str(part) for part in error['loc'])}: {error['msg']}"
        for error in errors[:3]
    )
    return f"The command batch is malformed ({locations})."


__all__ = ["router", "websocket_browser_actor"]
