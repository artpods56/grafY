"""Drive instance-defined ports through the same MCP gestures as a catalog node."""

from pathlib import Path
from uuid import UUID

import pytest
from grafy_client import CatalogClient, NodeCatalog
from grafy_testkit.api.mcp import stage_for

TEXT = {"id": "scalar.text", "schema_version": 1}
QUERY = {"name": "query", "artifact_type": TEXT}
RESULT = {"name": "result", "artifact_type": TEXT}


@pytest.fixture(autouse=True)
def dynamic_catalog(monkeypatch: pytest.MonkeyPatch) -> None:
    """Give an installed operator instance ports in the SDK catalog for authoring."""
    get_catalog = CatalogClient.get

    async def get(client: CatalogClient, workspace_id: UUID) -> NodeCatalog:
        catalog = await get_catalog(client, workspace_id)
        nodes = tuple(
            listed.model_copy(
                update={
                    "dynamic_ports_config_field": "ports",
                    "catalog_visible": True,
                    "config_schema": {
                        "type": "object",
                        "properties": {"ports": {"type": "object"}},
                    },
                }
            )
            if listed.operator_id == "value.integer"
            else listed
            for listed in catalog.nodes
        )
        return catalog.model_copy(update={"nodes": nodes})

    monkeypatch.setattr(CatalogClient, "get", get)


def test_mcp_lists_the_setting_that_declares_instance_ports(tmp_path: Path) -> None:
    with stage_for(tmp_path, "dynamic-discovery.sqlite3") as stage:
        token = stage.reader_token

        listed = stage.ok("list_nodes", {"query": "value.integer"}, token=token)
        described = stage.ok(
            "describe_node", {"operator_id": "value.integer"}, token=token
        )

    assert listed[0]["dynamic_ports_config_field"] == "ports"
    assert described["dynamic_ports_config_field"] == "ports"


def test_mcp_wires_a_reconfigured_instance_and_reports_mapped_ports(
    tmp_path: Path,
) -> None:
    with stage_for(tmp_path, "dynamic-canvas.sqlite3") as stage:
        token = stage.editor_token
        project = stage.ok("create_project", {"name": "Dynamic"}, token=token)
        address = {"project_id": project["id"]}
        artifact = stage.ok(
            "create_artifact",
            {"artifact_type": "scalar.text", "payload": {"value": "Kraków"}},
            token=token,
        )
        _ = stage.ok(
            "add_nodes",
            {
                **address,
                "nodes": [
                    {"id": "lookup", "operator_id": "value.integer"},
                    {
                        "id": "sink",
                        "operator_id": "value.integer",
                        "config": {"ports": {"inputs": [{**QUERY, "shape": "many"}]}},
                    },
                ],
            },
            token=token,
        )
        _ = stage.ok(
            "configure_node",
            {
                **address,
                "node_id": "lookup",
                "config": {"ports": {"inputs": [QUERY], "outputs": [RESULT]}},
            },
            token=token,
        )
        output = {"node": "lookup", "port": "result"}

        _ = stage.ok(
            "place_artifacts",
            {
                **address,
                "target": {"node": "lookup", "port": "query"},
                "artifacts": [
                    {
                        "artifact_id": artifact["artifact_id"],
                        "artifact_type": "scalar.text@1",
                        "content_hash": artifact["content_hash"],
                    }
                ],
                "as_sequence": True,
                "collection_mode": "map",
            },
            token=token,
        )
        _ = stage.ok(
            "connect",
            {**address, "source": output, "target": {"node": "sink", "port": "query"}},
            token=token,
        )
        _ = stage.ok("add_card", {**address, "follows": output}, token=token)
        _ = stage.ok("arrange_canvas", address, token=token)
        invalid = stage.tool(
            "configure_node",
            {**address, "node_id": "lookup", "config": {}, "unset": ["ports"]},
            token=token,
        )
        canvas = stage.ok("get_canvas", address, token=token)

    assert invalid["isError"] is True
    lookup, sink = canvas["nodes"]
    assert lookup["ports"]["inputs"][0]["name"] == "query"
    assert lookup["ports"]["outputs"][1]["shape"] == "many"
    assert sink["ports"]["inputs"][0]["shape"] == "many"
    assert canvas["placed_artifacts"][0]["collection_mode"] == "map"
    assert canvas["connections"][0]["from"] == "lookup.result"
    assert canvas["connections"][0]["to"] == "sink.query"
    assert canvas["cards"][0]["follows"] == "lookup.result"


