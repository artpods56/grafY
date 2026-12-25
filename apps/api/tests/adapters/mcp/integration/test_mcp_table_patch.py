"""MCP table patching and diffs end to end through the real REST routes."""

from collections.abc import Iterator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast
from uuid import UUID

import pytest
from grafy_api.features.auth.contracts import CSRF_COOKIE, SESSION_COOKIE
from grafy_client import wire
from grafy_testkit.api.mcp import Stage, stage_for
from grafy_testkit.api.sdk import TestSDK

TABLE_TOOLS = {"patch_table", "diff_table"}


def error_text(result: dict[str, Any]) -> str:
    assert result.get("isError") is True, result
    return " ".join(
        block["text"]
        for block in cast(list[dict[str, Any]], result["content"])
        if block["type"] == "text"
    )


@dataclass(frozen=True)
class TableStage:
    stage: Stage
    base_id: UUID
    base_hash: str

    def content(self, artifact_id: UUID) -> dict[str, Any]:
        response = self.stage.client.get(
            f"/v1/workspaces/{self.stage.workspace.id}/artifacts/{artifact_id}/content",
            headers={"Authorization": f"Bearer {self.stage.reader_token}"},
        )
        assert response.status_code == 200, response.text
        return cast(dict[str, Any], response.json())


@pytest.fixture
def table(tmp_path: Path) -> Iterator[TableStage]:
    with stage_for(tmp_path, "mcp-table-patch.sqlite3") as stage:
        created = stage.ok(
            "create_artifact",
            {
                "artifact_type": "table.data",
                "payload": {
                    "columns": [
                        {"id": "name", "title": "Name", "value_type": "text"},
                        {"id": "n", "title": "N", "value_type": "integer"},
                    ],
                    "rows": [
                        {"name": "a", "n": 1},
                        {"name": "b", "n": 2},
                        {"name": "c", "n": 3},
                    ],
                },
            },
            token=stage.editor_token,
        )
        yield TableStage(
            stage=stage,
            base_id=UUID(created["artifact_id"]),
            base_hash=cast(str, created["content_hash"]),
        )


def test_table_tools_are_registered_with_expected_schema_and_hints(
    table: TableStage,
) -> None:
    listed = table.stage.rpc("tools/list", {}, token=table.stage.reader_token)
    tools = {tool["name"]: tool for tool in listed.json()["result"]["tools"]}

    assert TABLE_TOOLS <= tools.keys()
    assert tools["patch_table"]["annotations"]["readOnlyHint"] is False
    assert tools["patch_table"]["annotations"]["destructiveHint"] is False
    assert tools["diff_table"]["annotations"]["readOnlyHint"] is True

    schema = tools["patch_table"]["inputSchema"]
    definitions = schema.get("$defs", {})

    def resolved(node: dict[str, Any]) -> dict[str, Any]:
        while "$ref" in node:
            node = definitions[node["$ref"].rpartition("/")[2]]
        return node

    union = resolved(schema["properties"]["ops"]["items"])
    shapes = [resolved(shape) for shape in union["oneOf"]]
    assert [shape["properties"]["op"]["const"] for shape in shapes] == [
        "set_cell",
        "update_row",
        "add_row",
        "delete_row",
        "add_column",
        "rename_column",
        "delete_column",
    ]
    assert all(shape["additionalProperties"] is False for shape in shapes)


