"""MCP clients author Named views, call their live tools and remove them (#503).

Every tool runs as a real PAT over the `/mcp` endpoint and reaches REST in
process, so these tests hold the whole path: authorization on the route, exact
sequence on the presentation write, and the live call that records no Run.
"""

from pathlib import Path
from typing import Any, cast

import pytest
from grafy_client import (
    GrafyClientError,
    PanePatch,
    PaneSelection,
    SelectionItem,
)
from grafy_client.projects import ProjectClient
from grafy_client.view_sessions import ViewSessionClient
from grafy_testkit.api.mcp import Stage, stage_for

PLACES = {
    "columns": [
        {"id": "id", "title": "Id", "value_type": "text"},
        {"id": "label", "title": "Label", "value_type": "text"},
        {"id": "lon", "title": "Lon", "value_type": "number"},
        {"id": "lat", "title": "Lat", "value_type": "number"},
    ],
    "rows": [
        {"id": "a", "label": "Kraków", "lon": 19.94, "lat": 50.06},
        {"id": "b", "label": "Krakowiec", "lon": 20.1, "lat": 50.2},
    ],
}


def _error(result: dict[str, Any]) -> str:
    assert result.get("isError"), result
    return cast(str, result["content"][0]["text"])


def _build_project(stage: Stage, token: str) -> str:
    """A `main` Graph with a card and a note, and a one-step `lookup` Graph.

    The step is left unwired, so its `table` input and its `table` and `issues`
    outputs are the Graph's ports.
    """
    project = cast(
        dict[str, Any], stage.ok("create_project", {"name": "Views"}, token=token)
    )
    project_id = str(project["id"])
    _ = stage.ok(
        "add_nodes",
        {
            "project_id": project_id,
            "graph_id": "main",
            "nodes": [
                {"id": "two", "operator_id": "value.integer", "config": {"value": 2}}
            ],
        },
        token=token,
    )
    _ = stage.ok(
        "add_card",
        {
            "project_id": project_id,
            "graph_id": "main",
            "follows": {"node": "two", "port": "value"},
        },
        token=token,
    )
    _ = stage.ok(
        "add_annotation",
        {"project_id": project_id, "graph_id": "main", "text": "keep me"},
        token=token,
    )
    _ = stage.ok(
        "add_graph",
        {"project_id": project_id, "graph_id": "lookup", "name": "Lookup"},
        token=token,
    )
    _ = stage.ok(
        "add_nodes",
        {
            "project_id": project_id,
            "graph_id": "lookup",
            "nodes": [
                {
                    "id": "merge",
                    "operator_id": "table.merge_by_key",
                    "config": {"key_column": "id"},
                }
            ],
        },
        token=token,
    )
    return project_id


def _card_id(stage: Stage, project_id: str, token: str) -> str:
    canvas = cast(
        dict[str, Any],
        stage.ok(
            "get_canvas",
            {"project_id": project_id, "graph_id": "main"},
            token=token,
        ),
    )
    return str(canvas["cards"][0]["id"])


def _spec(card_id: str, **overrides: object) -> dict[str, Any]:
    spec: dict[str, Any] = {
        "title": "Compare",
        "panes": [
            {"id": "map", "source": {"kind": "card", "card_id": card_id}},
            {
                "id": "lookup",
                "source": {
                    "kind": "live-tool",
                    "graph_id": "lookup",
                    "output_port": "table",
                    "output_label_column": "label",
                },
            },
        ],
        "layout": {"axis": "row", "ratio": 0.6, "first": "map", "second": "lookup"},
    }
    spec.update(overrides)
    return spec


def _presentation(stage: Stage, project_id: str, token: str) -> dict[str, Any]:
    head = stage.ok(
        "get_project", {"project_id": project_id, "graph_id": "main"}, token=token
    )
    graph = next(g for g in head["document"]["graphs"] if g["id"] == "main")
    return cast(dict[str, Any], graph["document"]["presentation"])


def test_adding_a_card_preserves_existing_views(tmp_path: Path) -> None:
    with stage_for(tmp_path, "mcp-view-card.sqlite3") as stage:
        token = stage.editor_token
        project_id = _build_project(stage, token)
        address = {"project_id": project_id, "graph_id": "main"}
        card_id = _card_id(stage, project_id, token)
        stage.ok("save_view", {**address, "view": _spec(card_id)}, token=token)
        before = _presentation(stage, project_id, token)["views"]
        assert len(before) == 1
        stage.ok(
            "add_card",
            {**address, "follows": {"node": "two", "port": "value"}},
            token=token,
        )

        unchanged = _presentation(stage, project_id, token)

        assert unchanged["views"] == before


