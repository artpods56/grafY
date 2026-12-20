"""A PAT's interactive View session over REST and the live room (issue #503, Stage 4).

The whole path is exercised: the token opens, reads, patches and closes a session
through the real routes; a browser session of the same owner may follow (GET) but
never manage; another token sees nothing of it. The room hears the session as an
agent presence pointer, and a close, a PAT revocation or the TTL takes it back
out with ``presence.leave``, after which every read — even a browser's — is 404.

Expiry is deterministic: the hub's session TTL is patched to zero, so the sweep
every read runs is already past the deadline. No test here sleeps; each waits on
the room frame or the HTTP answer that is about to come.
"""

from datetime import UTC, datetime, timedelta
from typing import Any, cast
from uuid import UUID

import pytest
from grafy_client import wire
from grafy_testkit.api.mcp import call_mcp_tool
from grafy_testkit.api.runs import (
    FLOW_GRAPH_ID,
    RoomHarness,
)

AGENT_SCOPES: tuple[wire.PersonalAccessTokenScope, ...] = (
    "view_project",
    "view_artifacts",
    "edit_project",
    "start_run",
)
READER_SCOPES: tuple[wire.PersonalAccessTokenScope, ...] = (
    "view_project",
    "view_artifacts",
)


def _successful_tool_result(
    harness: RoomHarness,
    token: str,
    name: str,
    arguments: dict[str, object],
) -> Any:
    result = call_mcp_tool(harness.api, token, name, arguments)
    assert not result.get("isError"), result
    structured = cast(dict[str, Any], result["structuredContent"])
    return structured.get("result", structured)


def _saved_view_id(harness: RoomHarness, token: str) -> str:
    """A saved view on the room Graph: a flow pane and a live-tool pane on a node."""
    project_id = str(harness.project_id)
    saved = _successful_tool_result(
        harness,
        token,
        "save_view",
        {
            "project_id": project_id,
            "graph_id": FLOW_GRAPH_ID,
            "view": {
                "title": "Places",
                "panes": [
                    {"id": "p", "source": {"kind": "flow"}},
                    {"id": "tool", "source": {"kind": "live-tool", "node_id": "first"}},
                ],
                "layout": {"axis": "row", "first": "p", "second": "tool"},
            },
        },
    )
    return str(saved["view"]["id"])


def _sessions_path(harness: RoomHarness) -> str:
    return harness.path(f"/projects/{harness.project_id}/view-sessions")


def _session_path(harness: RoomHarness, session_id: str | UUID) -> str:
    return f"{_sessions_path(harness)}/{session_id}"


# --- isolation and authority ---------------------------------------------------


