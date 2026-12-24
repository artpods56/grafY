"""A PAT's View session in the room: isolation, optimistic concurrency, and cleanup.

The hub keeps one inspection per session id under the owning credential, so two
sessions of one token share nothing, another token cannot see them, and a
browser (no credential) may only read. Every publish is an optimistic check:
the revision the caller based its update on must still be the current one. A
close, a revocation or the TTL takes the session out of the room with a
``presence.leave`` and out of the hub, so later reads miss.

Expiry is exercised deterministically: the TTL is patched to zero, so the very
next sweep — the one every read runs — is already past the deadline. No test
here sleeps; each waits on the queue frame the hub is about to offer.
"""

import asyncio
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from grafy_api.features.view_sessions.contracts import (
    InvalidInspection,
    SessionConflict,
    SessionMissing,
    ViewInspection,
    ViewSessionCreateRequest,
    ViewSessionItem,
    ViewSessionPanePatch,
    ViewSessionPatchRequest,
    ViewSessionResult,
    ViewSessionSelection,
)
from grafy_api.features.view_sessions.rules import open_inspection, update_inspection
from grafy_api.realtime import pat_presence as presence_module
from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.realtime.pat_presence import AgentActivity, agent_session_id
from grafy_api.realtime.protocol import ActorPresentation
from grafy_api.realtime.sessions import ProjectRoomSession
from grafy_core.domain.graph_documents import (
    GraphPresentationView,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSourceFlow,
    GraphPresentationViewPaneSourceLiveTool,
    GraphPresentationViewSplitLeaf,
)
from starlette.websockets import WebSocketState

WORKSPACE_ID = UUID(int=7)
OWNER_ID = UUID(int=11)
FRAME_WAIT_SECONDS = 5.0


def _browser(project_id: UUID, *, actor_id: UUID = OWNER_ID) -> ProjectRoomSession:
    websocket = AsyncMock()
    websocket.application_state = WebSocketState.CONNECTED
    return ProjectRoomSession(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        project_room_session_id=uuid4(),
        actor_user_id=actor_id,
        credential_reference=f"session:{uuid4()}",
        authorization_version=1,
        actor_presentation=ActorPresentation(
            actor_id=actor_id, display_name="Owner", color="indigo"
        ),
        websocket=websocket,
    )


FLOW_VIEW = GraphPresentationView(
    id="view-1",
    title="Places",
    root=GraphPresentationViewSplitLeaf(pane_id="p"),
    panes=(
        GraphPresentationViewPane(id="p", source=GraphPresentationViewPaneSourceFlow()),
    ),
)


async def _publish(
    hub: ProjectRoomHub,
    project_id: UUID,
    inspection: ViewInspection,
    *,
    token: str = "pat:one",
    user_id: UUID = OWNER_ID,
) -> Any:
    return await hub.apply_agent_activity(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        actor=ActorPresentation(actor_id=user_id, display_name="Owner", color="indigo"),
        user_id=user_id,
        credential_reference=token,
        activity=AgentActivity(graph_id=inspection.state.graph_id),
        inspection=inspection,
    )


async def _frame(session: ProjectRoomSession) -> dict[str, Any]:
    message = await asyncio.wait_for(session.outbound.get(), FRAME_WAIT_SECONDS)
    assert message is not None
    return message.model_dump(mode="json")


def _pending(session: ProjectRoomSession) -> list[dict[str, Any]]:
    frames: list[dict[str, Any]] = []
    while not session.outbound.empty():
        message = session.outbound.get_nowait()
        if message is not None:
            frames.append(message.model_dump(mode="json"))
    return frames


def _agents(participants: Any) -> list[Any]:
    return [item for item in participants if item.source == "agent"]


# --- isolation ---------------------------------------------------------------