def test_reconnecting_a_named_card_keeps_the_views_it_sends(
    tmp_path: Path,
) -> None:
    with stage_for(tmp_path, "mcp-view-reconnect.sqlite3") as stage:
        token = stage.editor_token
        project_id = _build_project(stage, token)
        address = {"project_id": project_id, "graph_id": "main"}

        def apply(command: dict[str, object]) -> None:
            stage.ok(
                "apply_project_commands",
                {
                    "project_id": project_id,
                    "commands": [
                        {"kind": "in_graph", "graph_id": "main", "command": command}
                    ],
                },
                token=token,
            )

        body = _presentation(stage, project_id, token)
        assert body["views"] == []
        card = body["cards"][0]
        card["title"] = "Count"
        apply({"kind": "replace_presentation", "presentation": body})
        stage.ok("save_view", {**address, "view": _spec(card["id"])}, token=token)
        views = _presentation(stage, project_id, token)["views"]
        assert len(views) == 1

        apply({"kind": "remove_nodes", "node_ids": ["two"]})
        replacement = {
            "id": "three",
            "operator_id": "value.integer",
            "config": {"value": 3},
        }
        stage.ok("add_nodes", {**address, "nodes": [replacement]}, token=token)
        body["links"][0]["source_node_id"] = "three"
        body["views"] = views
        apply({"kind": "replace_presentation", "presentation": body})
        reconnected = _presentation(stage, project_id, token)
        assert reconnected["links"] == body["links"]
        assert reconnected["views"] == views

        apply({"kind": "replace_presentation", "presentation": {**body, "views": []}})

        remaining = _presentation(stage, project_id, token)

        assert remaining["views"] == []


def test_an_agent_builds_a_view_calls_its_tool_reads_candidates_and_removes_it(
    tmp_path: Path,
) -> None:
    with stage_for(tmp_path, "mcp-views-flow.sqlite3") as stage:
        token = stage.editor_token
        project_id = _build_project(stage, token)
        card_id = _card_id(stage, project_id, token)
        before = _presentation(stage, project_id, token)
        assert before["views"] == []

        saved = stage.ok(
            "save_view",
            {"project_id": project_id, "graph_id": "main", "view": _spec(card_id)},
            token=token,
        )
        view = saved["view"]
        assert saved["changed"] is True
        assert view["id"].startswith("view-")
        assert view["layout"]["axis"] == "row"
        assert view["layout"]["ratio"] == 0.6

        listed = stage.ok("list_views", {"project_id": project_id}, token=token)
        assert [item["id"] for item in listed["views"]] == [view["id"]]
        assert listed["views"][0]["live_tools"] == ["lookup"]
        assert listed["views"][0]["version"] == view["version"]

        described = stage.ok(
            "describe_view",
            {"project_id": project_id, "graph_id": "main", "view_id": view["id"]},
            token=token,
        )
        unchanged = stage.ok(
            "save_view",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view": described["view"],
                "expected_version": described["version"],
            },
            token=token,
        )
        assert unchanged["changed"] is False
        tool = described["tools"]["lookup"]
        assert tool["has_http_egress"] is None
        assert tool["scope"] == "sibling"
        assert tool["inputs"] == ["table: table.data@1"]
        assert tool["outputs"] == ["table", "issues"]
        assert tool["problems"] == []

        # Everything the view does not own is exactly as it was.
        after = _presentation(stage, project_id, token)
        for part in ("cards", "links", "bindings", "annotations"):
            assert after[part] == before[part], part
        assert [item["id"] for item in after["views"]] == [view["id"]]

        table = stage.ok(
            "create_artifact",
            {"artifact_type": "table.data", "payload": PLACES},
            token=token,
        )
        argument = {
            "port": "table",
            "artifact": {
                "artifact_id": table["artifact_id"],
                "artifact_type": "table.data@1",
                "content_hash": table["content_hash"],
            },
        }
        called = stage.ok(
            "call_view_tool",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view_id": view["id"],
                "pane_id": "lookup",
                "arguments": [argument],
            },
            token=token,
        )
        assert called["target"] == {
            "scope": "sibling",
            "graph_id": "lookup",
            "node_id": None,
        }
        assert called["selected_output"] == "table"
        assert set(called["outputs"]) == {"table"}
        candidates = called["candidates"]
        assert [row["label"] for row in candidates["rows"]] == ["Kraków", "Krakowiec"]
        assert candidates["total_rows"] == 2
        assert candidates["roles"] == {"label": "label"}

        again = stage.ok(
            "call_view_tool",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view_id": view["id"],
                "pane_id": "lookup",
                "arguments": [argument],
                "preview_rows": 0,
            },
            token=token,
        )
        assert again["fingerprint"] == called["fingerprint"]
        assert "candidates" not in again
        # No Run was recorded, and the lookup Graph's pointers did not move.
        runs_after_call = stage.ok("list_runs", {"project_id": project_id}, token=token)

        assert runs_after_call == []
        pointers = stage.ok(
            "list_instances",
            {"project_id": project_id, "graph_id": "lookup"},
            token=token,
        )
        assert all(item.get("result_fingerprint") is None for item in pointers)

        revised = stage.ok(
            "revise_view",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view_id": view["id"],
                "expected_version": view["version"],
                "operations": [
                    {
                        "op": "add_pane",
                        "pane": {"id": "flow", "source": {"kind": "flow"}},
                        "beside": "lookup",
                        "axis": "col",
                        "ratio": 0.7,
                    },
                    {
                        "op": "update_pane",
                        "pane_id": "lookup",
                        "tool": {
                            "target_map_pane_ids": ["map"],
                            "paused": True,
                            "output_id_column": "id",
                        },
                    },
                    {"op": "set_title", "title": "Compare places"},
                ],
            },
            token=token,
        )["view"]
        assert revised["title"] == "Compare places"
        assert revised["version"] != view["version"]
        assert revised["layout"]["second"]["first"] == "lookup"
        assert revised["layout"]["second"]["second"] == "flow"
        tool_pane = next(p for p in revised["panes"] if p["id"] == "lookup")
        assert tool_pane["source"]["paused"] is True
        assert tool_pane["source"]["target_map_pane_ids"] == ["map"]
        assert tool_pane["source"]["output_label_column"] == "label"

        # The version you read is the version you replace.
        stale = stage.tool(
            "delete_view",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view_id": view["id"],
                "expected_version": view["version"],
            },
            token=token,
        )
        assert "someone changed it" in _error(stale)

        removed = stage.ok(
            "delete_view",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view_id": view["id"],
                "expected_version": revised["version"],
            },
            token=token,
        )
        assert removed["deleted"] == view["id"]
        final = _presentation(stage, project_id, token)
        assert final == before