def test_sessions_are_isolated_and_only_the_owner_token_may_manage_one(
    project_room: RoomHarness,
) -> None:
    api = project_room.api
    agent_response = project_room.api.workspaces.create_personal_access_token(
        workspace_id=project_room.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="view-session-test",
            scopes=list(AGENT_SCOPES),
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    )
    assert agent_response.status_code == 201, agent_response.text
    agent = agent_response.data.token
    reader_response = project_room.api.workspaces.create_personal_access_token(
        workspace_id=project_room.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="view-session-test",
            scopes=list(READER_SCOPES),
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    )
    assert reader_response.status_code == 201, reader_response.text
    reader = reader_response.data.token
    view_id = _saved_view_id(project_room, agent)

    request = wire.ViewSessionCreateRequest(
        graph_id=FLOW_GRAPH_ID, view_id=view_id, active_pane_id="p"
    )
    headers = project_room.bearer(agent)

    created = api.view_sessions.open_view_session(
        workspace_id=project_room.workspace_id,
        project_id=project_room.project_id,
        headers=headers,
        body=request,
    )
    reopened = api.view_sessions.open_view_session(
        workspace_id=project_room.workspace_id,
        project_id=project_room.project_id,
        headers=headers,
        body=request,
    )

    assert created.status_code == 201
    assert reopened.status_code == 201
    first, second = created.data, reopened.data
    assert first.session_id != second.session_id
    assert first.revision == 1 and first.view_id == view_id

    # Another token with full read access sees nothing of the session.
    for response in (
        api.raw.get(
            _session_path(project_room, first.session_id),
            headers=project_room.bearer(reader),
        ),
        api.raw.patch(
            _session_path(project_room, first.session_id),
            headers=project_room.bearer(reader),
            json={"expected_revision": 1, "panes": []},
        ),
        api.raw.delete(
            _session_path(project_room, first.session_id),
            headers=project_room.bearer(reader),
        ),
    ):
        assert response.status_code == 404, response.text

    # A browser session of the same owner may follow (GET) but never manage.
    followed = api.view_sessions.get_view_session(
        workspace_id=project_room.workspace_id,
        project_id=project_room.project_id,
        session_id=first.session_id,
    )
    assert followed.status_code == 200, followed.text
    assert followed.data.session_id == first.session_id

    browser_open = api.raw.post(
        _sessions_path(project_room),
        json={"graph_id": FLOW_GRAPH_ID, "view_id": view_id},
    )
    browser_patch = api.raw.patch(
        _session_path(project_room, first.session_id),
        json={"expected_revision": 1, "panes": []},
    )
    browser_close = api.raw.delete(_session_path(project_room, first.session_id))

    assert browser_open.status_code == 403
    assert browser_patch.status_code == 403
    assert browser_close.status_code == 403

    # The two sessions of one token share nothing.
    selection = {
        "expected_revision": 1,
        "panes": [
            {"pane_id": "p", "selection": {"items": [{"kind": "row", "index": 0}]}}
        ],
    }
    patched = api.view_sessions.update_view_session(
        workspace_id=project_room.workspace_id,
        project_id=project_room.project_id,
        session_id=first.session_id,
        headers=project_room.bearer(agent),
        body=wire.ViewSessionPatchRequest.model_validate(selection),
    )
    assert patched.status_code == 200, patched.text
    assert patched.data.revision == 2
    untouched = api.view_sessions.get_view_session(
        workspace_id=project_room.workspace_id,
        project_id=project_room.project_id,
        session_id=second.session_id,
        headers=project_room.bearer(agent),
    )
    assert untouched.status_code == 200
    assert untouched.data.revision == 1
    assert all(pane.selection is None for pane in untouched.data.panes)


# --- optimistic concurrency and stale candidates -------------------------------


