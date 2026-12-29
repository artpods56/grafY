"""Names of input artifacts, including those never saved to the Library."""

from pathlib import Path
from uuid import uuid4

from grafy_api.features.auth.contracts import CSRF_COOKIE, SESSION_COOKIE
from grafy_client import wire
from grafy_client.errors import error_body
from grafy_testkit.api.mcp import stage_for
from grafy_testkit.api.sdk import TestSDK


def test_source_names_only_include_named_artifacts_in_the_workspace(
    tmp_path: Path,
) -> None:
    with stage_for(tmp_path, "names.sqlite3") as stage:
        api = TestSDK(stage.client)
        api.raw.cookies.set(SESSION_COOKIE, stage.session_cookie)
        api.raw.cookies.set(CSRF_COOKIE, stage.csrf_value)
        headers = {"Origin": "http://testserver", "X-CSRF-Token": stage.csrf_value}
        local = api.artifacts.create_artifact(
            workspace_id=stage.workspace.id,
            headers=headers,
            body=wire.CreateArtifactRequest(
                artifact_type="scalar.text",
                payload={"value": "content"},
                title="Field notes",
            ),
        ).data
        foreign = api.artifacts.create_artifact(
            workspace_id=stage.other_workspace.id,
            headers=headers,
            body=wire.CreateArtifactRequest(
                artifact_type="scalar.text",
                payload={"value": "private"},
                title="Hidden",
            ),
        ).data
        api.raw.cookies.clear()

        result = api.artifacts.get_artifact_source_names(
            workspace_id=stage.workspace.id,
            body=wire.ArtifactSourceNamesRequest(
                artifact_ids=[local.artifact_id, foreign.artifact_id, uuid4()]
            ),
            headers={"Authorization": f"Bearer {stage.reader_token}"},
        )

        assert result.data.names == {str(local.artifact_id): "Field notes"}
        assert "Hidden" not in result.text
        assert "content" not in result.text


def test_project_viewer_needs_artifact_access_to_read_source_names(
    tmp_path: Path,
) -> None:
    with stage_for(tmp_path, "names.sqlite3") as stage:
        api = TestSDK(stage.client)

        result = api.raw.post(
            f"/v1/workspaces/{stage.workspace.id}/artifacts/source-names",
            json={"artifact_ids": [str(uuid4())]},
            headers={"Authorization": f"Bearer {stage.blind_token}"},
        )

        assert result.status_code == 403
        assert error_body(result).code == "identity.capability_denied"