def test_a_live_tool_patch_sets_and_clears_ignoring_coordinates(
    tmp_path: Path,
) -> None:
    with stage_for(tmp_path, "mcp-views-ignore-coordinates.sqlite3") as stage:
        token = stage.editor_token
        project_id = _build_project(stage, token)
        view = stage.ok(
            "save_view",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view": _spec(_card_id(stage, project_id, token)),
            },
            token=token,
        )["view"]

        shown: list[object] = []
        for patch in (
            {"query_ignore_coordinates": True},
            {"paused": True},
            {"query_ignore_coordinates": None},
        ):
            view = stage.ok(
                "revise_view",
                {
                    "project_id": project_id,
                    "graph_id": "main",
                    "view_id": view["id"],
                    "expected_version": view["version"],
                    "operations": [
                        {"op": "update_pane", "pane_id": "lookup", "tool": patch}
                    ],
                },
                token=token,
            )["view"]
            pane = next(p for p in view["panes"] if p["id"] == "lookup")
            shown.append(pane["source"].get("query_ignore_coordinates"))

    # A patch that leaves the field out keeps it; null goes back to the default.
    assert shown == [True, True, False]


def test_a_view_can_bind_a_local_node_and_a_sibling_node(tmp_path: Path) -> None:
    with stage_for(tmp_path, "mcp-views-nodes.sqlite3") as stage:
        token = stage.editor_token
        project_id = _build_project(stage, token)
        card_id = _card_id(stage, project_id, token)
        spec = _spec(
            card_id,
            panes=[
                {"id": "map", "source": {"kind": "card", "card_id": card_id}},
                {"id": "local", "source": {"kind": "live-tool", "node_id": "two"}},
                {
                    "id": "other",
                    "source": {
                        "kind": "live-tool",
                        "graph_id": "lookup",
                        "node_id": "merge",
                    },
                },
            ],
            layout=None,
        )
        view = stage.ok(
            "save_view",
            {"project_id": project_id, "graph_id": "main", "view": spec},
            token=token,
        )["view"]
        # Omitted layout places every pane.
        assert sorted(_leaves(view["layout"])) == ["local", "map", "other"]

        local = stage.ok(
            "call_view_tool",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view_id": view["id"],
                "pane_id": "local",
            },
            token=token,
        )
        assert local["target"]["scope"] == "local"
        assert "value" in local["outputs"]
        assert local["selected_output"] == "value"

        # A published setting changes the temporary computation, not the node.
        node_args = {
            "project_id": project_id,
            "graph_id": "main",
            "view_id": view["id"],
            "pane_id": "local",
        }
        overridden = stage.ok(
            "call_view_tool",
            {**node_args, "config_overrides": {"value": 9}},
            token=token,
        )
        assert overridden["fingerprint"] != local["fingerprint"]
        canvas = stage.ok(
            "get_canvas", {"project_id": project_id, "graph_id": "main"}, token=token
        )
        assert next(n for n in canvas["nodes"] if n["id"] == "two")["config"] == {
            "value": 2
        }
        # A setting the node does not publish is refused, not applied.
        refused = stage.tool(
            "call_view_tool",
            {**node_args, "config_overrides": {"nothing": 9}},
            token=token,
        )
        assert _error(refused)

        # A pane that is not a live tool cannot be called.
        not_a_tool = stage.tool(
            "call_view_tool",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view_id": view["id"],
                "pane_id": "map",
            },
            token=token,
        )
        assert "only a live-tool pane" in _error(not_a_tool)