def test_mcp_views_resolve_instance_ports_for_output_and_live_panes(
    tmp_path: Path,
) -> None:
    with stage_for(tmp_path, "dynamic-views.sqlite3") as stage:
        token = stage.editor_token
        project = stage.ok("create_project", {"name": "Views"}, token=token)
        address = {"project_id": project["id"]}
        _ = stage.ok(
            "add_nodes",
            {
                **address,
                "nodes": [
                    {
                        "id": "lookup",
                        "operator_id": "value.integer",
                        "config": {
                            "ports": {
                                "inputs": [{**QUERY, "required": False}],
                                "outputs": [RESULT],
                            }
                        },
                    }
                ],
            },
            token=token,
        )
        view = {
            "title": "Results",
            "panes": [
                {
                    "id": "tool",
                    "source": {
                        "kind": "live-tool",
                        "node_id": "lookup",
                        "output_port": "result",
                    },
                },
                {
                    "id": "preview",
                    "source": {"kind": "output", "node_id": "lookup", "port": "result"},
                },
            ],
            "layout": {
                "axis": "row",
                "ratio": 0.5,
                "first": "tool",
                "second": "preview",
            },
        }

        saved = stage.ok("save_view", {**address, "view": view}, token=token)
        described = stage.ok(
            "describe_view", {**address, "view_id": saved["view"]["id"]}, token=token
        )

    tool = described["tools"]["tool"]
    assert tool["problems"] == []
    assert tool["inputs"] == ["query?"]
    assert tool["outputs"] == ["value", "result"]


def test_mcp_configures_an_unrelated_node_with_a_disabled_return_edge(
    tmp_path: Path,
) -> None:
    with stage_for(tmp_path, "disabled-cycle.sqlite3") as stage:
        token = stage.editor_token
        project = stage.ok("create_project", {"name": "Disabled cycle"}, token=token)
        address = {"project_id": project["id"]}
        ports = {"inputs": [QUERY], "outputs": [RESULT]}
        _ = stage.ok(
            "add_nodes",
            {
                **address,
                "nodes": [
                    {
                        "id": "a",
                        "operator_id": "value.integer",
                        "config": {"ports": ports},
                    },
                    {
                        "id": "b",
                        "operator_id": "value.integer",
                        "config": {"ports": ports},
                    },
                    {"id": "other", "operator_id": "value.integer"},
                ],
            },
            token=token,
        )
        reverse = stage.ok(
            "connect",
            {
                **address,
                "source": {"node": "b", "port": "result"},
                "target": {"node": "a", "port": "query"},
            },
            token=token,
        )
        _ = stage.ok(
            "update_connection",
            {
                **address,
                "connection_id": reverse["connection_id"],
                "enabled": False,
            },
            token=token,
        )
        _ = stage.ok(
            "connect",
            {
                **address,
                "source": {"node": "a", "port": "result"},
                "target": {"node": "b", "port": "query"},
            },
            token=token,
        )

        changed = stage.ok(
            "configure_node",
            {
                **address,
                "node_id": "other",
                "config": {"ports": ports},
            },
            token=token,
        )
        canvas = stage.ok("get_canvas", address, token=token)

    assert changed["changed"] is True
    assert canvas["nodes"][2]["config"]["ports"] == ports
    assert [
        (edge["from"], edge["to"], edge.get("enabled", True))
        for edge in canvas["connections"]
    ] == [("b.result", "a.query", False), ("a.result", "b.query", True)]