def test_a_stale_revision_is_a_409_and_a_selection_change_clears_candidates(
    project_room: RoomHarness,
) -> None:
    api = project_room.api
    agent_response = project_room.api.workspaces.create_personal_access_token(
        workspace_id=project_room.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="view-session-test",
            scopes=list(AGENT_SCOPES),
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    )
    assert agent_response.status_code == 201, agent_response.text
    agent = agent_response.data.token
    view_id = _saved_view_id(project_room, agent)
    opened_response = project_room.api.view_sessions.open_view_session(
        workspace_id=project_room.workspace_id,
        project_id=project_room.project_id,
        headers=project_room.bearer(agent),
        body=wire.ViewSessionCreateRequest(
            graph_id=FLOW_GRAPH_ID, view_id=view_id, active_pane_id="p"
        ),
    )
    assert opened_response.status_code == 201, opened_response.text
    opened = opened_response.data
    session_id = opened.session_id

    candidates = {
        "expected_revision": 1,
        "panes": [
            {
                "pane_id": "tool",
                "candidates": {
                    "status": "ready",
                    "rows": [
                        {"id": "a", "label": "Kraków", "lon": 19.94, "lat": 50.06}
                    ],
                },
            }
        ],
    }
    stored = api.view_sessions.update_view_session(
        workspace_id=project_room.workspace_id,
        project_id=project_room.project_id,
        session_id=session_id,
        headers=project_room.bearer(agent),
        body=wire.ViewSessionPatchRequest.model_validate(candidates),
    )
    assert stored.status_code == 200, stored.text
    assert stored.data.revision == 2
    tool_pane = next(p for p in stored.data.panes if p.pane_id == "tool")
    tool_candidates = tool_pane.candidates
    if tool_candidates is None:
        raise AssertionError("The live-tool pane has no candidates")
    assert tool_candidates.rows[0].label == "Kraków"
    assert tool_candidates.revision == 2

    # The same revision again is a conflict on the route.
    stale = api.raw.patch(
        _session_path(project_room, session_id),
        headers=project_room.bearer(agent),
        json=candidates,
    )
    assert stale.status_code == 409, stale.text

    # Moving the selection clears the prior candidates, so nothing stale lingers.
    moved = api.view_sessions.update_view_session(
        workspace_id=project_room.workspace_id,
        project_id=project_room.project_id,
        session_id=session_id,
        headers=project_room.bearer(agent),
        body=wire.ViewSessionPatchRequest.model_validate(
            {
                "expected_revision": 2,
                "panes": [
                    {
                        "pane_id": "p",
                        "selection": {"items": [{"kind": "row", "index": 3}]},
                    }
                ],
            }
        ),
    )
    assert moved.status_code == 200, moved.text
    assert moved.data.revision == 3
    panes = {p.pane_id: p for p in moved.data.panes}
    selection = panes["p"].selection
    if selection is None:
        raise AssertionError("The moved pane has no selection")
    assert selection.items[0].index == 3
    assert panes["tool"].candidates is None

    # The same for a filter change: new candidates, then a filter clears them.
    restocked = api.view_sessions.update_view_session(
        workspace_id=project_room.workspace_id,
        project_id=project_room.project_id,
        session_id=session_id,
        headers=project_room.bearer(agent),
        body=wire.ViewSessionPatchRequest.model_validate(
            candidates | {"expected_revision": 3}
        ),
    )
    assert restocked.status_code == 200, restocked.text
    assert restocked.data.revision == 4
    filtered = api.view_sessions.update_view_session(
        workspace_id=project_room.workspace_id,
        project_id=project_room.project_id,
        session_id=session_id,
        headers=project_room.bearer(agent),
        body=wire.ViewSessionPatchRequest.model_validate(
            {
                "expected_revision": 4,
                "panes": [
                    {
                        "pane_id": "p",
                        "filters": [
                            {"column": "label", "op": "contains", "value": "Krak"}
                        ],
                    }
                ],
            }
        ),
    )
    assert filtered.status_code == 200, filtered.text
    panes = {p.pane_id: p for p in filtered.data.panes}
    pane_payload = next(
        pane for pane in filtered.response.json()["panes"] if pane["pane_id"] == "p"
    )
    assert pane_payload["filters"] == [
        {"column": "label", "op": "contains", "value": "Krak"}
    ]
    assert panes["tool"].candidates is None


# --- close, revocation and expiry at the room -----------------------------------


def test_close_emits_presence_leave_and_subsequent_reads_are_404(
    project_room: RoomHarness,
) -> None:
    api = project_room.api
    agent_response = project_room.api.workspaces.create_personal_access_token(
        workspace_id=project_room.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="view-session-test",
            scopes=list(AGENT_SCOPES),
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    )
    assert agent_response.status_code == 201, agent_response.text
    agent = agent_response.data.token
    view_id = _saved_view_id(project_room, agent)
    with project_room.open_room(project_room.project_id) as room:
        _ = room.expect("room.ready")
        opened_response = project_room.api.view_sessions.open_view_session(
            workspace_id=project_room.workspace_id,
            project_id=project_room.project_id,
            headers=project_room.bearer(agent),
            body=wire.ViewSessionCreateRequest(
                graph_id=FLOW_GRAPH_ID, view_id=view_id, active_pane_id="p"
            ),
        )
        assert opened_response.status_code == 201, opened_response.text
        opened = opened_response.data
        session_id = str(opened.session_id)

        join = room.until("presence.join")["participant"]
        assert join["source"] == "agent"
        assert join["project_room_session_id"] == session_id
        update = room.until("presence.update")["participant"]
        assert update["project_room_session_id"] == session_id
        assert update["view_session"] == {
            "session_id": session_id,
            "view_id": view_id,
            "revision": 1,
            "pane_id": "p",
        }

        active = api.view_sessions.get_view_session(
            workspace_id=project_room.workspace_id,
            project_id=project_room.project_id,
            session_id=session_id,
            headers=project_room.bearer(agent),
        )
        closed = api.view_sessions.close_view_session(
            workspace_id=project_room.workspace_id,
            project_id=project_room.project_id,
            session_id=session_id,
            headers=project_room.bearer(agent),
        )
        departure = room.until("presence.leave")

        assert active.status_code == 200
        assert closed.status_code == 204
        assert departure["project_room_session_id"] == session_id

        owner_read = api.raw.get(
            _session_path(project_room, session_id), headers=project_room.bearer(agent)
        )
        browser_read = api.raw.get(_session_path(project_room, session_id))

        assert owner_read.status_code == 404
        assert browser_read.status_code == 404