def _leaves(layout: Any) -> list[str]:
    if isinstance(layout, str):
        return [layout]
    return [*_leaves(layout["first"]), *_leaves(layout["second"])]


@pytest.mark.parametrize(
    ("binding", "returned"),
    [({}, {"table", "issues"}), ({"output_port": "issues"}, {"issues"})],
    ids=["every-output", "bound-output"],
)
def test_a_graph_call_returns_the_output_the_pane_binds(
    tmp_path: Path, binding: dict[str, str], returned: set[str]
) -> None:
    with stage_for(tmp_path, "mcp-views-outputs.sqlite3") as stage:
        token = stage.editor_token
        project_id = _build_project(stage, token)
        source = {"kind": "live-tool", "graph_id": "lookup", **binding}
        view = stage.ok(
            "save_view",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view": {
                    "title": "Outputs",
                    "panes": [{"id": "lookup", "source": source}],
                },
            },
            token=token,
        )["view"]
        table = stage.ok(
            "create_artifact",
            {"artifact_type": "table.data", "payload": PLACES},
            token=token,
        )
        argument = {
            "port": "table",
            "artifact": {
                "artifact_id": table["artifact_id"],
                "artifact_type": "table.data@1",
                "content_hash": table["content_hash"],
            },
        }

        called = stage.ok(
            "call_view_tool",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view_id": view["id"],
                "pane_id": "lookup",
                "arguments": [argument],
                "preview_rows": 0,
            },
            token=token,
        )

        assert set(called["outputs"]) == returned


def test_a_graph_that_calls_another_exposes_the_ports_left_open(
    tmp_path: Path,
) -> None:
    with stage_for(tmp_path, "mcp-views-nested.sqlite3") as stage:
        token = stage.editor_token
        project_id = _build_project(stage, token)
        _ = stage.ok(
            "add_graph",
            {"project_id": project_id, "graph_id": "outer", "name": "Outer"},
            token=token,
        )
        _ = stage.ok(
            "add_call_node",
            {
                "project_id": project_id,
                "graph_id": "outer",
                "callee_graph_id": "lookup",
                "node_id": "step",
            },
            token=token,
        )
        source = {"kind": "live-tool", "graph_id": "outer", "output_port": "table"}
        view = stage.ok(
            "save_view",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view": {
                    "title": "Nested",
                    "panes": [{"id": "outer", "source": source}],
                },
            },
            token=token,
        )["view"]
        table = stage.ok(
            "create_artifact",
            {"artifact_type": "table.data", "payload": PLACES},
            token=token,
        )
        argument = {
            "port": "table",
            "artifact": {
                "artifact_id": table["artifact_id"],
                "artifact_type": "table.data@1",
                "content_hash": table["content_hash"],
            },
        }
        address = {"project_id": project_id, "graph_id": "main", "view_id": view["id"]}

        described = stage.ok("describe_view", address, token=token)
        called = stage.ok(
            "call_view_tool",
            {**address, "pane_id": "outer", "arguments": [argument]},
            token=token,
        )

        tool = described["tools"]["outer"]
        assert tool["inputs"] == ["table: table.data@1"]
        assert tool["outputs"] == ["table", "issues"]
        assert tool["problems"] == []
        assert [row["label"] for row in called["candidates"]["rows"]] == [
            "Kraków",
            "Krakowiec",
        ]


