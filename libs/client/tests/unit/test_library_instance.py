import json
from datetime import UTC, datetime
from uuid import UUID

import httpx
from grafy_client import GrafyClient
from grafy_testkit.http.transport import FakeTransport


async def test_client_saves_exact_instance_result_with_server_selected_artifact(
    client: GrafyClient, transport: FakeTransport
) -> None:
    workspace = UUID(int=501)
    project = UUID(int=502)
    artifact = UUID(int=503)

    transport.replies.append(
        httpx.Response(
            200,
            json={
                "artifact": {
                    "artifact_id": str(artifact),
                    "artifact_type": "scalar.integer",
                    "schema_version": 1,
                    "content_type": "application/json",
                    "metadata": {},
                },
                "name": "Saved output",
                "folder_id": None,
                "provenance": {
                    "source": "instance",
                    "saved_at": datetime.now(UTC).isoformat(),
                    "project_id": str(project),
                    "project_title": "Project",
                    "graph_id": "child",
                    "graph_title": "Child",
                    "node_id": "node",
                    "node_title": "Node",
                    "call_path": ["call"],
                    "map_index": None,
                    "result_fingerprint": "a" * 64,
                    "output_port": "value",
                    "item_index": 2,
                    "name": "Saved output",
                },
            },
        )
    )

    item = await client.library.save_from_instance(
        workspace,
        project_id=project,
        node_id="node",
        call_path=("call",),
        result_fingerprint="a" * 64,
        output_port="value",
        item_index=2,
        name="Saved output",
    )

    (request,) = transport.calls
    assert request.method == "POST"
    assert (
        request.url.path
        == f"/v1/workspaces/{workspace}/library/artifacts/from-instance"
    )
    assert json.loads(request.content) == {
        "project_id": str(project),
        "node_id": "node",
        "call_path": ["call"],
        "map_index": None,
        "result_fingerprint": "a" * 64,
        "output_port": "value",
        "item_index": 2,
        "name": "Saved output",
    }

    assert item.artifact.artifact_id == artifact
    assert item.provenance.call_path == ("call",)
    assert item.provenance.result_fingerprint == "a" * 64


async def test_client_saves_an_existing_artifact_to_the_library(
    client: GrafyClient, transport: FakeTransport
) -> None:
    workspace = UUID(int=510)
    artifact = UUID(int=511)
    transport.replies.append(
        httpx.Response(
            200,
            json={
                "artifact": {
                    "artifact_id": str(artifact),
                    "artifact_type": "ocr.tiff_text_regions",
                    "schema_version": 1,
                    "content_type": "application/json",
                    "sha256": "b" * 64,
                    "metadata": {},
                },
                "name": "Silver GT",
                "folder_id": None,
                "provenance": {
                    "source": "authored",
                    "saved_at": datetime.now(UTC).isoformat(),
                    "name": "Silver GT",
                },
            },
        )
    )

    item = await client.library.save_artifact(
        workspace,
        artifact_id=artifact,
        name="Silver GT",
    )

    (request,) = transport.calls
    assert request.method == "POST"
    assert (
        request.url.path
        == f"/v1/workspaces/{workspace}/library/artifacts/from-artifact"
    )
    assert json.loads(request.content) == {
        "artifact_id": str(artifact),
        "name": "Silver GT",
    }
    assert item.artifact.artifact_id == artifact
    assert item.name == "Silver GT"
    assert item.ref.content_hash == "b" * 64
