"""A followed record keeps its source index even after filters and pagination."""

from pathlib import Path

from grafy_client import wire
from grafy_testkit.api.mcp import stage_for
from grafy_testkit.api.sdk import TestSDK


def test_a_filtered_page_can_be_opened_at_an_original_row(tmp_path: Path) -> None:
    with stage_for(tmp_path, "session-filter.sqlite3") as stage:
        table = stage.ok(
            "create_artifact",
            {
                "artifact_type": "table.data",
                "payload": {
                    "columns": [
                        {"id": "name", "title": "Place", "value_type": "text"},
                        {"id": "n", "title": "Number", "value_type": "integer"},
                    ],
                    "rows": [
                        {"name": "Kraków" if i % 2 else "Poznań", "n": i}
                        for i in range(12)
                    ],
                },
            },
            token=stage.editor_token,
        )
        path = f"/v1/workspaces/{stage.workspace.id}/artifacts/{table['artifact_id']}/table/query"
        headers = {"Authorization": f"Bearer {stage.reader_token}"}
        filters: list[dict[str, object]] = [
            {"column": "name", "op": "contains", "value": "Krak"},
            {"column": "n", "op": "gte", "value": 3},
            {"column": "n", "op": "in", "value": [1, 3, 5, 7, 9, 10]},
        ]
        api = TestSDK(stage.client)
        response = api.artifacts.query_table_artifact_page(
            workspace_id=stage.workspace.id,
            artifact_id=table["artifact_id"],
            headers=headers,
            body=wire.TableQueryRequest.model_validate(
                {"value_filters": filters, "limit": 2, "focus_row_index": 9}
            ),
        )
        assert response.status_code == 200
        page = response.data
        assert page.offset == 2
        assert page.total_rows == 4
        assert page.row_indices == [7, 9]

        filtered = api.raw.post(
            path,
            headers=headers,
            json={"value_filters": [{"column": "n", "op": "gt", "value": True}]},
        )

        assert filtered.status_code == 422


def test_empty_and_negative_conditions_intersect_with_session_rows(
    tmp_path: Path,
) -> None:
    with stage_for(tmp_path, "empty-filter.sqlite3") as stage:
        table = stage.ok(
            "create_artifact",
            {
                "artifact_type": "table.data",
                "payload": {
                    "columns": [{"id": "name", "title": "Name", "value_type": "text"}],
                    "rows": [
                        {"name": value}
                        for value in (None, "", " \t", "London", "Paris")
                    ],
                },
            },
            token=stage.editor_token,
        )
        api = TestSDK(stage.client)
        query = wire.TableQueryRequest(
            value_filters=[
                wire.ArtifactValueFilter(column="name", op="is_empty"),
                wire.ArtifactValueFilter(column="name", op="ne", value="Paris"),
            ],
            session_filters=[
                wire.ArtifactValueFilter(column="name", op="not_in", value=[""])
            ],
            filter_row_indices=[0, 1, 2, 4],
        )

        page = api.artifacts.query_table_artifact_page(
            workspace_id=stage.workspace.id,
            artifact_id=table["artifact_id"],
            headers={"Authorization": f"Bearer {stage.reader_token}"},
            body=query,
        )

        assert page.data.row_indices == [0, 2]
        assert page.data.total_rows == 2