@pytest.mark.parametrize(
    ("source", "expected"),
    [
        ({"graph_id": "nope"}, ("no Graph", "nope")),
        ({"graph_id": "main"}, ("own Graph",)),
        ({"graph_id": "lookup", "node_id": "ghost"}, ("no node 'ghost'",)),
        ({"node_id": "ghost"}, ("no node",)),
        ({"graph_id": "lookup", "output_port": "nothing"}, ("no output 'nothing'",)),
        ({"graph_id": "lookup", "target_map_pane_ids": ["lookup"]}, ("invalid",)),
    ],
    ids=[
        "unknown-graph",
        "own-graph",
        "unknown-node",
        "missing-node",
        "unknown-output",
        "invalid-map-pane",
    ],
)
def test_invalid_tool_target_leaves_the_view_unchanged(
    tmp_path: Path, source: dict[str, object], expected: tuple[str, ...]
) -> None:
    with stage_for(tmp_path, "mcp-views-target.sqlite3") as stage:
        token = stage.editor_token
        project_id = _build_project(stage, token)
        card_id = _card_id(stage, project_id, token)
        before = _presentation(stage, project_id, token)
        panes = [
            {"id": "map", "source": {"kind": "card", "card_id": card_id}},
            {"id": "lookup", "source": {"kind": "live-tool", **source}},
        ]

        refused = stage.tool(
            "save_view",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view": _spec(card_id, panes=panes),
            },
            token=token,
        )
        after = _presentation(stage, project_id, token)

        message = _error(refused)
        assert any(fragment in message for fragment in expected), message
        assert after == before


@pytest.mark.parametrize(
    ("changes", "expected"),
    [
        ({"layout": "map"}, "invalid"),
        ({"layout": {"axis": "row", "first": "map", "second": "map"}}, "invalid"),
        (
            {"coordinator": {"kind": "decision-queue", "node_id": "ghost"}},
            "coordinator",
        ),
        (
            {
                "panes": [
                    {"id": "map", "source": {"kind": "card", "card_id": "ghost"}}
                ],
                "layout": "map",
            },
            "no card",
        ),
    ],
    ids=["unplaced-pane", "duplicate-pane", "missing-coordinator", "missing-card"],
)
def test_invalid_layout_leaves_the_view_unchanged(
    tmp_path: Path, changes: dict[str, object], expected: str
) -> None:
    with stage_for(tmp_path, "mcp-views-layout.sqlite3") as stage:
        token = stage.editor_token
        project_id = _build_project(stage, token)
        card_id = _card_id(stage, project_id, token)
        before = _presentation(stage, project_id, token)

        refused = stage.tool(
            "save_view",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view": _spec(card_id, **changes),
            },
            token=token,
        )
        after = _presentation(stage, project_id, token)

        assert expected in _error(refused)
        assert after == before


def test_listing_views_of_a_missing_graph_reports_the_graph_id(tmp_path: Path) -> None:
    with stage_for(tmp_path, "mcp-views-missing.sqlite3") as stage:
        token = stage.editor_token
        project_id = _build_project(stage, token)

        missing_graph = stage.tool(
            "list_views", {"project_id": project_id, "graph_id": "nope"}, token=token
        )

        assert "nope" in _error(missing_graph)


