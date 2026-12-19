"""MCP review tools propose, list and hand back through the REST routes (#503)."""

from pathlib import Path
from typing import Any, cast

from grafy_testkit.api.mcp import Stage, stage_for
from pydantic import JsonValue


def _error(result: dict[str, Any]) -> str:
    assert result.get("isError"), result
    return cast(str, result["content"][0]["text"])


def _places(count: int) -> dict[str, Any]:
    rows = [
        {
            "seat_id": f"p{index:02d}",
            "name": f"Settlement {index:02d}",
            "longitude": 19.0 + index / 100,
            "latitude": 50.0 + index / 100,
        }
        for index in range(1, count)
    ]
    rows.append(
        {
            "seat_id": "osada/50",
            "name": "Osada 50",
            "longitude": 21.0,
            "latitude": 52.0,
        }
    )
    return {
        "columns": [
            {"id": "seat_id", "title": "Seat", "value_type": "text"},
            {"id": "name", "title": "Place", "value_type": "text"},
            {"id": "longitude", "title": "Longitude", "value_type": "number"},
            {"id": "latitude", "title": "Latitude", "value_type": "number"},
        ],
        "rows": rows,
    }


def _wire_review(
    stage: Stage, project_id: str, table: dict[str, Any], token: str
) -> None:
    graph = {"project_id": project_id, "graph_id": "main"}
    stage.ok(
        "add_nodes",
        {
            **graph,
            "nodes": [
                {
                    "id": "review",
                    "operator_id": "table.apply_decisions",
                    "config": {
                        "key_column": "seat_id",
                        "label_column": "name",
                        "lon_column": "longitude",
                        "lat_column": "latitude",
                    },
                }
            ],
        },
        token=token,
    )
    stage.ok(
        "apply_project_commands",
        {
            "project_id": project_id,
            "commands": [
                {
                    "kind": "in_graph",
                    "graph_id": "main",
                    "command": {
                        "kind": "add_origin",
                        "origin": {
                            "id": "items-review",
                            "to_node": "review",
                            "to_port": "items",
                            "value": {
                                "artifact_id": table["artifact_id"],
                                "artifact_type": "table.data",
                                "schema_version": 1,
                                "content_hash": table["content_hash"],
                            },
                        },
                    },
                }
            ],
        },
        token=token,
    )


def test_mcp_review_proposals_list_and_handback(tmp_path: Path) -> None:
    with stage_for(tmp_path, "mcp-reviews.sqlite3") as stage:
        token = stage.editor_token
        project_id = stage.ok(
            "create_project", {"name": "Review proposals"}, token=token
        )["id"]
        table = stage.ok(
            "create_artifact",
            {"artifact_type": "table.data", "payload": _places(50)},
            token=token,
        )
        _wire_review(stage, project_id, table, token)
        address = {
            "project_id": project_id,
            "graph_id": "main",
            "node_id": "review",
        }

        empty = stage.ok("list_review_decisions", address, token=token)
        assert empty["counts"]["total"] == 50
        assert empty["counts"]["pending"] == 50
        assert empty["decisions"] == []

        denied = stage.tool(
            "propose_review_decisions",
            {
                **address,
                "proposals": [{"record_key": "p01", "note": "no"}],
            },
            token=stage.reader_token,
        )
        assert "403" in _error(denied)

        proposals: list[dict[str, JsonValue]] = [
            {
                "record_key": f"p{index:02d}",
                "note": f"reading {index}",
                "evidence": {
                    "summary": f"OCR reads Settlement {index:02d}",
                    "confidence": 0.86,
                    "sources": [
                        {
                            "kind": "table_row",
                            "label": f"row {index}",
                            "row_index": index - 1,
                        }
                    ],
                },
            }
            for index in range(1, 50)
        ]
        proposals.append(
            {
                "record_key": "osada/50",
                "note": "slash key",
                "inspection_context": {
                    "graph_id": "main",
                    "view_id": "source",
                    "panes": [
                        {
                            "pane_id": "scan",
                            "viewport": {
                                "kind": "image",
                                "page": 0,
                                "x": 0,
                                "y": 0,
                                "width": 0.2,
                                "height": 0.1,
                            },
                        }
                    ],
                },
                "evidence": {
                    "summary": "OCR reads Osada 50",
                    "confidence": 0.4,
                    "sources": [],
                },
            }
        )
        filed = stage.ok(
            "propose_review_decisions",
            {**address, "proposals": proposals},
            token=token,
        )
        assert filed["counts"]["proposed"] == 50
        assert filed["counts"]["pending"] == 0
        assert "osada/50" in filed["proposed_keys"]

        listed = stage.ok(
            "list_review_decisions",
            {**address, "record_key": "p01"},
            token=stage.reader_token,
        )
        assert listed["counts"]["total"] == 50
        assert len(listed["decisions"]) == 1
        first = listed["decisions"][0]
        assert first["decision_status"] == "proposed"
        assert first["evidence"]["summary"] == "OCR reads Settlement 01"
        assert first["evidence"]["confidence"] == 0.86
        assert first["based_on_hash"]

        snapshot = stage.ok(
            "list_review_decisions",
            {**address, "record_key": "osada/50"},
            token=stage.reader_token,
        )["decisions"][0]["inspection_context"]
        assert snapshot["panes"][0]["viewport"]["width"] == 0.2

        handed = stage.ok(
            "handback_review_decision",
            {**address, "record_key": "osada/50", "note": "scan is unreadable"},
            token=token,
        )
        assert handed["decision"]["decision_status"] == "handback"
        assert handed["decision"]["decision_note"] == "scan is unreadable"
        assert handed["decision"]["evidence"]["summary"] == "OCR reads Osada 50"

        again = stage.ok(
            "propose_review_decisions",
            {
                **address,
                "proposals": [
                    {
                        "record_key": "osada/50",
                        "note": "second pass",
                        "evidence": {
                            "summary": "second reading",
                            "confidence": 0.7,
                            "sources": [],
                        },
                    }
                ],
            },
            token=token,
        )
        assert again["counts"]["proposed"] == 50
        assert again["counts"]["handback"] == 0

        blocked = stage.tool(
            "handback_review_decision",
            {**address, "record_key": "p02", "note": "reader"},
            token=stage.reader_token,
        )
        assert "403" in _error(blocked)