def test_two_sessions_of_one_token_share_nothing_and_another_token_sees_neither() -> (
    None
):
    async def exercise() -> None:
        hub = ProjectRoomHub()
        project_id = uuid4()
        first = open_inspection(
            FLOW_VIEW, ViewSessionCreateRequest(graph_id="flow", view_id="view-1")
        )
        second = open_inspection(
            FLOW_VIEW, ViewSessionCreateRequest(graph_id="flow", view_id="view-1")
        )
        assert first.state.session_id != second.state.session_id
        await _publish(hub, project_id, first)
        await _publish(hub, project_id, second)

        # The owner reads both; each patch touches only its own session.
        await _publish(
            hub,
            project_id,
            update_inspection(
                first,
                ViewSessionPatchRequest(
                    expected_revision=1,
                    active_pane_id="p",
                    panes=(
                        ViewSessionPanePatch(
                            pane_id="p",
                            selection=ViewSessionSelection(
                                items=(ViewSessionItem(kind="row", index=0),)
                            ),
                        ),
                    ),
                ),
            ),
        )
        mine = await hub.view_inspection(
            WORKSPACE_ID,
            project_id,
            first.state.session_id,
            credential_reference="pat:one",
        )
        assert mine.state.revision == 2
        assert mine.state.panes[0].selection is not None
        untouched = await hub.view_inspection(
            WORKSPACE_ID,
            project_id,
            second.state.session_id,
            credential_reference="pat:one",
        )
        assert untouched.state.revision == 1
        assert untouched.state.panes[0].selection is None

        # Another token: no read, no close.
        with pytest.raises(SessionMissing):
            await hub.view_inspection(
                WORKSPACE_ID,
                project_id,
                first.state.session_id,
                credential_reference="pat:two",
            )
        with pytest.raises(SessionMissing):
            await hub.close_view_inspection(
                WORKSPACE_ID,
                project_id,
                first.state.session_id,
                credential_reference="pat:two",
            )

        # A browser (no credential reference) may follow: read yes, close no.
        followed = await hub.view_inspection(
            WORKSPACE_ID, project_id, first.state.session_id, credential_reference=None
        )
        assert followed.state.session_id == first.state.session_id
        with pytest.raises(SessionMissing):
            await hub.close_view_inspection(
                WORKSPACE_ID,
                project_id,
                first.state.session_id,
                credential_reference="pat:two",
            )
        await hub.shutdown()

    asyncio.run(exercise())


# --- optimistic concurrency and candidates ------------------------------------


def test_a_publish_based_on_a_passed_revision_is_a_conflict() -> None:
    async def exercise() -> None:
        hub = ProjectRoomHub()
        project_id = uuid4()
        inspection = open_inspection(
            FLOW_VIEW, ViewSessionCreateRequest(graph_id="flow", view_id="view-1")
        )
        await _publish(hub, project_id, inspection)
        moved = update_inspection(
            inspection,
            ViewSessionPatchRequest(
                expected_revision=1,
                active_pane_id="p",
                panes=(
                    ViewSessionPanePatch(
                        pane_id="p",
                        selection=ViewSessionSelection(
                            items=(ViewSessionItem(kind="row", index=0),)
                        ),
                    ),
                ),
            ),
        )
        await _publish(hub, project_id, moved)
        # The same update again is based on a revision that is no longer current.
        with pytest.raises(SessionConflict):
            await _publish(hub, project_id, moved)
        current = await hub.view_inspection(
            WORKSPACE_ID,
            project_id,
            inspection.state.session_id,
            credential_reference="pat:one",
        )
        assert current.state.revision == 2
        await hub.shutdown()

    asyncio.run(exercise())


def test_candidates_are_refused_on_a_pane_that_is_not_a_live_tool() -> None:
    inspection = open_inspection(
        FLOW_VIEW, ViewSessionCreateRequest(graph_id="flow", view_id="view-1")
    )
    with pytest.raises(InvalidInspection, match="live tool"):
        _ = update_inspection(
            inspection,
            ViewSessionPatchRequest(
                expected_revision=1,
                panes=(
                    ViewSessionPanePatch(
                        pane_id="p",
                        candidates=ViewSessionResult(status="ready", rows=()),
                    ),
                ),
            ),
        )