def test_replacing_a_view_needs_the_version_you_read(tmp_path: Path) -> None:
    with stage_for(tmp_path, "mcp-views-versions.sqlite3") as stage:
        token = stage.editor_token
        project_id = _build_project(stage, token)
        card_id = _card_id(stage, project_id, token)
        view = stage.ok(
            "save_view",
            {"project_id": project_id, "graph_id": "main", "view": _spec(card_id)},
            token=token,
        )["view"]
        replacement = _spec(card_id, id=view["id"], title="Replaced")

        silent = stage.tool(
            "save_view",
            {"project_id": project_id, "graph_id": "main", "view": replacement},
            token=token,
        )
        assert f"expected_version={view['version']}" in _error(silent)
        wrong = stage.tool(
            "save_view",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view": replacement,
                "expected_version": "0" * 16,
            },
            token=token,
        )
        assert "someone changed it" in _error(wrong)
        no_such = stage.tool(
            "save_view",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view": _spec(card_id, id="view-missing"),
                "expected_version": view["version"],
            },
            token=token,
        )
        assert "no view 'view-missing'" in _error(no_such)

        listing = stage.ok("list_views", {"project_id": project_id}, token=token)

        assert listing["views"][0]["title"] == "Compare"

        replaced = stage.ok(
            "save_view",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view": replacement,
                "expected_version": view["version"],
            },
            token=token,
        )["view"]
        assert replaced["id"] == view["id"] and replaced["title"] == "Replaced"
        # The same replacement again is a conflict: the version moved on.
        again = stage.tool(
            "save_view",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view": replacement,
                "expected_version": view["version"],
            },
            token=token,
        )
        assert "someone changed it" in _error(again)


def test_an_unrelated_edit_does_not_conflict_and_a_view_edit_is_never_lost(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    with stage_for(tmp_path, "mcp-views-concurrent.sqlite3") as stage:
        token = stage.editor_token
        project_id = _build_project(stage, token)
        card_id = _card_id(stage, project_id, token)
        view = stage.ok(
            "save_view",
            {"project_id": project_id, "graph_id": "main", "view": _spec(card_id)},
            token=token,
        )["view"]

        # Another collaborator edits the canvas after this client read the view.
        _ = stage.ok(
            "add_annotation",
            {"project_id": project_id, "graph_id": "main", "text": "later note"},
            token=token,
        )
        _ = stage.ok(
            "move_items",
            {
                "project_id": project_id,
                "graph_id": "main",
                "moves": [{"id": "two", "x": 900, "y": 40}],
            },
            token=token,
        )
        revised = stage.ok(
            "revise_view",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view_id": view["id"],
                "expected_version": view["version"],
                "operations": [{"op": "set_title", "title": "After the move"}],
            },
            token=token,
        )["view"]
        presentation = _presentation(stage, project_id, token)
        assert {note["text"] for note in presentation["annotations"]} == {
            "keep me",
            "later note",
        }
        assert presentation["views"][0]["title"] == "After the move"

        # The head moves between the read and the write: the write is retried
        # against the new head instead of overwriting it, and a view someone
        # changed in between is still a conflict.
        original = ProjectClient.submit_commands
        submissions: list[int] = []

        async def moved_once(self: ProjectClient, *args: Any, **kwargs: Any) -> Any:
            submissions.append(1)
            if len(submissions) == 1:
                raise GrafyClientError(
                    operation="submit project commands",
                    detail="head_moved",
                    status_code=409,
                )
            return await original(self, *args, **kwargs)

        monkeypatch.setattr(ProjectClient, "submit_commands", moved_once)
        retried = stage.ok(
            "revise_view",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view_id": view["id"],
                "expected_version": revised["version"],
                "operations": [{"op": "set_title", "title": "Retried"}],
            },
            token=token,
        )["view"]
        assert len(submissions) == 2
        assert retried["title"] == "Retried"
        monkeypatch.setattr(ProjectClient, "submit_commands", original)

        # Removing a node a view names prunes its panes, not the view.
        _ = stage.ok(
            "save_view",
            {
                "project_id": project_id,
                "graph_id": "main",
                "view": _spec(
                    card_id,
                    id="view-node",
                    panes=[
                        {"id": "map", "source": {"kind": "card", "card_id": card_id}},
                        {"id": "node", "source": {"kind": "node", "node_id": "two"}},
                    ],
                    layout={"axis": "row", "first": "map", "second": "node"},
                ),
            },
            token=token,
        )
        _ = stage.ok(
            "remove_items",
            {"project_id": project_id, "graph_id": "main", "ids": ["two"]},
            token=token,
        )
        remaining = stage.ok("list_views", {"project_id": project_id}, token=token)
        by_id = {item["id"]: item for item in remaining["views"]}
        assert by_id["view-node"]["panes"] == ["map"]