def test_revoking_the_pat_drops_the_session_and_announces_the_leave(
    project_room: RoomHarness,
) -> None:
    api = project_room.api
    issued_response = project_room.api.workspaces.create_personal_access_token(
        workspace_id=project_room.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="view-session-test",
            scopes=list(AGENT_SCOPES),
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    )
    assert issued_response.status_code == 201, issued_response.text
    issued = issued_response.data
    agent = issued.token
    view_id = _saved_view_id(project_room, agent)
    with project_room.open_room(project_room.project_id) as room:
        _ = room.expect("room.ready")
        opened_response = project_room.api.view_sessions.open_view_session(
            workspace_id=project_room.workspace_id,
            project_id=project_room.project_id,
            headers=project_room.bearer(agent),
            body=wire.ViewSessionCreateRequest(
                graph_id=FLOW_GRAPH_ID, view_id=view_id, active_pane_id="p"
            ),
        )
        assert opened_response.status_code == 201, opened_response.text
        opened = opened_response.data
        session_id = str(opened.session_id)
        _ = room.until("presence.join")
        _ = room.until("presence.update")

        revoked = api.workspaces.revoke_personal_access_token(
            workspace_id=project_room.workspace_id, token_id=issued.id
        )
        assert revoked.status_code == 204, revoked.text

        # The room is told at once, and every later read misses — even a browser's.
        departure = room.until("presence.leave")
        browser_read = api.raw.get(_session_path(project_room, session_id))
        owner_read = api.raw.get(
            _session_path(project_room, session_id), headers=project_room.bearer(agent)
        )

        assert departure["project_room_session_id"] == session_id
        assert browser_read.status_code == 404
        assert owner_read.status_code == 401