def test_a_live_tool_pane_holds_candidates_and_a_new_selection_clears_them() -> None:
    inspection = open_inspection(
        GraphPresentationView(
            id="view-1",
            title="Places",
            root=GraphPresentationViewSplitLeaf(pane_id="p"),
            panes=(
                GraphPresentationViewPane(
                    id="p", source=GraphPresentationViewPaneSourceLiveTool(node_id="n")
                ),
            ),
        ),
        ViewSessionCreateRequest(graph_id="flow", view_id="view-1"),
    )
    with_candidates = update_inspection(
        inspection,
        ViewSessionPatchRequest(
            expected_revision=1,
            panes=(
                ViewSessionPanePatch(
                    pane_id="p",
                    candidates=ViewSessionResult(status="ready", rows=()),
                ),
            ),
        ),
    )
    assert with_candidates.state.panes[0].candidates is not None
    assert with_candidates.state.panes[0].candidates.revision == 2

    selection = ViewSessionPatchRequest(
        expected_revision=2,
        active_pane_id="p",
        panes=(
            ViewSessionPanePatch(
                pane_id="p",
                selection=ViewSessionSelection(
                    items=(ViewSessionItem(kind="row", index=0),)
                ),
            ),
        ),
    )

    cleared = update_inspection(with_candidates, selection)

    assert cleared.state.panes[0].candidates is None
    assert cleared.state.panes[0].selection is not None
    # A stale update is a conflict, not a silent merge.
    with pytest.raises(SessionConflict):
        _ = update_inspection(
            with_candidates, selection.model_copy(update={"expected_revision": 1})
        )


# --- lifecycle: close, revocation, expiry --------------------------------------


def test_close_emits_presence_leave_and_later_reads_miss() -> None:
    async def exercise() -> None:
        hub = ProjectRoomHub()
        project_id = uuid4()
        watcher = _browser(project_id, actor_id=UUID(int=12))
        await hub.join(watcher)
        inspection = open_inspection(
            FLOW_VIEW, ViewSessionCreateRequest(graph_id="flow", view_id="view-1")
        )
        participant = await _publish(hub, project_id, inspection)
        session_id = str(inspection.state.session_id)
        assert str(participant.project_room_session_id) == session_id

        assert (await _frame(watcher))["type"] == "presence.join"
        update = await _frame(watcher)
        assert update["type"] == "presence.update"
        assert update["participant"]["view_session"] == {
            "session_id": session_id,
            "view_id": "view-1",
            "revision": 1,
            "pane_id": None,
        }

        await hub.close_view_inspection(
            WORKSPACE_ID,
            project_id,
            inspection.state.session_id,
            credential_reference="pat:one",
        )
        leave = await _frame(watcher)
        assert leave == {
            "protocol_version": 2,
            "type": "presence.leave",
            "project_room_session_id": session_id,
        }
        with pytest.raises(SessionMissing):
            await hub.view_inspection(
                WORKSPACE_ID,
                project_id,
                inspection.state.session_id,
                credential_reference=None,
            )
        await hub.shutdown()

    asyncio.run(exercise())


def test_revoking_the_token_drops_the_session_and_announces_the_leave() -> None:
    async def exercise() -> None:
        hub = ProjectRoomHub()
        project_id = uuid4()
        watcher = _browser(project_id, actor_id=UUID(int=12))
        await hub.join(watcher)
        inspection = open_inspection(
            FLOW_VIEW, ViewSessionCreateRequest(graph_id="flow", view_id="view-1")
        )
        await _publish(hub, project_id, inspection)
        _ = _pending(watcher)

        await hub.drop_agent_presence(
            workspace_id=WORKSPACE_ID, credential_reference="pat:one"
        )

        leave = await _frame(watcher)
        assert leave["type"] == "presence.leave"
        assert leave["project_room_session_id"] == str(inspection.state.session_id)
        # Even a browser read now misses: the session went with the credential.
        with pytest.raises(SessionMissing):
            await hub.view_inspection(
                WORKSPACE_ID,
                project_id,
                inspection.state.session_id,
                credential_reference=None,
            )
        await hub.shutdown()

    asyncio.run(exercise())