def test_view_tools_follow_the_tokens_capabilities(tmp_path: Path) -> None:
    with stage_for(tmp_path, "mcp-views-authz.sqlite3") as stage:
        editor = stage.editor_token
        project_id = _build_project(stage, editor)
        card_id = _card_id(stage, project_id, editor)
        view = stage.ok(
            "save_view",
            {"project_id": project_id, "graph_id": "main", "view": _spec(card_id)},
            token=editor,
        )["view"]
        args: dict[str, object] = {
            "project_id": project_id,
            "graph_id": "main",
            "view_id": view["id"],
        }

        # Reading needs only view_project.
        for token in (stage.reader_token, stage.blind_token):
            listing = stage.ok("list_views", {"project_id": project_id}, token=token)
            description = stage.ok("describe_view", args, token=token)

            assert listing["views"]
            assert description["view"]["id"] == view["id"]

        # Writing needs edit_project.
        writes: tuple[tuple[str, dict[str, object]], ...] = (
            (
                "save_view",
                {
                    "project_id": project_id,
                    "graph_id": "main",
                    "view": _spec(card_id, id=view["id"]),
                    "expected_version": view["version"],
                },
            ),
            (
                "revise_view",
                {
                    **args,
                    "expected_version": view["version"],
                    "operations": [{"op": "set_title", "title": "No"}],
                },
            ),
            ("delete_view", {**args, "expected_version": view["version"]}),
        )
        for name, arguments in writes:
            forbidden = stage.tool(name, arguments, token=stage.reader_token)

            assert "403" in _error(forbidden)
        # Calling needs start_run, which the reader lacks, whatever it reads.
        denied = stage.tool(
            "call_view_tool", {**args, "pane_id": "lookup"}, token=stage.reader_token
        )
        assert "403" in _error(denied)
        # An artifact the Workspace does not hold is a 404.
        missing = stage.tool(
            "call_view_tool",
            {
                **args,
                "pane_id": "lookup",
                "arguments": [
                    {
                        "port": "table",
                        "artifact": {
                            "artifact_id": "00000000-0000-4000-8000-000000000001",
                            "artifact_type": "table.data@1",
                            "content_hash": "0" * 64,
                        },
                    }
                ],
            },
            token=editor,
        )
        assert "404" in _error(missing)

        remaining = stage.ok("list_views", {"project_id": project_id}, token=editor)

        assert remaining["views"]


def test_inspection_is_independent_and_explicit_calls_publish_candidates(
    tmp_path: Path,
) -> None:
    with stage_for(tmp_path, "inspect.sqlite3") as stage:
        token = stage.editor_token
        project_id = _build_project(stage, token)
        graph = {"project_id": project_id, "graph_id": "main"}
        view = stage.ok(
            "save_view",
            {**graph, "view": _spec(_card_id(stage, project_id, token))},
            token=token,
        )["view"]
        before = _presentation(stage, project_id, token)
        target = {**graph, "view_id": view["id"]}
        opened = stage.ok(
            "open_view_session", {**target, "active_pane_id": "map"}, token=token
        )
        second = stage.ok("open_view_session", target, token=token)
        assert opened["session_id"] != second["session_id"]
        address = {"project_id": project_id, "session_id": opened["session_id"]}

        forbidden = stage.tool("open_view_session", target, token=stage.blind_token)
        hidden = stage.tool("get_view_session", address, token=stage.reader_token)

        assert "403" in _error(forbidden)
        assert "404" in _error(hidden)
        table = stage.ok(
            "create_artifact",
            {"artifact_type": "table.data", "payload": PLACES},
            token=token,
        )
        selection = {
            "artifact_id": table["artifact_id"],
            "items": [{"kind": "row", "index": 0}],
        }
        filters = [{"column": "label", "op": "contains", "value": "Krak"}]
        viewport = {"kind": "map", "center": [19.94, 50.06], "zoom": 9}
        updated = stage.ok(
            "update_view_session",
            {
                **address,
                "expected_revision": opened["revision"],
                "panes": [
                    {
                        "pane_id": "map",
                        "selection": selection,
                        "filters": filters,
                        "viewport": viewport,
                    }
                ],
            },
            token=token,
        )
        assert updated["revision"] == opened["revision"] + 1
        assert updated["panes"][0]["filters"] == filters
        assert updated["panes"][0]["selection"]["items"][0]["index"] == 0
        assert updated["panes"][0]["viewport"]["center"] == viewport["center"]
        call = {
            **address,
            **target,
            "pane_id": "lookup",
            "arguments": [
                {
                    "port": "table",
                    "artifact": {
                        "artifact_id": table["artifact_id"],
                        "artifact_type": "table.data@1",
                        "content_hash": table["content_hash"],
                    },
                }
            ],
        }

        missing_revision = stage.tool("call_view_tool", call, token=token)

        assert "together" in _error(missing_revision)
        # A stale expected_revision is the route's own 409, like on PATCH.
        stale_call = stage.tool(
            "call_view_tool",
            {**call, "expected_revision": opened["revision"]},
            token=token,
        )

        assert "409" in _error(stale_call)
        result = stage.ok(
            "call_view_tool",
            {**call, "expected_revision": updated["revision"]},
            token=token,
        )
        state = result["session"]
        assert state["active_pane_id"] == "lookup"
        candidates = state["panes"][1]["candidates"]
        assert candidates["artifact_id"] == result["candidates"]["artifact_id"]
        assert candidates["revision"] == state["revision"]
        assert candidates["output_port"] == "table"
        assert candidates["fingerprint"]
        assert [
            (row["id"], row["label"], row["lon"], row["lat"])
            for row in candidates["rows"]
        ] == [("a", "Kraków", 19.94, 50.06), ("b", "Krakowiec", 20.1, 50.2)]
        other = stage.ok(
            "get_view_session",
            {**address, "session_id": second["session_id"]},
            token=token,
        )
        assert other["panes"][0]["selection"] is None
        assert other["panes"][1]["candidates"] is None
        clear = {
            **address,
            "expected_revision": state["revision"],
            "panes": [{"pane_id": "map", "selection": None}],
        }
        cleared = stage.ok("update_view_session", clear, token=token)
        assert cleared["panes"][0]["selection"] is None
        assert cleared["panes"][0]["filters"] == filters
        assert cleared["panes"][1]["candidates"] is None

        stale_update = stage.tool("update_view_session", clear, token=token)
        closed = stage.ok("close_view_session", address, token=token)
        missing = stage.tool("get_view_session", address, token=token)
        after_close = _presentation(stage, project_id, token)

        assert "409" in _error(stale_update)
        assert closed["closed"] is True
        assert "404" in _error(missing)
        assert after_close == before