def test_patch_round_trip_preserves_null_and_applies_row_and_column_ops(
    table: TableStage,
) -> None:
    result = table.stage.tool(
        "patch_table",
        {
            "artifact_id": str(table.base_id),
            "ops": [
                {
                    "op": "set_cell",
                    "row_index": 0,
                    "column": "name",
                    "value": None,
                },
                {
                    "op": "add_column",
                    "name": "extra",
                    "type": "text",
                    "default": "x",
                },
                {
                    "op": "rename_column",
                    "old_name": "n",
                    "new_name": "count",
                    "new_title": "Count",
                },
                {"op": "delete_row", "row_index": 2, "reason": "duplicate"},
            ],
            "expected_content_hash": table.base_hash,
            "note": "Checked against the source",
            "title": "Patched table",
        },
        token=table.stage.editor_token,
    )

    assert not result.get("isError"), result
    receipt = cast(dict[str, Any], result["structuredContent"])
    assert receipt["derived_from_artifact_id"] == str(table.base_id)
    assert receipt["artifact_id"] != str(table.base_id)
    assert receipt["row_count"] == 2
    assert receipt["column_count"] == 3
    assert receipt["modified_row_indices"] == [0]
    assert receipt["deleted_base_row_indices"] == [2]
    assert receipt["column_renames"] == {"n": "count"}
    assert receipt["added_columns"] == ["extra"]
    assert receipt["op_counts"] == {
        "set_cell": 1,
        "add_column": 1,
        "rename_column": 1,
        "delete_row": 1,
    }

    saved = table.content(UUID(receipt["artifact_id"]))
    assert [column["id"] for column in saved["columns"]] == [
        "name",
        "count",
        "extra",
    ]
    assert saved["rows"] == [
        {"name": None, "count": 1, "extra": "x"},
        {"name": "b", "count": 2, "extra": "x"},
    ]


def test_patch_accepts_an_explicit_null_column_default(table: TableStage) -> None:
    result = table.stage.tool(
        "patch_table",
        {
            "artifact_id": str(table.base_id),
            "ops": [
                {
                    "op": "add_column",
                    "name": "extra",
                    "type": "text",
                    "default": None,
                }
            ],
        },
        token=table.stage.editor_token,
    )

    assert not result.get("isError"), result
    receipt = cast(dict[str, Any], result["structuredContent"])
    saved = table.content(UUID(receipt["artifact_id"]))
    assert saved["columns"][-1]["id"] == "extra"
    assert [row["extra"] for row in saved["rows"]] == [None, None, None]


def test_diff_supports_parent_origin_and_explicit_against_for_a_reader(
    table: TableStage,
) -> None:
    first_result = table.stage.tool(
        "patch_table",
        {
            "artifact_id": str(table.base_id),
            "ops": [{"op": "delete_row", "row_index": 0, "reason": "duplicate"}],
        },
        token=table.stage.editor_token,
    )
    assert not first_result.get("isError"), first_result
    first_id = UUID(
        cast(dict[str, Any], first_result["structuredContent"])["artifact_id"]
    )

    second_result = table.stage.tool(
        "patch_table",
        {
            "artifact_id": str(first_id),
            "ops": [
                {
                    "op": "set_cell",
                    "row_index": 0,
                    "column": "name",
                    "value": "B2",
                }
            ],
        },
        token=table.stage.editor_token,
    )
    assert not second_result.get("isError"), second_result
    second_id = UUID(
        cast(dict[str, Any], second_result["structuredContent"])["artifact_id"]
    )

    parent_result = table.stage.tool(
        "diff_table",
        {"artifact_id": str(second_id)},
        token=table.stage.reader_token,
    )
    assert not parent_result.get("isError"), parent_result
    parent = cast(dict[str, Any], parent_result["structuredContent"])
    assert parent["base_artifact_id"] == str(first_id)
    assert parent["target_artifact_id"] == str(second_id)
    assert parent["method"] == "patch_metadata"

    origin_result = table.stage.tool(
        "diff_table",
        {"artifact_id": str(second_id), "baseline": "origin"},
        token=table.stage.reader_token,
    )
    assert not origin_result.get("isError"), origin_result
    origin = cast(dict[str, Any], origin_result["structuredContent"])
    assert origin["base_artifact_id"] == str(table.base_id)
    assert origin["deleted_rows"][0]["reason"] == "duplicate"

    explicit_result = table.stage.tool(
        "diff_table",
        {"artifact_id": str(second_id), "against": str(table.base_id)},
        token=table.stage.reader_token,
    )
    assert not explicit_result.get("isError"), explicit_result
    explicit = cast(dict[str, Any], explicit_result["structuredContent"])
    assert explicit["base_artifact_id"] == str(table.base_id)
    assert explicit["target_artifact_id"] == str(second_id)


