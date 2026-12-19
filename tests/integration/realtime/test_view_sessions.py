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

from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID

import httpx2
import pytest

from grafy_api.shared.settings import Settings

from tests.integration.runs.support import (
    FLOW_GRAPH_ID,
    Room,
    RoomHarness,
    room_harness,
)

ACCEPT = "application/json, text/event-stream"
AGENT_SCOPES = ("view_project", "view_artifacts", "edit_project", "start_run")
READER_SCOPES = ("view_project", "view_artifacts")


@pytest.fixture
def harness(tmp_path: Path, settings: Settings) -> Iterator[RoomHarness]:
    with room_harness(tmp_path, settings, concurrency=4) as live:
        yield live


def _issue(harness: RoomHarness, scopes: tuple[str, ...]) -> tuple[str, UUID]:
    response = harness.client.post(
        f"/v1/workspaces/{harness.workspace_id}/personal-access-tokens",
        json={
            "label": "view-session-test",
            "scopes": list(scopes),
            "expires_at": (datetime.now(UTC) + timedelta(hours=1)).isoformat(),
        },
    )
    assert response.status_code == 201, response.text
    body = response.json()
    return str(body["token"]), UUID(body["id"])


def _tool(
    harness: RoomHarness, token: str, name: str, arguments: dict[str, object]
) -> dict[str, Any]:
    response: httpx2.Response = harness.client.post(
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
    harness: RoomHarness, token: str, name: str, arguments: dict[str, object]
) -> Any:
    result = _tool(harness, token, name, arguments)
    assert not result.get("isError"), result
    structured = cast(dict[str, Any], result["structuredContent"])
    return structured.get("result", structured)