def test_a_result_landing_after_the_session_moved_on_is_a_409_and_never_attaches(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The live call is slow; another writer moves the session on mid-call.

    The late PATCH must come back as the route's own 409 and must not attach its
    rows: the pane the session now points at keeps no stale candidates.
    """
    with stage_for(tmp_path, "mcp-views-late.sqlite3") as stage:
        token = stage.editor_token
        project_id = _build_project(stage, token)
        graph = {"project_id": project_id, "graph_id": "main"}
        view = stage.ok(
            "save_view",
            {**graph, "view": _spec(_card_id(stage, project_id, token))},
            token=token,
        )["view"]
        target = {**graph, "view_id": view["id"]}
        opened = stage.ok("open_view_session", target, token=token)
        address = {"project_id": project_id, "session_id": opened["session_id"]}
        table = stage.ok(
            "create_artifact",
            {"artifact_type": "table.data", "payload": PLACES},
            token=token,
        )
        call = {
            **address,
            **target,
            "pane_id": "lookup",
            "arguments": [
                {
                    "port": "table",
                    "artifact": {
                        "artifact_id": table["artifact_id"],
                        "artifact_type": "table.data@1",
                        "content_hash": table["content_hash"],
                    },
                }
            ],
        }

        # While the call runs, a second writer moves the session on once.
        original_update = ViewSessionClient.update
        bumped = False

        async def racing_update(
            self: ViewSessionClient,
            workspace_id: Any,
            project_id: Any,
            session_id: Any,
            *,
            expected_revision: int,
            active_pane_id: str | None = None,
            panes: Any = (),
        ) -> Any:
            nonlocal bumped
            if not bumped:
                bumped = True
                _ = await original_update(
                    self,
                    workspace_id,
                    project_id,
                    session_id,
                    expected_revision=expected_revision,
                    panes=[
                        PanePatch(
                            pane_id="map",
                            selection=PaneSelection(
                                items=(SelectionItem(kind="row", index=0),)
                            ),
                        )
                    ],
                )
            return await original_update(
                self,
                workspace_id,
                project_id,
                session_id,
                expected_revision=expected_revision,
                active_pane_id=active_pane_id,
                panes=panes,
            )

        monkeypatch.setattr(ViewSessionClient, "update", racing_update)
        late = stage.tool(
            "call_view_tool",
            {**call, "expected_revision": opened["revision"]},
            token=token,
        )
        assert "409" in _error(late)
        state = stage.ok("get_view_session", address, token=token)
        assert state["revision"] == opened["revision"] + 1
        assert state["panes"][0]["selection"]["items"][0]["index"] == 0
        assert all(pane["candidates"] is None for pane in state["panes"])
