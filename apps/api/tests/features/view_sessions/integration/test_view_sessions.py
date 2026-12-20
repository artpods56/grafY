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

from collections.abc import Iterator, Mapping
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID

import httpx
import pytest
from grafy_api.shared.settings import Settings
from grafy_client import wire
from grafy_testkit.api.runs import (
    FLOW_GRAPH_ID,
    Room,
    RoomHarness,
    room_harness,
)
from grafy_testkit.api.sdk import TestSDK, sdk

ACCEPT = "application/json, text/event-stream"
AGENT_SCOPES = ("view_project", "view_artifacts", "edit_project", "start_run")
READER_SCOPES = ("view_project", "view_artifacts")


@pytest.fixture
def harness(tmp_path: Path, settings: Settings) -> Iterator[RoomHarness]:
    with room_harness(tmp_path, settings, concurrency=4) as live:
        yield live


@pytest.fixture
def api(harness: RoomHarness) -> TestSDK:
    return sdk(harness.client)


def _issue(
    api: TestSDK, harness: RoomHarness, scopes: tuple[str, ...]
) -> tuple[str, UUID]:
    response = api.workspaces.create_personal_access_token(
        workspace_id=harness.workspace_id,
        body=wire.PersonalAccessTokenCreateRequest.model_validate(
            {
                "label": "view-session-test",
                "scopes": list(scopes),
                "expires_at": (datetime.now(UTC) + timedelta(hours=1)).isoformat(),
            }
        ),
    )
    assert response.status_code == 201 and response.data is not None, response.text
    return response.data.token, response.data.id


def _tool(
    api: TestSDK,
    harness: RoomHarness,
    token: str,
    name: str,
    arguments: dict[str, object],
) -> dict[str, Any]:
    response: httpx.Response = api.raw.post(
        "/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        },
        headers={"Accept": ACCEPT, "Authorization": f"Bearer {token}"},
    )
    assert response.status_code == 200, response.text
    return cast(dict[str, Any], response.json()["result"])


def _ok(
    api: TestSDK,
    harness: RoomHarness,
    token: str,
    name: str,
    arguments: dict[str, object],
) -> Any:
    result = _tool(api, harness, token, name, arguments)
    assert not result.get("isError"), result
    structured = cast(dict[str, Any], result["structuredContent"])
    return structured.get("result", structured)


