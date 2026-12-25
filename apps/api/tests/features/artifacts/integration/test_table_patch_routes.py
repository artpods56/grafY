"""Table patch and diff routes with real sessions and personal access tokens."""

from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Literal, cast
from uuid import UUID

import httpx
import pytest
from grafy_api.bootstrap.resources import get_resources
from grafy_api.features.artifacts.tables import patch_service
from grafy_api.features.auth.contracts import CSRF_COOKIE, SESSION_COOKIE
from grafy_client import ApiResponse, wire
from grafy_client.errors import error_body
from grafy_core.artifacts import ArtifactObject
from grafy_core.contracts.table import Table, TableColumn, TableValueType
from grafy_testkit.api.mcp import Stage, stage_for
from grafy_testkit.api.sdk import TestSDK
from pydantic import JsonValue


@dataclass(frozen=True)
class TablePatchStage:
    stage: Stage
    api: TestSDK
    base_id: UUID
    base_hash: str

    def post(
        self,
        body: Mapping[str, object],
        *,
        token: str | None = None,
        artifact_id: UUID | None = None,
        workspace_id: UUID | None = None,
    ) -> httpx.Response:
        headers = {"Authorization": f"Bearer {token}"}
        if token is None:
            headers = {
                "Origin": "http://testserver",
                "X-CSRF-Token": self.stage.csrf_value,
            }
            self.api.raw.cookies.set(SESSION_COOKIE, self.stage.session_cookie)
            self.api.raw.cookies.set(CSRF_COOKIE, self.stage.csrf_value)
        try:
            return self.api.raw.post(
                f"/v1/workspaces/{workspace_id or self.stage.workspace.id}"
                f"/artifacts/{artifact_id or self.base_id}/table/patch",
                json=dict(body),
                headers=headers,
            )
        finally:
            self.api.raw.cookies.clear()

    def patch(
        self,
        body: wire.PatchTableRequest,
        *,
        token: str | None = None,
        artifact_id: UUID | None = None,
    ) -> ApiResponse[wire.TablePatchReceipt]:
        headers = {"Authorization": f"Bearer {token}"}
        if token is None:
            headers = {
                "Origin": "http://testserver",
                "X-CSRF-Token": self.stage.csrf_value,
            }
            self.api.raw.cookies.set(SESSION_COOKIE, self.stage.session_cookie)
            self.api.raw.cookies.set(CSRF_COOKIE, self.stage.csrf_value)
        try:
            return self.api.artifacts.patch_table(
                workspace_id=self.stage.workspace.id,
                artifact_id=artifact_id or self.base_id,
                body=body,
                headers=headers,
            )
        finally:
            self.api.raw.cookies.clear()

    def diff(
        self,
        artifact_id: UUID,
        *,
        token: str,
        against: UUID | None = None,
        baseline: Literal["parent", "origin"] | None = None,
        limit: int | None = None,
    ) -> ApiResponse[wire.TableDiffResponse]:
        return self.api.artifacts.diff_table(
            workspace_id=self.stage.workspace.id,
            artifact_id=artifact_id,
            against=against,
            baseline=baseline,
            limit=limit,
            headers={"Authorization": f"Bearer {token}"},
        )

    def get(
        self,
        artifact_id: UUID,
        suffix: str,
        *,
        token: str | None = None,
        workspace_id: UUID | None = None,
    ) -> httpx.Response:
        headers = {"Authorization": f"Bearer {token}"}
        if token is None:
            headers = {
                "Origin": "http://testserver",
                "X-CSRF-Token": self.stage.csrf_value,
            }
            self.api.raw.cookies.set(SESSION_COOKIE, self.stage.session_cookie)
            self.api.raw.cookies.set(CSRF_COOKIE, self.stage.csrf_value)
        try:
            return self.api.raw.get(
                f"/v1/workspaces/{workspace_id or self.stage.workspace.id}"
                f"/artifacts/{artifact_id}{suffix}",
                headers=headers,
            )
        finally:
            self.api.raw.cookies.clear()

    def stored(self, artifact_id: UUID) -> ArtifactObject:
        portal = self.stage.client.portal
        assert portal is not None
        content = get_resources(self.stage.client.app).workbench.artifact_content  # pyright: ignore[reportArgumentType]
        artifact = portal.call(content.get, self.stage.workspace.id, artifact_id)
        assert artifact is not None
        return artifact