def test_an_expired_session_is_dropped_on_the_next_read(
    project_room: RoomHarness, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A zero TTL makes the deadline the moment of the open, so the sweep every
    # read runs is already past it: no timer wait, no sleep.
    api = project_room.api
    monkeypatch.setattr("grafy_api.realtime.pat_presence.SESSION_TTL_SECONDS", 0.0)
    agent_response = project_room.api.workspaces.create_personal_access_token(
        workspace_id=project_room.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="view-session-test",
            scopes=list(AGENT_SCOPES),
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    )
    assert agent_response.status_code == 201, agent_response.text
    agent = agent_response.data.token
    view_id = _saved_view_id(project_room, agent)
    with project_room.open_room(project_room.project_id) as room:
        _ = room.expect("room.ready")
        opened_response = project_room.api.view_sessions.open_view_session(
            workspace_id=project_room.workspace_id,
            project_id=project_room.project_id,
            headers=project_room.bearer(agent),
            body=wire.ViewSessionCreateRequest(
                graph_id=FLOW_GRAPH_ID, view_id=view_id, active_pane_id="p"
            ),
        )
        assert opened_response.status_code == 201, opened_response.text
        opened = opened_response.data
        session_id = str(opened.session_id)
        _ = room.until("presence.join")
        _ = room.until("presence.update")

        # The read itself sweeps: the session is gone and the room was told.
        browser_read = api.raw.get(_session_path(project_room, session_id))
        owner_read = api.raw.get(
            _session_path(project_room, session_id), headers=project_room.bearer(agent)
        )
        departure = room.until("presence.leave")

        assert browser_read.status_code == 404
        assert owner_read.status_code == 404
        assert departure["project_room_session_id"] == session_id


# --- the saved View changing under an active session -----------------------------


def test_a_view_edit_or_delete_invalidates_the_session_but_close_still_works(
    project_room: RoomHarness,
) -> None:
    api = project_room.api
    agent_response = project_room.api.workspaces.create_personal_access_token(
        workspace_id=project_room.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest(
            label="view-session-test",
            scopes=list(AGENT_SCOPES),
            expires_at=datetime.now(UTC) + timedelta(hours=1),
        ),
    )
    assert agent_response.status_code == 201, agent_response.text
    agent = agent_response.data.token
    project_id = str(project_room.project_id)
    view_id = _saved_view_id(project_room, agent)
    version = _successful_tool_result(
        project_room,
        agent,
        "describe_view",
        {
            "project_id": project_id,
            "graph_id": FLOW_GRAPH_ID,
            "view_id": view_id,
        },
    )["version"]

    edited_response = project_room.api.view_sessions.open_view_session(
        workspace_id=project_room.workspace_id,
        project_id=project_room.project_id,
        headers=project_room.bearer(agent),
        body=wire.ViewSessionCreateRequest(
            graph_id=FLOW_GRAPH_ID, view_id=view_id, active_pane_id="p"
        ),
    )
    assert edited_response.status_code == 201, edited_response.text
    edited = edited_response.data
    session_id = str(edited.session_id)

    followed = api.view_sessions.get_view_session(
        workspace_id=project_room.workspace_id,
        project_id=project_room.project_id,
        session_id=session_id,
    )

    assert followed.status_code == 200

    # Someone revises the saved layout under the active session.
    _ = _successful_tool_result(
        project_room,
        agent,
        "revise_view",
        {
            "project_id": project_id,
            "graph_id": FLOW_GRAPH_ID,
            "view_id": view_id,
            "expected_version": version,
            "operations": [{"op": "set_title", "title": "Renamed"}],
        },
    )

    stale_owner = api.raw.get(
        _session_path(project_room, session_id), headers=project_room.bearer(agent)
    )
    stale_browser = api.raw.get(_session_path(project_room, session_id))
    stale_edit = api.raw.patch(
        _session_path(project_room, session_id),
        headers=project_room.bearer(agent),
        json={"expected_revision": edited.revision, "panes": []},
    )

    assert stale_owner.status_code == 409
    assert stale_browser.status_code == 409
    assert stale_edit.status_code == 409
    # Closing is still possible after the View changed.
    closed = api.view_sessions.close_view_session(
        workspace_id=project_room.workspace_id,
        project_id=project_room.project_id,
        session_id=session_id,
        headers=project_room.bearer(agent),
    )
    after_close = api.raw.get(_session_path(project_room, session_id))

    assert closed.status_code == 204
    assert after_close.status_code == 404

    # The same when the View is deleted outright.
    removed_response = project_room.api.view_sessions.open_view_session(
        workspace_id=project_room.workspace_id,
        project_id=project_room.project_id,
        headers=project_room.bearer(agent),
        body=wire.ViewSessionCreateRequest(
            graph_id=FLOW_GRAPH_ID, view_id=view_id, active_pane_id="p"
        ),
    )
    assert removed_response.status_code == 201, removed_response.text
    removed = removed_response.data
    removed_id = str(removed.session_id)
    target: dict[str, object] = {
        "project_id": project_id,
        "graph_id": FLOW_GRAPH_ID,
        "view_id": view_id,
    }
    current = _successful_tool_result(project_room, agent, "describe_view", target)

    _successful_tool_result(
        project_room,
        agent,
        "delete_view",
        {**target, "expected_version": current["version"]},
    )

    removed_browser = api.raw.get(_session_path(project_room, removed_id))
    removed_owner = api.raw.get(
        _session_path(project_room, removed_id), headers=project_room.bearer(agent)
    )
    removed_close = api.view_sessions.close_view_session(
        workspace_id=project_room.workspace_id,
        project_id=project_room.project_id,
        session_id=removed_id,
        headers=project_room.bearer(agent),
    )

    assert removed_browser.status_code == 409
    assert removed_owner.status_code == 409
    assert removed_close.status_code == 204