def _save_view(harness: RoomHarness, token: str) -> str:
    """A saved view on the room Graph: a flow pane and a live-tool pane on a node."""
    project_id = str(harness.project_id)
    saved = _ok(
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


def _session_path(harness: RoomHarness, session_id: str) -> str:
    return f"{_sessions_path(harness)}/{session_id}"


def _open(harness: RoomHarness, token: str, view_id: str) -> dict[str, Any]:
    response = harness.client.post(
        _sessions_path(harness),
        headers=harness.bearer(token),
        json={"graph_id": FLOW_GRAPH_ID, "view_id": view_id, "active_pane_id": "p"},
    )
    assert response.status_code == 201, response.text
    return cast(dict[str, Any], response.json())


def _get(harness: RoomHarness, session_id: str, token: str | None = None) -> Any:
    headers = harness.bearer(token) if token is not None else {}
    return harness.client.get(_session_path(harness, session_id), headers=headers)


def _patch(
    harness: RoomHarness, session_id: str, token: str, body: dict[str, Any]
) -> Any:
    return harness.client.patch(
        _session_path(harness, session_id),
        headers=harness.bearer(token),
        json=body,
    )


def _delete(harness: RoomHarness, session_id: str, token: str) -> Any:
    return harness.client.delete(
        _session_path(harness, session_id), headers=harness.bearer(token)
    )


def _leave_of(room: Room, participant_id: str) -> dict[str, Any]:
    """Wait for this participant's ``presence.leave``; other leaves are not it."""
    while room.until("presence.leave")["project_room_session_id"] != participant_id:
        pass
    return {"type": "presence.leave", "project_room_session_id": participant_id}


# --- isolation and authority ---------------------------------------------------


def test_sessions_are_isolated_and_only_the_owner_token_may_manage_one(
    harness: RoomHarness,
) -> None:
    agent, _ = _issue(harness, AGENT_SCOPES)
    reader, _ = _issue(harness, READER_SCOPES)
    view_id = _save_view(harness, agent)

    first = _open(harness, agent, view_id)
    second = _open(harness, agent, view_id)
    assert first["session_id"] != second["session_id"]
    assert first["revision"] == 1 and first["view_id"] == view_id

    # Another token with full read access sees nothing of the session.
    for response in (
        _get(harness, first["session_id"], reader),
        _patch(
            harness,
            first["session_id"],
            reader,
            {"expected_revision": 1, "panes": []},
        ),
        _delete(harness, first["session_id"], reader),
    ):
        assert response.status_code == 404, response.text

    # A browser session of the same owner may follow (GET) but never manage.
    followed = _get(harness, first["session_id"])
    assert followed.status_code == 200, followed.text
    assert followed.json()["session_id"] == first["session_id"]
    assert (
        harness.client.post(
            _sessions_path(harness),
            json={"graph_id": FLOW_GRAPH_ID, "view_id": view_id},
        ).status_code
        == 403
    )
    assert (
        harness.client.patch(
            _session_path(harness, first["session_id"]),
            json={"expected_revision": 1, "panes": []},
        ).status_code
        == 403
    )
    assert (
        harness.client.delete(_session_path(harness, first["session_id"])).status_code
        == 403
    )

    # The two sessions of one token share nothing.
    selection = {
        "expected_revision": 1,
        "panes": [
            {"pane_id": "p", "selection": {"items": [{"kind": "row", "index": 0}]}}
        ],
    }
    patched = _patch(harness, first["session_id"], agent, selection)
    assert patched.status_code == 200, patched.text
    assert patched.json()["revision"] == 2
    untouched = _get(harness, second["session_id"], agent)
    assert untouched.status_code == 200
    assert untouched.json()["revision"] == 1
    assert all(pane["selection"] is None for pane in untouched.json()["panes"])


# --- optimistic concurrency and stale candidates -------------------------------


def test_a_stale_revision_is_a_409_and_a_selection_change_clears_candidates(
    harness: RoomHarness,
) -> None:
    agent, _ = _issue(harness, AGENT_SCOPES)
    view_id = _save_view(harness, agent)
    opened = _open(harness, agent, view_id)
    session_id = opened["session_id"]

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
    stored = _patch(harness, session_id, agent, candidates)
    assert stored.status_code == 200, stored.text
    assert stored.json()["revision"] == 2
    tool_pane = next(p for p in stored.json()["panes"] if p["pane_id"] == "tool")
    assert tool_pane["candidates"]["rows"][0]["label"] == "Kraków"
    assert tool_pane["candidates"]["revision"] == 2

    # The same revision again is a conflict on the route.
    stale = _patch(harness, session_id, agent, candidates)
    assert stale.status_code == 409, stale.text

    # Moving the selection clears the prior candidates, so nothing stale lingers.
    moved = _patch(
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
    assert moved.status_code == 200, moved.text
    assert moved.json()["revision"] == 3
    panes = {p["pane_id"]: p for p in moved.json()["panes"]}
    assert panes["p"]["selection"]["items"][0]["index"] == 3
    assert panes["tool"]["candidates"] is None

    # The same for a filter change: new candidates, then a filter clears them.
    restocked = _patch(
        harness, session_id, agent, candidates | {"expected_revision": 3}
    )
    assert restocked.status_code == 200, restocked.text
    assert restocked.json()["revision"] == 4
    filtered = _patch(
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
    assert filtered.status_code == 200, filtered.text
    panes = {p["pane_id"]: p for p in filtered.json()["panes"]}
    assert panes["p"]["filters"] == [
        {"column": "label", "op": "contains", "value": "Krak"}
    ]
    assert panes["tool"]["candidates"] is None


# --- close, revocation and expiry at the room -----------------------------------


def test_close_emits_presence_leave_and_subsequent_reads_are_404(
    harness: RoomHarness,
) -> None:
    agent, _ = _issue(harness, AGENT_SCOPES)
    view_id = _save_view(harness, agent)
    with harness.open_room(harness.project_id) as room:
        _ = room.expect("room.ready")
        opened = _open(harness, agent, view_id)
        session_id = str(opened["session_id"])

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

        assert _get(harness, session_id, agent).status_code == 200
        assert _delete(harness, session_id, agent).status_code == 204
        assert _leave_of(room, session_id) is not None

        assert _get(harness, session_id, agent).status_code == 404
        assert _get(harness, session_id).status_code == 404


def test_revoking_the_pat_drops_the_session_and_announces_the_leave(
    harness: RoomHarness,
) -> None:
    agent, token_id = _issue(harness, AGENT_SCOPES)
    view_id = _save_view(harness, agent)
    with harness.open_room(harness.project_id) as room:
        _ = room.expect("room.ready")
        opened = _open(harness, agent, view_id)
        session_id = str(opened["session_id"])
        _ = room.until("presence.join")
        _ = room.until("presence.update")

        revoked = harness.client.delete(
            f"/v1/workspaces/{harness.workspace_id}/personal-access-tokens/{token_id}"
        )
        assert revoked.status_code == 204, revoked.text

        # The room is told at once, and every later read misses — even a browser's.
        assert _leave_of(room, session_id) is not None
        assert _get(harness, session_id).status_code == 404
        assert _get(harness, session_id, agent).status_code == 401


def test_an_expired_session_is_dropped_on_the_next_read(
    harness: RoomHarness, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A zero TTL makes the deadline the moment of the open, so the sweep every
    # read runs is already past it: no timer wait, no sleep.
    monkeypatch.setattr("grafy_api.realtime.hub.SESSION_TTL_SECONDS", 0.0)
    agent, _ = _issue(harness, AGENT_SCOPES)
    view_id = _save_view(harness, agent)
    with harness.open_room(harness.project_id) as room:
        _ = room.expect("room.ready")
        opened = _open(harness, agent, view_id)
        session_id = str(opened["session_id"])
        _ = room.until("presence.join")
        _ = room.until("presence.update")

        # The read itself sweeps: the session is gone and the room was told.
        assert _get(harness, session_id).status_code == 404
        assert _get(harness, session_id, agent).status_code == 404
        assert _leave_of(room, session_id) is not None


# --- the saved View changing under an active session -----------------------------


def test_a_view_edit_or_delete_invalidates_the_session_but_close_still_works(
    harness: RoomHarness,
) -> None:
    agent, _ = _issue(harness, AGENT_SCOPES)
    project_id = str(harness.project_id)
    view_id = _save_view(harness, agent)
    version = _ok(
        harness,
        agent,
        "describe_view",
        {
            "project_id": project_id,
            "graph_id": FLOW_GRAPH_ID,
            "view_id": view_id,
        },
    )["version"]

    edited = _open(harness, agent, view_id)
    session_id = str(edited["session_id"])
    assert _get(harness, session_id).status_code == 200

    # Someone revises the saved layout under the active session.
    _ = _ok(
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
    assert _get(harness, session_id, agent).status_code == 409
    assert _get(harness, session_id).status_code == 409
    assert (
        _patch(
            harness,
            session_id,
            agent,
            {"expected_revision": edited["revision"], "panes": []},
        ).status_code
        == 409
    )
    # Closing is still possible after the View changed.
    assert _delete(harness, session_id, agent).status_code == 204
    assert _get(harness, session_id).status_code == 404

    # The same when the View is deleted outright.
    removed = _open(harness, agent, view_id)
    removed_id = str(removed["session_id"])
    _ = _ok(
        harness,
        agent,
        "delete_view",
        {
            "project_id": project_id,
            "graph_id": FLOW_GRAPH_ID,
            "view_id": view_id,
            "expected_version": _ok(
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
    assert _get(harness, removed_id).status_code == 409
    assert _get(harness, removed_id, agent).status_code == 409
    assert _delete(harness, removed_id, agent).status_code == 204