@pytest.fixture
def table_patch(tmp_path: Path) -> Iterator[TablePatchStage]:
    with stage_for(tmp_path, "table-patch.sqlite3") as stage:
        api = TestSDK(stage.client)
        table = Table(
            columns=[
                TableColumn(id="name", title="Name", value_type=TableValueType.TEXT),
                TableColumn(id="n", title="N", value_type=TableValueType.INTEGER),
            ],
            rows=[
                {"name": "a", "n": 1},
                {"name": "b", "n": 2},
                {"name": "c", "n": 3},
            ],
        )
        created = api.artifacts.create_artifact(
            workspace_id=stage.workspace.id,
            headers={"Authorization": f"Bearer {stage.editor_token}"},
            body=wire.CreateArtifactRequest(
                artifact_type="table.data",
                payload=cast(dict[str, JsonValue], table.model_dump(mode="json")),
            ),
        ).data
        assert created.content_hash is not None
        yield TablePatchStage(
            stage=stage,
            api=api,
            base_id=created.artifact_id,
            base_hash=created.content_hash,
        )


def test_agent_patch_stores_lineage_and_compact_metadata(
    table_patch: TablePatchStage,
) -> None:
    request = wire.PatchTableRequest(
        expected_content_hash=table_patch.base_hash,
        ops=[
            wire.SetTableCellOp(op="set_cell", row_index=0, column="n", value=10),
            wire.UpdateTableRowOp(op="update_row", row_index=1, values={"name": "B2"}),
            wire.AddTableRowOp(
                op="add_row",
                insert_at=1,
                values={"name": "new", "n": 5},
            ),
            wire.DeleteTableRowOp(op="delete_row", row_index=2, reason="duplicate"),
            wire.RenameTableColumnOp(
                op="rename_column", old_name="n", new_name="count"
            ),
            wire.AddTableColumnOp(
                op="add_column", name="extra", type="text", default="x"
            ),
        ],
        note="checked",
        title="Patched table",
    )

    result = table_patch.patch(request, token=table_patch.stage.editor_token)

    assert result.status_code == 201, result.text
    receipt = result.data
    assert receipt.derived_from_artifact_id == table_patch.base_id
    assert receipt.row_count == 3
    assert receipt.column_count == 3
    assert receipt.added_row_indices == [1]
    assert receipt.modified_row_indices == [0, 2]
    assert receipt.deleted_base_row_indices == [2]
    assert receipt.column_renames == {"n": "count"}
    assert receipt.added_columns == ["extra"]
    assert result.response.json()["created_at"].endswith("Z")
    created = table_patch.stored(receipt.artifact_id)
    assert created.metadata["authored_by"] == "agent"
    assert created.metadata["derived_from_artifact_id"] == str(table_patch.base_id)
    assert created.metadata["title"] == "Patched table"
    assert created.metadata["table_patch"] == {
        "base_artifact_id": str(table_patch.base_id),
        "op_counts": {
            "set_cell": 1,
            "update_row": 1,
            "add_row": 1,
            "delete_row": 1,
            "rename_column": 1,
            "add_column": 1,
        },
        "row_index_map": result.response.json()["row_index_map"],
        "added_row_indices": [1],
        "modified_row_indices": [0, 2],
        "deleted_base_row_indices": [2],
        "delete_reasons": {"2": "duplicate"},
        "column_renames": {"n": "count"},
        "added_columns": ["extra"],
        "deleted_columns": [],
        "note": "checked",
    }


def test_browser_patch_is_authored_by_the_user(
    table_patch: TablePatchStage,
) -> None:
    request = wire.PatchTableRequest(
        ops=[wire.SetTableCellOp(op="set_cell", row_index=0, column="name", value="A")]
    )

    result = table_patch.patch(request)

    assert result.status_code == 201, result.text
    created = table_patch.stored(result.data.artifact_id)
    assert created.metadata["authored_by"] == "user"


