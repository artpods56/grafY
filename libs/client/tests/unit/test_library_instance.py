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
        graph_id="child",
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
        "graph_id": "child",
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