def test_an_expired_session_is_swept_out_on_the_next_read_without_anyone_acting(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def exercise() -> None:
        # A zero TTL makes the deadline the moment of the open, so the sweep every
        # read runs is already past it: no timer wait, no sleep.
        monkeypatch.setattr(presence_module, "SESSION_TTL_SECONDS", 0.0)
        hub = ProjectRoomHub()
        project_id = uuid4()
        watcher = _browser(project_id, actor_id=UUID(int=12))
        await hub.join(watcher)
        inspection = open_inspection(
            FLOW_VIEW, ViewSessionCreateRequest(graph_id="flow", view_id="view-1")
        )
        await _publish(hub, project_id, inspection)
        _ = _pending(watcher)

        with pytest.raises(SessionMissing):
            await hub.view_inspection(
                WORKSPACE_ID,
                project_id,
                inspection.state.session_id,
                credential_reference="pat:one",
            )
        leave = await _frame(watcher)
        assert leave["type"] == "presence.leave"
        assert leave["project_room_session_id"] == str(inspection.state.session_id)
        await hub.shutdown()

    asyncio.run(exercise())


def test_a_canvas_edit_and_a_second_session_leave_the_pointers_consistent() -> None:
    async def exercise() -> None:
        hub = ProjectRoomHub()
        project_id = uuid4()
        watcher = _browser(project_id, actor_id=UUID(int=12))
        await hub.join(watcher)
        first = open_inspection(
            FLOW_VIEW, ViewSessionCreateRequest(graph_id="flow", view_id="view-1")
        )
        await _publish(hub, project_id, first)

        # A canvas edit shows the agent on the canvas; the open session stays readable.
        _ = await hub.apply_agent_activity(
            workspace_id=WORKSPACE_ID,
            project_id=project_id,
            actor=ActorPresentation(
                actor_id=OWNER_ID, display_name="Owner", color="indigo"
            ),
            user_id=OWNER_ID,
            credential_reference="pat:one",
            activity=AgentActivity(graph_id="flow", node_ids=("n",)),
        )
        participants = await hub.participants_for(
            workspace_id=WORKSPACE_ID, project_id=project_id
        )
        assert len(_agents(participants)) == 2
        still = await hub.view_inspection(
            WORKSPACE_ID,
            project_id,
            first.state.session_id,
            credential_reference="pat:one",
        )
        assert still.state.revision == 1

        # A second session of the same token is an independent participant, and
        # publishing it takes the canvas pointer over to the session's.
        second = open_inspection(
            FLOW_VIEW, ViewSessionCreateRequest(graph_id="flow", view_id="view-1")
        )
        await _publish(hub, project_id, second)
        assert second.state.session_id != first.state.session_id
        participants = await hub.participants_for(
            workspace_id=WORKSPACE_ID, project_id=project_id
        )
        agents = {item.project_room_session_id for item in _agents(participants)}
        assert agents == {first.state.session_id, second.state.session_id}

        # Publishing the first session moves its pointer to the new revision.
        await _publish(
            hub,
            project_id,
            update_inspection(
                first,
                ViewSessionPatchRequest(
                    expected_revision=1,
                    active_pane_id="p",
                    panes=(
                        ViewSessionPanePatch(
                            pane_id="p",
                            selection=ViewSessionSelection(
                                items=(ViewSessionItem(kind="row", index=0),)
                            ),
                        ),
                    ),
                ),
            ),
        )
        participants = await hub.participants_for(
            workspace_id=WORKSPACE_ID, project_id=project_id
        )
        by_id = {item.project_room_session_id: item for item in _agents(participants)}
        assert by_id[first.state.session_id].view_session is not None
        assert by_id[first.state.session_id].view_session.revision == 2
        assert by_id[second.state.session_id].view_session is not None

        # Closing the first session leaves the second one alone.
        await hub.close_view_inspection(
            WORKSPACE_ID,
            project_id,
            first.state.session_id,
            credential_reference="pat:one",
        )
        remaining = await hub.participants_for(
            workspace_id=WORKSPACE_ID, project_id=project_id
        )
        assert {item.project_room_session_id for item in _agents(remaining)} == {
            second.state.session_id
        }
        with pytest.raises(SessionMissing):
            await hub.view_inspection(
                WORKSPACE_ID,
                project_id,
                first.state.session_id,
                credential_reference="pat:one",
            )
        # Revocation still takes the rest out at once.
        await hub.drop_agent_presence(
            workspace_id=WORKSPACE_ID, credential_reference="pat:one"
        )
        assert (
            await hub.participants_for(workspace_id=WORKSPACE_ID, project_id=project_id)
            == []
        )
        # The canvas pointer id of this token, for the record, is the stable hash.
        assert agent_session_id(project_id, "pat:one") not in {
            first.state.session_id,
            second.state.session_id,
        }
        await hub.shutdown()

    asyncio.run(exercise())