def test_read_only_token_cannot_patch_but_can_diff(table: TableStage) -> None:
    patched = table.stage.tool(
        "patch_table",
        {
            "artifact_id": str(table.base_id),
            "ops": [{"op": "delete_row", "row_index": 0}],
        },
        token=table.stage.reader_token,
    )
    assert "403" in error_text(patched)

    patched_result = table.stage.tool(
        "patch_table",
        {
            "artifact_id": str(table.base_id),
            "ops": [{"op": "delete_row", "row_index": 0}],
        },
        token=table.stage.editor_token,
    )
    assert not patched_result.get("isError"), patched_result
    artifact_id = cast(dict[str, Any], patched_result["structuredContent"])[
        "artifact_id"
    ]
    diffed = table.stage.tool(
        "diff_table",
        {"artifact_id": artifact_id},
        token=table.stage.reader_token,
    )
    assert not diffed.get("isError"), diffed


def test_diff_requires_view_artifacts(table: TableStage) -> None:
    result = table.stage.tool(
        "diff_table",
        {
            "artifact_id": str(table.base_id),
            "against": str(table.base_id),
        },
        token=table.stage.blind_token,
    )

    assert "403" in error_text(result)


def test_patch_requires_view_artifacts(table: TableStage) -> None:
    stage = table.stage
    api = TestSDK(stage.client)
    api.raw.cookies.set(SESSION_COOKIE, stage.session_cookie)
    api.raw.cookies.set(CSRF_COOKIE, stage.csrf_value)
    try:
        issued = api.workspaces.create_personal_access_token(
            workspace_id=stage.workspace.id,
            headers={
                "Origin": "http://testserver",
                "X-CSRF-Token": stage.csrf_value,
            },
            body=wire.PersonalAccessTokenCreateRequest(
                label="edit without artifacts",
                scopes=["view_project", "edit_project"],
                expires_at=datetime.now(UTC) + timedelta(hours=1),
            ),
        ).data
    finally:
        api.raw.cookies.clear()

    result = stage.tool(
        "patch_table",
        {
            "artifact_id": str(table.base_id),
            "ops": [{"op": "delete_row", "row_index": 0}],
        },
        token=issued.token,
    )

    assert "403" in error_text(result)


@pytest.mark.parametrize(
    ("arguments", "fragments"),
    [
        pytest.param(
            {"ops": [{"op": "rotate", "row_index": 0}]},
            ["ops.0", "rotate", "set_cell"],
            id="unknown-op",
        ),
        pytest.param(
            {"ops": [{"op": "set_cell", "row_index": 0, "column": "name"}]},
            ["ops.0.set_cell.value", "Field required"],
            id="missing-value",
        ),
        pytest.param(
            {"ops": [{"op": "delete_row", "row_index": 0, "extra": True}]},
            ["ops.0.delete_row", "Extra inputs are not permitted"],
            id="unknown-op-key",
        ),
    ],
)
def test_a_malformed_patch_says_what_is_wrong(
    table: TableStage, arguments: dict[str, Any], fragments: list[str]
) -> None:
    result = table.stage.tool(
        "patch_table",
        {"artifact_id": str(table.base_id), **arguments},
        token=table.stage.editor_token,
    )

    message = error_text(result)
    for fragment in fragments:
        assert fragment in message


def test_a_server_side_validation_error_is_not_masked(table: TableStage) -> None:
    result = table.stage.tool(
        "patch_table",
        {
            "artifact_id": str(table.base_id),
            "ops": [
                {"op": "delete_row", "row_index": 0},
                {
                    "op": "set_cell",
                    "row_index": 0,
                    "column": "name",
                    "value": "conflict",
                },
            ],
        },
        token=table.stage.editor_token,
    )

    message = error_text(result)
    assert "422" in message
    assert "ops[1] (set_cell) conflicts with ops[0] (delete_row) on row 0" in message