def _save_view(api: TestSDK, harness: RoomHarness, token: str) -> str:
    """A saved view on the room Graph: a flow pane and a live-tool pane on a node."""
    project_id = str(harness.project_id)
    saved = _ok(
        api,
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


def _open(
    api: TestSDK, harness: RoomHarness, token: str, view_id: str
) -> wire.ViewSessionResponse:
    response = api.view_sessions.open_view_session(
        workspace_id=harness.workspace_id,
        project_id=harness.project_id,
        headers=harness.bearer(token),
        body=wire.ViewSessionCreateRequest(
            graph_id=FLOW_GRAPH_ID, view_id=view_id, active_pane_id="p"
        ),
    )
    assert response.status_code == 201 and response.data is not None, response.text
    return response.data


def _get(
    api: TestSDK,
    harness: RoomHarness,
    session_id: str | UUID,
    token: str | None = None,
):
    headers = harness.bearer(token) if token is not None else {}
    return api.view_sessions.get_view_session(
        workspace_id=harness.workspace_id,
        project_id=harness.project_id,
        session_id=session_id,
        headers=headers,
    )


def _get_raw(
    api: TestSDK,
    harness: RoomHarness,
    session_id: str | UUID,
    token: str | None = None,
) -> httpx.Response:
    headers = harness.bearer(token) if token is not None else {}
    return api.raw.get(_session_path(harness, session_id), headers=headers)


def _patch(
    api: TestSDK,
    harness: RoomHarness,
    session_id: str | UUID,
    token: str,
    body: Mapping[str, object],
):
    return api.view_sessions.update_view_session(
        workspace_id=harness.workspace_id,
        project_id=harness.project_id,
        session_id=session_id,
        headers=harness.bearer(token),
        body=wire.ViewSessionPatchRequest.model_validate(body),
    )


def _patch_raw(
    api: TestSDK,
    harness: RoomHarness,
    session_id: str | UUID,
    token: str,
    body: Mapping[str, object],
) -> httpx.Response:
    return api.raw.patch(
        _session_path(harness, session_id),
        headers=harness.bearer(token),
        json=body,
    )


def _delete(api: TestSDK, harness: RoomHarness, session_id: str | UUID, token: str):
    return api.view_sessions.close_view_session(
        workspace_id=harness.workspace_id,
        project_id=harness.project_id,
        session_id=session_id,
        headers=harness.bearer(token),
    )


def _delete_raw(
    api: TestSDK, harness: RoomHarness, session_id: str | UUID, token: str
) -> httpx.Response:
    return api.raw.delete(
        _session_path(harness, session_id), headers=harness.bearer(token)
    )


def _leave_of(room: Room, participant_id: str) -> dict[str, Any]:
    """Wait for this participant's ``presence.leave``; other leaves are not it."""
    while room.until("presence.leave")["project_room_session_id"] != participant_id:
        pass
    return {"type": "presence.leave", "project_room_session_id": participant_id}


# --- isolation and authority ---------------------------------------------------


def test_sessions_are_isolated_and_only_the_owner_token_may_manage_one(
    api: TestSDK, harness: RoomHarness
) -> None:
    agent, _ = _issue(api, harness, AGENT_SCOPES)
    reader, _ = _issue(api, harness, READER_SCOPES)
    view_id = _save_view(api, harness, agent)

    first = _open(api, harness, agent, view_id)
    second = _open(api, harness, agent, view_id)
    assert first.session_id != second.session_id
    assert first.revision == 1 and first.view_id == view_id

    # Another token with full read access sees nothing of the session.
    for response in (
        _get_raw(api, harness, first.session_id, reader),
        _patch_raw(
            api,
            harness,
            first.session_id,
            reader,
            {"expected_revision": 1, "panes": []},
        ),
        _delete_raw(api, harness, first.session_id, reader),
    ):
        assert response.status_code == 404, response.text

    # A browser session of the same owner may follow (GET) but never manage.
    followed = _get(api, harness, first.session_id)
    assert followed.status_code == 200 and followed.data is not None, followed.text
    assert followed.data.session_id == first.session_id
    assert (
        api.raw.post(
            _sessions_path(harness),
            json={"graph_id": FLOW_GRAPH_ID, "view_id": view_id},
        ).status_code
        == 403
    )
    assert (
        api.raw.patch(
            _session_path(harness, first.session_id),
            json={"expected_revision": 1, "panes": []},
        ).status_code
        == 403
    )
    assert api.raw.delete(_session_path(harness, first.session_id)).status_code == 403

    # The two sessions of one token share nothing.
    selection = {
        "expected_revision": 1,
        "panes": [
            {"pane_id": "p", "selection": {"items": [{"kind": "row", "index": 0}]}}
        ],
    }
    patched = _patch(api, harness, first.session_id, agent, selection)
    assert patched.status_code == 200 and patched.data is not None, patched.text
    assert patched.data.revision == 2
    untouched = _get(api, harness, second.session_id, agent)
    assert untouched.status_code == 200 and untouched.data is not None
    assert untouched.data.revision == 1
    assert all(pane.selection is None for pane in untouched.data.panes)


# --- optimistic concurrency and stale candidates -------------------------------


def test_a_stale_revision_is_a_409_and_a_selection_change_clears_candidates(
    api: TestSDK, harness: RoomHarness
) -> None:
    agent, _ = _issue(api, harness, AGENT_SCOPES)
    view_id = _save_view(api, harness, agent)
    opened = _open(api, harness, agent, view_id)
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
    stored = _patch(api, harness, session_id, agent, candidates)
    assert stored.status_code == 200 and stored.data is not None, stored.text
    assert stored.data.revision == 2
    tool_pane = next(p for p in stored.data.panes if p.pane_id == "tool")
    tool_candidates = tool_pane.candidates
    if tool_candidates is None:
        raise AssertionError("The live-tool pane has no candidates")
    assert tool_candidates.rows[0].label == "Kraków"
    assert tool_candidates.revision == 2

    # The same revision again is a conflict on the route.
    stale = _patch_raw(api, harness, session_id, agent, candidates)
    assert stale.status_code == 409, stale.text

    # Moving the selection clears the prior candidates, so nothing stale lingers.
    moved = _patch(
        api,
        harness,
        session_id,
        agent,
        {
            "expected_revision": 2,
            "panes": [
                {"pane_id": "p", "selection": {"items": [{"kind": "row", "index": 3}]}}
            ],
        },
    )
    assert moved.status_code == 200 and moved.data is not None, moved.text
    assert moved.data.revision == 3
    panes = {p.pane_id: p for p in moved.data.panes}
    selection = panes["p"].selection
    if selection is None:
        raise AssertionError("The moved pane has no selection")
    assert selection.items[0].index == 3
    assert panes["tool"].candidates is None

    # The same for a filter change: new candidates, then a filter clears them.
    restocked = _patch(
        api, harness, session_id, agent, candidates | {"expected_revision": 3}
    )
    assert restocked.status_code == 200 and restocked.data is not None, restocked.text
    assert restocked.data.revision == 4
    filtered = _patch(
        api,
        harness,
        session_id,
        agent,
        {
            "expected_revision": 4,
            "panes": [
                {
                    "pane_id": "p",
                    "filters": [{"column": "label", "op": "contains", "value": "Krak"}],
                }
            ],
        },
    )
    assert filtered.status_code == 200 and filtered.data is not None, filtered.text
    panes = {p.pane_id: p for p in filtered.data.panes}
    assert [
        item.model_dump(mode="json", exclude_unset=True) for item in panes["p"].filters
    ] == [{"column": "label", "op": "contains", "value": "Krak"}]
    assert panes["tool"].candidates is None


# --- close, revocation and expiry at the room -----------------------------------


def test_close_emits_presence_leave_and_subsequent_reads_are_404(
    api: TestSDK, harness: RoomHarness
) -> None:
    agent, _ = _issue(api, harness, AGENT_SCOPES)
    view_id = _save_view(api, harness, agent)
    with harness.open_room(harness.project_id) as room:
        _ = room.expect("room.ready")
        opened = _open(api, harness, agent, view_id)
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

        assert _get(api, harness, session_id, agent).status_code == 200
        assert _delete(api, harness, session_id, agent).status_code == 204
        assert _leave_of(room, session_id) is not None

        assert _get_raw(api, harness, session_id, agent).status_code == 404
        assert _get_raw(api, harness, session_id).status_code == 404


def test_revoking_the_pat_drops_the_session_and_announces_the_leave(
    api: TestSDK, harness: RoomHarness
) -> None:
    agent, token_id = _issue(api, harness, AGENT_SCOPES)
    view_id = _save_view(api, harness, agent)
    with harness.open_room(harness.project_id) as room:
        _ = room.expect("room.ready")
        opened = _open(api, harness, agent, view_id)
        session_id = str(opened.session_id)
        _ = room.until("presence.join")
        _ = room.until("presence.update")

        revoked = api.workspaces.revoke_personal_access_token(
            workspace_id=harness.workspace_id, token_id=token_id
        )
        assert revoked.status_code == 204, revoked.text

        # The room is told at once, and every later read misses — even a browser's.
        assert _leave_of(room, session_id) is not None
        assert _get_raw(api, harness, session_id).status_code == 404
        assert _get_raw(api, harness, session_id, agent).status_code == 401


def test_an_expired_session_is_dropped_on_the_next_read(
    api: TestSDK, harness: RoomHarness, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A zero TTL makes the deadline the moment of the open, so the sweep every
    # read runs is already past it: no timer wait, no sleep.
    monkeypatch.setattr("grafy_api.realtime.pat_presence.SESSION_TTL_SECONDS", 0.0)
    agent, _ = _issue(api, harness, AGENT_SCOPES)
    view_id = _save_view(api, harness, agent)
    with harness.open_room(harness.project_id) as room:
        _ = room.expect("room.ready")
        opened = _open(api, harness, agent, view_id)
        session_id = str(opened.session_id)
        _ = room.until("presence.join")
        _ = room.until("presence.update")

        # The read itself sweeps: the session is gone and the room was told.
        assert _get_raw(api, harness, session_id).status_code == 404
        assert _get_raw(api, harness, session_id, agent).status_code == 404
        assert _leave_of(room, session_id) is not None


# --- the saved View changing under an active session -----------------------------


def test_a_view_edit_or_delete_invalidates_the_session_but_close_still_works(
    api: TestSDK, harness: RoomHarness
) -> None:
    agent, _ = _issue(api, harness, AGENT_SCOPES)
    project_id = str(harness.project_id)
    view_id = _save_view(api, harness, agent)
    version = _ok(
        api,
        harness,
        agent,
        "describe_view",
        {
            "project_id": project_id,
            "graph_id": FLOW_GRAPH_ID,
            "view_id": view_id,
        },
    )["version"]

    edited = _open(api, harness, agent, view_id)
    session_id = str(edited.session_id)
    assert _get(api, harness, session_id).status_code == 200

    # Someone revises the saved layout under the active session.
    _ = _ok(
        api,
        harness,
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
    assert _get_raw(api, harness, session_id, agent).status_code == 409
    assert _get_raw(api, harness, session_id).status_code == 409
    assert (
        _patch_raw(
            api,
            harness,
            session_id,
            agent,
            {"expected_revision": edited.revision, "panes": []},
        ).status_code
        == 409
    )
    # Closing is still possible after the View changed.
    assert _delete(api, harness, session_id, agent).status_code == 204
    assert _get_raw(api, harness, session_id).status_code == 404

    # The same when the View is deleted outright.
    removed = _open(api, harness, agent, view_id)
    removed_id = str(removed.session_id)
    _ = _ok(
        api,
        harness,
        agent,
        "delete_view",
        {
            "project_id": project_id,
            "graph_id": FLOW_GRAPH_ID,
            "view_id": view_id,
            "expected_version": _ok(
                api,
                harness,
                agent,
                "describe_view",
                {
                    "project_id": project_id,
                    "graph_id": FLOW_GRAPH_ID,
                    "view_id": view_id,
                },
            )["version"],
        },
    )
    assert _get_raw(api, harness, removed_id).status_code == 409
    assert _get_raw(api, harness, removed_id, agent).status_code == 409
    assert _delete(api, harness, removed_id, agent).status_code == 204
