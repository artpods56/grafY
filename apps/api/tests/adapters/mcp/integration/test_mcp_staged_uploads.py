import asyncio
import logging
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from uuid import uuid4

import pytest
from grafy_api.features.auth.contracts import CSRF_COOKIE, SESSION_COOKIE
from grafy_client import wire
from grafy_core.ports.storage import PresignedUploadTarget, SaveFileCommand
from grafy_shared.config import STAGED_UPLOAD_DEFAULT_MAX_BYTES
from grafy_storage import LocalFileObjectStore
from grafy_testkit.api.mcp import stage_for
from grafy_testkit.api.sdk import TestSDK
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter


@pytest.mark.parametrize("save", [True, False])
def test_large_staged_file_can_feed_a_project(tmp_path: Path, save: bool) -> None:
    content = b"x\n" + b"1\n" * (1024 * 1024)
    digest = sha256(content).hexdigest()
    with stage_for(tmp_path, "large.sqlite3") as stage:
        token = stage.editor_token
        folder = stage.ok("create_library_folder", {"name": "Inputs"}, token=token)
        folder_id = folder["folder_id"] if save else None
        project = stage.ok("create_project", {"name": "Import"}, token=token)
        address = {"project_id": project["id"]}
        _ = stage.ok(
            "add_nodes",
            {
                **address,
                "nodes": [{"id": "import", "operator_id": "table.import"}],
            },
            token=token,
        )

        target = stage.ok(
            "reserve_upload",
            {"filename": "rows.csv", "byte_size": len(content)},
            token=token,
        )

        assert target["kind"] == "api"
        assert target["method"] == "PUT"
        assert (
            target["url"]
            == f"/v1/workspaces/{stage.workspace.id}/uploads/{target['upload_id']}/content"
        )

        sent = TestSDK(stage.client).uploads.receive_upload_content(
            workspace_id=stage.workspace.id,
            upload_id=target["upload_id"],
            content=content,
            headers={**target["headers"], "Authorization": f"Bearer {token}"},
        )

        assert sent.status_code == 204

        uploaded = stage.ok(
            "complete_upload",
            {
                "upload_id": target["upload_id"],
                "save_to_library": save,
                "folder_id": folder_id,
            },
            token=token,
        )
        library = stage.ok("list_library", {}, token=token)

        assert uploaded["saved_to_library"] is save
        assert uploaded["folder_id"] == folder_id
        assert uploaded["content_hash"] == (digest if save else None)
        assert uploaded["artifact_type"] == "file.csv@1"
        assert uploaded["byte_size"] == len(content)
        artifact = {
            "artifact_id": uploaded["artifact_id"],
            "artifact_type": uploaded["artifact_type"],
        }
        if save:
            (item,) = library
            assert item["folder_id"] == folder_id
            assert item["artifact"]["artifact_id"] == uploaded["artifact_id"]
        else:
            assert library == []
            artifact["content_hash"] = digest

        _ = stage.ok(
            "place_artifacts",
            {
                **address,
                "target": {"node": "import", "port": "file"},
                "artifacts": [artifact],
            },
            token=token,
        )
        head = stage.ok("get_project", address, token=token)

        (origin,) = head["document"]["origins"]
        assert origin["value"]["content_hash"] == digest
        assert origin["value"]["artifact_id"] == uploaded["artifact_id"]


