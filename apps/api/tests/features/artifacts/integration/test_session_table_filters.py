"""A followed record keeps its source index even after filters and pagination."""

from pathlib import Path

from grafy_client import wire
from grafy_testkit.api.mcp import stage_for
from grafy_testkit.api.sdk import sdk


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
        api = sdk(stage.client)
        response = api.artifacts.query_table_artifact_page(
            workspace_id=stage.workspace.id,
            artifact_id=table["artifact_id"],
            headers=headers,
            body=wire.TableQueryRequest.model_validate(
                {"value_filters": filters, "limit": 2, "focus_row_index": 9}
            ),
        )
        assert response.status_code == 200 and response.data is not None
        page = response.data
        assert page.offset == 2
        assert page.total_rows == 4
        assert page.row_indices == [7, 9]
        assert (
            api.raw.post(
                path,
                headers=headers,
                json={"value_filters": [{"column": "n", "op": "gt", "value": True}]},
            ).status_code
            == 422
        )