def test_patch_requires_edit_project(
    table_patch: TablePatchStage,
) -> None:
    response = table_patch.post(
        {"ops": [{"op": "delete_row", "row_index": 0}]},
        token=table_patch.stage.reader_token,
    )

    assert response.status_code == 403


def test_patch_requires_view_artifacts(table_patch: TablePatchStage) -> None:
    stage = table_patch.stage
    table_patch.api.raw.cookies.set(SESSION_COOKIE, stage.session_cookie)
    table_patch.api.raw.cookies.set(CSRF_COOKIE, stage.csrf_value)
    try:
        issued = table_patch.api.workspaces.create_personal_access_token(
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
        table_patch.api.raw.cookies.clear()
    response = table_patch.post(
        {"ops": [{"op": "delete_row", "row_index": 0}]},
        token=issued.token,
    )

    assert response.status_code == 403


def test_patch_hides_artifacts_from_another_workspace(
    table_patch: TablePatchStage,
) -> None:
    response = table_patch.post(
        {"ops": [{"op": "delete_row", "row_index": 0}]},
        workspace_id=table_patch.stage.other_workspace.id,
    )

    assert response.status_code == 404
    assert error_body(response).code == "resource.not_found"


def test_stale_hash_is_a_table_content_conflict(
    table_patch: TablePatchStage,
) -> None:
    response = table_patch.post(
        {
            "expected_content_hash": "0" * 64,
            "ops": [{"op": "delete_row", "row_index": 0}],
        },
        token=table_patch.stage.editor_token,
    )

    assert response.status_code == 409
    assert error_body(response).code == "artifact.table_content_conflict"
    assert error_body(response).detail == "read the table again and retry"


def test_invalid_patch_relays_the_operation_conflict(
    table_patch: TablePatchStage,
) -> None:
    response = table_patch.post(
        {
            "ops": [
                {"op": "delete_row", "row_index": 0},
                {"op": "set_cell", "row_index": 0, "column": "n", "value": 4},
            ]
        },
        token=table_patch.stage.editor_token,
    )

    assert response.status_code == 422
    error = error_body(response)
    assert error.code == "artifact.invalid_table_patch"
    assert (
        "ops[1] (set_cell) conflicts with ops[0] (delete_row) on row 0" in error.detail
    )


def test_patch_base_byte_limit_is_enforced(
    table_patch: TablePatchStage, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(patch_service, "MAX_BASE_TABLE_BYTES", 1)

    response = table_patch.post(
        {"ops": [{"op": "delete_row", "row_index": 0}]},
        token=table_patch.stage.editor_token,
    )

    assert response.status_code == 413
    assert error_body(response).code == "artifact.table_patch_limit_exceeded"


def test_patch_result_byte_limit_is_enforced(
    table_patch: TablePatchStage, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(patch_service, "MAX_PATCHED_TABLE_BYTES", 1)

    response = table_patch.post(
        {"ops": [{"op": "delete_row", "row_index": 0}]},
        token=table_patch.stage.editor_token,
    )

    assert response.status_code == 413
    assert error_body(response).code == "artifact.table_patch_limit_exceeded"
    assert "bytes" in error_body(response).detail


def test_parent_and_origin_diff_use_composed_metadata(
    table_patch: TablePatchStage,
) -> None:
    first_request = wire.PatchTableRequest(
        ops=[wire.DeleteTableRowOp(op="delete_row", row_index=0, reason="duplicate")]
    )
    first_result = table_patch.patch(
        first_request, token=table_patch.stage.editor_token
    )
    assert first_result.status_code == 201, first_result.text
    first = first_result.data.artifact_id
    second_request = wire.PatchTableRequest(
        ops=[wire.SetTableCellOp(op="set_cell", row_index=0, column="name", value="B2")]
    )
    second_result = table_patch.patch(
        second_request,
        token=table_patch.stage.editor_token,
        artifact_id=first,
    )
    assert second_result.status_code == 201, second_result.text
    second = second_result.data.artifact_id

    parent = table_patch.diff(second, token=table_patch.stage.reader_token)

    assert parent.status_code == 200, parent.text
    assert parent.data.method == "patch_metadata"
    assert parent.data.base_artifact_id == first

    origin = table_patch.diff(
        second, token=table_patch.stage.reader_token, baseline="origin"
    )

    assert origin.status_code == 200, origin.text
    assert origin.data.method == "patch_metadata"
    assert origin.data.base_artifact_id == table_patch.base_id
    assert origin.data.deleted_rows[0].reason == "duplicate"

    explicit_origin = table_patch.diff(
        second,
        token=table_patch.stage.reader_token,
        against=table_patch.base_id,
    )

    assert explicit_origin.status_code == 200, explicit_origin.text
    assert explicit_origin.data.method == "patch_metadata"
    assert explicit_origin.data.base_artifact_id == table_patch.base_id


def test_explicit_diff_uses_composed_metadata(
    table_patch: TablePatchStage,
) -> None:
    request = wire.PatchTableRequest(
        ops=[wire.SetTableCellOp(op="set_cell", row_index=0, column="name", value="A2")]
    )
    patched_result = table_patch.patch(request, token=table_patch.stage.editor_token)
    assert patched_result.status_code == 201, patched_result.text
    patched = patched_result.data.artifact_id

    explicit = table_patch.diff(
        patched,
        token=table_patch.stage.reader_token,
        against=table_patch.base_id,
    )

    assert explicit.status_code == 200, explicit.text
    assert explicit.data.base_artifact_id == table_patch.base_id


def test_diff_rejects_against_combined_with_origin(
    table_patch: TablePatchStage,
) -> None:
    invalid = table_patch.get(
        table_patch.base_id,
        f"/table/diff?against={table_patch.base_id}&baseline=origin",
        token=table_patch.stage.reader_token,
    )

    assert invalid.status_code == 422
    assert error_body(invalid).code == "artifact.invalid_table_patch"


def test_diff_requires_view_artifacts(table_patch: TablePatchStage) -> None:
    response = table_patch.get(
        table_patch.base_id,
        f"/table/diff?against={table_patch.base_id}",
        token=table_patch.stage.blind_token,
    )

    assert response.status_code == 403


def test_diff_truncates_preview_but_not_summary(
    table_patch: TablePatchStage,
) -> None:
    request = wire.PatchTableRequest(
        ops=[
            wire.UpdateTableRowOp(
                op="update_row",
                row_index=0,
                values={"name": "A2", "n": 9},
            ),
            wire.AddTableRowOp(op="add_row", values={"name": "new", "n": 4}),
        ]
    )
    patched_result = table_patch.patch(request, token=table_patch.stage.editor_token)
    assert patched_result.status_code == 201, patched_result.text
    patched = patched_result.data.artifact_id

    result = table_patch.diff(patched, token=table_patch.stage.reader_token, limit=1)

    assert result.status_code == 200, result.text
    assert result.data.summary.modified_cells == 2
    assert result.data.summary.added_rows == 1
    assert len(result.data.modified_cells) == 1
    assert result.data.added_rows == []
    assert result.data.truncated is True


def test_cross_workspace_explicit_diff_base_is_not_found(
    table_patch: TablePatchStage,
) -> None:
    request = wire.PatchTableRequest(
        ops=[wire.SetTableCellOp(op="set_cell", row_index=0, column="name", value="A2")]
    )
    patched_result = table_patch.patch(request, token=table_patch.stage.editor_token)
    assert patched_result.status_code == 201, patched_result.text
    patched = patched_result.data.artifact_id
    table_patch.api.raw.cookies.set(SESSION_COOKIE, table_patch.stage.session_cookie)
    table_patch.api.raw.cookies.set(CSRF_COOKIE, table_patch.stage.csrf_value)
    try:
        foreign = table_patch.api.artifacts.create_artifact(
            workspace_id=table_patch.stage.other_workspace.id,
            headers={
                "Origin": "http://testserver",
                "X-CSRF-Token": table_patch.stage.csrf_value,
            },
            body=wire.CreateArtifactRequest(
                artifact_type="scalar.text", payload={"value": "elsewhere"}
            ),
        ).data
    finally:
        table_patch.api.raw.cookies.clear()

    response = table_patch.get(
        patched,
        f"/table/diff?against={foreign.artifact_id}",
        token=table_patch.stage.reader_token,
    )

    assert response.status_code == 404
    assert error_body(response).code == "resource.not_found"