def test_signed_target_is_returned_only_to_the_caller(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    content = b"hello"
    exporter = InMemorySpanExporter()
    destinations: dict[str, tuple[LocalFileObjectStore, str, str]] = {}

    async def sign(
        store: LocalFileObjectStore, bucket: str, path: str, *, expires_in: timedelta
    ) -> PresignedUploadTarget:
        url = f"https://storage.example.test/{bucket}/{path}?X-Amz-Signature=PLANTED"
        destinations[url] = (store, bucket, path)
        return PresignedUploadTarget(
            url=url,
            method="PUT",
            expires_at=datetime.now(UTC) + expires_in,
            required_headers={"If-None-Match": "*"},
        )

    monkeypatch.setattr(
        LocalFileObjectStore, "create_presigned_upload", sign, raising=False
    )
    with (
        stage_for(tmp_path, "storage.sqlite3", span_exporter=exporter) as stage,
        caplog.at_level(logging.INFO),
    ):
        token = stage.editor_token

        target = stage.ok(
            "reserve_upload",
            {
                "filename": "a.txt",
                "byte_size": len(content),
                "content_type": "text/plain",
            },
            token=token,
        )

        assert target["kind"] == "storage"
        assert target["method"] == "PUT"
        assert target["headers"] == {"If-None-Match": "*"}
        assert datetime.fromisoformat(target["expires_at"]) > datetime.now(UTC)
        store, bucket, path = destinations[target["url"]]

        _ = asyncio.run(
            store.save(
                SaveFileCommand(
                    bucket=bucket,
                    path=path,
                    stream=BytesIO(content),
                    content_type="text/plain",
                    metadata={},
                )
            )
        )
        uploaded = stage.ok(
            "complete_upload", {"upload_id": target["upload_id"]}, token=token
        )

        assert uploaded["saved_to_library"] is True
        assert uploaded["content_hash"] == sha256(content).hexdigest()
        assert uploaded["folder_id"] is None

    spans = exporter.get_finished_spans()
    assert spans
    assert "PLANTED" not in " ".join(span.to_json() for span in spans)
    assert "http_request_completed" in caplog.text
    assert "PLANTED" not in caplog.text


def test_folder_requires_saving_before_completion_is_attempted(tmp_path: Path) -> None:
    with stage_for(tmp_path, "folder.sqlite3") as stage:
        arguments = {
            "upload_id": str(uuid4()),
            "folder_id": str(uuid4()),
            "save_to_library": False,
        }

        result = stage.tool("complete_upload", arguments, token=stage.editor_token)

        assert result["isError"]
        assert "folder_id requires save_to_library=true" in result["content"][0]["text"]


def test_reservation_enforces_the_deployment_limit(tmp_path: Path) -> None:
    with stage_for(tmp_path, "limit.sqlite3") as stage:
        arguments = {
            "filename": "a.txt",
            "byte_size": STAGED_UPLOAD_DEFAULT_MAX_BYTES + 1,
        }

        result = stage.tool("reserve_upload", arguments, token=stage.editor_token)

        assert result["isError"]
        assert "413" in result["content"][0]["text"]


@pytest.mark.parametrize(
    ("name", "arguments"),
    [
        ("reserve_upload", {"filename": "a.txt", "byte_size": 1}),
        ("complete_upload", {"upload_id": str(uuid4())}),
    ],
)
def test_reader_cannot_stage_uploads(
    tmp_path: Path, name: str, arguments: dict[str, object]
) -> None:
    with stage_for(tmp_path, "reader.sqlite3") as stage:
        result = stage.tool(name, arguments, token=stage.reader_token)

        assert result["isError"]
        assert "403" in result["content"][0]["text"]


@pytest.mark.parametrize("foreign", [True, False])
def test_completion_hides_uploads_outside_the_workspace(
    tmp_path: Path, foreign: bool
) -> None:
    with stage_for(tmp_path, "scope.sqlite3") as stage:
        upload_id = str(uuid4())
        if foreign:
            stage.client.cookies.set(SESSION_COOKIE, stage.session_cookie)
            stage.client.cookies.set(CSRF_COOKIE, stage.csrf_value)
            target = TestSDK(stage.client).uploads.create_upload(
                workspace_id=stage.other_workspace.id,
                headers={
                    "Origin": "http://testserver",
                    "X-CSRF-Token": stage.csrf_value,
                },
                body=wire.CreateUploadRequest(filename="other.txt", byte_size=1),
            )
            upload_id = target.data.upload_id

        result = stage.tool(
            "complete_upload", {"upload_id": upload_id}, token=stage.editor_token
        )

        assert result["isError"]
        assert "404" in result["content"][0]["text"]


def test_retrying_completion_without_folder_reports_existing_folder(
    tmp_path: Path,
) -> None:
    content = b"a,b\n1,2\n"
    with stage_for(tmp_path, "retry-folder.sqlite3") as stage:
        token = stage.editor_token
        folder = stage.ok("create_library_folder", {"name": "Archived"}, token=token)
        target = stage.ok(
            "reserve_upload",
            {"filename": "retry.csv", "byte_size": len(content)},
            token=token,
        )
        sent = TestSDK(stage.client).uploads.receive_upload_content(
            workspace_id=stage.workspace.id,
            upload_id=target["upload_id"],
            content=content,
            headers={**target["headers"], "Authorization": f"Bearer {token}"},
        )
        assert sent.status_code == 204
        first = stage.ok(
            "complete_upload",
            {"upload_id": target["upload_id"], "folder_id": folder["folder_id"]},
            token=token,
        )

        retried = stage.ok(
            "complete_upload",
            {"upload_id": target["upload_id"]},
            token=token,
        )

        assert first["folder_id"] == folder["folder_id"]
        assert retried["folder_id"] == folder["folder_id"]
        assert retried["artifact_id"] == first["artifact_id"]


def test_reservation_rejects_blank_filename_with_tool_error(tmp_path: Path) -> None:
    with stage_for(tmp_path, "blank-name.sqlite3") as stage:
        result = stage.tool(
            "reserve_upload",
            {"filename": "   ", "byte_size": 1},
            token=stage.editor_token,
        )

        assert result["isError"]
        assert "filename must not be blank" in result["content"][0]["text"]
