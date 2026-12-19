from io import BytesIO
from uuid import UUID

from fastapi.testclient import TestClient
from PIL import Image

from grafy_testkit.api.clients import GrafyApi
from grafy_testkit.api.clients.artifacts import ArtifactsApi
from grafy_testkit.identity import WORKSPACE_ID


def png_bytes(width: int, height: int) -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (width, height), (20, 90, 200)).save(buffer, format="PNG")
    return buffer.getvalue()


def upload_png(
    client: TestClient, width: int = 600, height: int = 300
) -> tuple[ArtifactsApi, UUID, bytes]:
    workspace = GrafyApi(client).workspace(WORKSPACE_ID)
    content = png_bytes(width, height)
    target = workspace.uploads.create_ok(
        "page.png", len(content), content_type="image/png"
    )
    assert workspace.uploads.put_content(target, content).status_code == 204
    artifact_id = workspace.uploads.complete_ok(target.upload_id).artifact_id
    assert artifact_id is not None
    return workspace.artifacts, artifact_id, content


def test_thumbnail_route_serves_a_small_cacheable_webp(
    builtin_client: TestClient,
) -> None:
    artifacts, artifact_id, content = upload_png(builtin_client)

    response = artifacts.thumbnail(artifact_id, edge=128)

    assert response.status_code == 200
    assert response.headers["content-type"] == "image/webp"
    assert "private" in response.headers["cache-control"]
    assert Image.open(BytesIO(response.content)).size == (128, 64)
    assert len(response.content) < len(content)

    revalidated = artifacts.thumbnail(
        artifact_id, edge=128, headers={"If-None-Match": response.headers["etag"]}
    )
    assert revalidated.status_code == 304
    assert revalidated.content == b""


def test_thumbnail_route_defaults_to_a_256_edge(builtin_client: TestClient) -> None:
    artifacts, artifact_id, _ = upload_png(builtin_client)

    response = artifacts.thumbnail(artifact_id)

    assert Image.open(BytesIO(response.content)).size == (256, 128)


def test_thumbnail_route_rejects_an_edge_it_does_not_offer(
    builtin_client: TestClient,
) -> None:
    artifacts, artifact_id, _ = upload_png(builtin_client)

    assert artifacts.thumbnail(artifact_id, edge=300).status_code == 422


def test_thumbnail_route_does_not_find_another_artifact(
    builtin_client: TestClient,
) -> None:
    artifacts, _, _ = upload_png(builtin_client)

    assert artifacts.thumbnail(UUID(int=0xFF)).status_code == 404


def test_content_route_revalidates_stored_bytes(builtin_client: TestClient) -> None:
    artifacts, artifact_id, content = upload_png(builtin_client)

    response = artifacts.content(artifact_id)

    assert response.status_code == 200
    assert response.content == content
    assert response.headers["cache-control"] == "private, no-cache"

    revalidated = artifacts.content(
        artifact_id, headers={"If-None-Match": response.headers["etag"]}
    )
    assert revalidated.status_code == 304
    assert revalidated.content == b""
