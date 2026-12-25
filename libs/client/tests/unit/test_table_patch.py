"""The hand-written table patch, diff and row-query SDK methods."""

import json
from typing import Any
from urllib.parse import parse_qs
from uuid import UUID

import httpx
import pytest
from grafy_client import GrafyClient, wire
from grafy_testkit.http.transport import FakeTransport

WORKSPACE_ID = UUID("11111111-1111-4111-8111-111111111111")
ARTIFACT_ID = UUID("66666666-6666-4666-8666-666666666666")
PATCHED_ARTIFACT_ID = UUID("77777777-7777-4777-8777-777777777777")

TABLE_PATCH_RECEIPT = {
    "artifact_id": str(PATCHED_ARTIFACT_ID),
    "artifact_type": "table.data",
    "content_hash": "b" * 64,
    "derived_from_artifact_id": str(ARTIFACT_ID),
    "row_count": 2,
    "column_count": 1,
    "op_counts": {"set_cell": 1},
    "row_index_map": [{"base_start": 0, "target_start": 0, "count": 2}],
    "added_row_indices": [],
    "modified_row_indices": [0],
    "deleted_base_row_indices": [],
    "column_renames": {},
    "added_columns": [],
    "deleted_columns": [],
    "created_at": "2026-11-26T04:00:00Z",
}

TABLE_DIFF: dict[str, Any] = {
    "base_artifact_id": str(ARTIFACT_ID),
    "target_artifact_id": str(PATCHED_ARTIFACT_ID),
    "method": "patch_metadata",
    "summary": {
        "base_rows": 2,
        "target_rows": 2,
        "added_rows": 0,
        "deleted_rows": 0,
        "modified_rows": 1,
        "modified_cells": 1,
        "unchanged_rows": 1,
    },
    "columns": {"added": [], "removed": [], "renamed": [], "retyped": []},
    "added_rows": [],
    "deleted_rows": [],
    "modified_cells": [],
    "truncated": False,
}

TABLE_PAGE = {
    "columns": [{"id": "name", "title": "Name", "value_type": "text"}],
    "rows": [{"name": {"display": "Nowa", "truncated": False}}],
    "row_indices": [3],
    "highlighted_row_indices": [],
    "offset": 0,
    "limit": 50,
    "total_rows": 1,
    "column_offset": 0,
    "column_limit": 25,
    "total_columns": 1,
}


@pytest.mark.asyncio
async def test_patch_table_preserves_an_explicit_null_cell(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(httpx.Response(201, json=TABLE_PATCH_RECEIPT))

    result = await client.artifacts.patch_table(
        WORKSPACE_ID,
        ARTIFACT_ID,
        wire.PatchTableRequest(
            ops=[
                wire.SetTableCellOp(
                    op="set_cell", row_index=0, column="name", value=None
                )
            ]
        ),
    )

    (request,) = transport.calls
    assert request.method == "POST"
    assert request.url.path == (
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{ARTIFACT_ID}/table/patch"
    )
    assert json.loads(request.content) == {
        "ops": [{"op": "set_cell", "row_index": 0, "column": "name", "value": None}]
    }
    assert result.artifact_id == PATCHED_ARTIFACT_ID
    assert result.derived_from_artifact_id == ARTIFACT_ID


@pytest.mark.asyncio
async def test_patch_table_preserves_an_explicit_null_column_default(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(httpx.Response(201, json=TABLE_PATCH_RECEIPT))

    result = await client.artifacts.patch_table(
        WORKSPACE_ID,
        ARTIFACT_ID,
        wire.PatchTableRequest(
            ops=[wire.AddTableColumnOp(op="add_column", name="extra", default=None)]
        ),
    )

    (request,) = transport.calls
    assert json.loads(request.content) == {
        "ops": [{"op": "add_column", "name": "extra", "default": None}]
    }
    assert result.artifact_id == PATCHED_ARTIFACT_ID


@pytest.mark.asyncio
async def test_patch_table_omits_unset_optional_fields(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(httpx.Response(201, json=TABLE_PATCH_RECEIPT))

    await client.artifacts.patch_table(
        WORKSPACE_ID,
        ARTIFACT_ID,
        wire.PatchTableRequest(
            ops=[wire.DeleteTableRowOp(op="delete_row", row_index=1)]
        ),
    )

    (request,) = transport.calls
    assert json.loads(request.content) == {
        "ops": [{"op": "delete_row", "row_index": 1}]
    }


@pytest.mark.asyncio
async def test_diff_table_sends_the_default_parent_baseline_and_limit(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(httpx.Response(200, json=TABLE_DIFF))

    result = await client.artifacts.diff_table(WORKSPACE_ID, ARTIFACT_ID)

    (request,) = transport.calls
    assert request.method == "GET"
    assert request.url.path == (
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{ARTIFACT_ID}/table/diff"
    )
    assert parse_qs(request.url.query.decode()) == {
        "baseline": ["parent"],
        "limit": ["500"],
    }
    assert result.method == "patch_metadata"
    assert result.summary.modified_cells == 1


@pytest.mark.asyncio
async def test_diff_table_sends_against_baseline_and_limit(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(httpx.Response(200, json=TABLE_DIFF))

    await client.artifacts.diff_table(
        WORKSPACE_ID,
        ARTIFACT_ID,
        against=PATCHED_ARTIFACT_ID,
        baseline="origin",
        limit=200,
    )

    (request,) = transport.calls
    assert parse_qs(request.url.query.decode()) == {
        "against": [str(PATCHED_ARTIFACT_ID)],
        "baseline": ["origin"],
        "limit": ["200"],
    }


@pytest.mark.asyncio
async def test_table_query_forwards_row_indices(
    client: GrafyClient, transport: FakeTransport
) -> None:
    transport.replies.append(httpx.Response(200, json=TABLE_PAGE))

    result = await client.artifacts.table_query(
        WORKSPACE_ID, ARTIFACT_ID, row_indices=(3, 1)
    )

    (request,) = transport.calls
    assert request.method == "POST"
    assert request.url.path == (
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{ARTIFACT_ID}/table/query"
    )
    assert json.loads(request.content) == {
        "filter_groups": [],
        "highlight_groups": [],
        "filter_row_indices": [3, 1],
        "offset": 0,
        "limit": 50,
        "column_offset": 0,
        "column_limit": 25,
        "column_ids": None,
        "max_cell_characters": 256,
    }
    assert result.row_indices == (3,)
