from io import BytesIO
from uuid import UUID

from fastapi.testclient import TestClient
from grafy_client import wire
from grafy_testkit.api.sdk import TestSDK, sdk
from grafy_testkit.identity import WORKSPACE_ID
from PIL import Image


def png_bytes(width: int, height: int) -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (width, height), (20, 90, 200)).save(buffer, format="PNG")
    return buffer.getvalue()


def upload_png(
    client: TestClient, width: int = 600, height: int = 300
) -> tuple[TestSDK, UUID, bytes]:
    api = sdk(client)
    content = png_bytes(width, height)
    reserved = api.uploads.create_upload(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateUploadRequest(
            filename="page.png", byte_size=len(content), content_type="image/png"
        ),
    )
    assert reserved.status_code == 201 and reserved.data is not None, reserved.text
    target = reserved.data
    sent = api.uploads.receive_upload_content(
        workspace_id=WORKSPACE_ID,
        upload_id=target.upload_id,
        content=content,
        headers=target.headers or None,
    )
    assert sent.status_code == 204
    completed = api.uploads.complete_upload(
        workspace_id=WORKSPACE_ID, upload_id=target.upload_id
    )
    assert completed.status_code == 200 and completed.data is not None, completed.text
    artifact_id = completed.data.artifact_id
    assert artifact_id is not None
    return api, artifact_id, content


def test_thumbnail_route_serves_a_small_cacheable_webp(
    builtin_client: TestClient,
) -> None:
    api, artifact_id, content = upload_png(builtin_client)

    response = api.artifacts.artifact_thumbnail(
        workspace_id=WORKSPACE_ID, artifact_id=artifact_id, edge=128
    )

    assert response.status_code == 200
    assert response.headers["content-type"] == "image/webp"
    assert "private" in response.headers["cache-control"]
    assert Image.open(BytesIO(response.content)).size == (128, 64)
    assert len(response.content) < len(content)

    revalidated = api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{artifact_id}/thumbnail",
        params={"edge": 128},
        headers={"If-None-Match": response.headers["etag"]},
    )
    assert revalidated.status_code == 304
    assert revalidated.content == b""


def test_thumbnail_route_defaults_to_a_256_edge(builtin_client: TestClient) -> None:
    api, artifact_id, _ = upload_png(builtin_client)

    response = api.artifacts.artifact_thumbnail(
        workspace_id=WORKSPACE_ID, artifact_id=artifact_id
    )

    assert Image.open(BytesIO(response.content)).size == (256, 128)


def test_thumbnail_route_rejects_an_edge_it_does_not_offer(
    builtin_client: TestClient,
) -> None:
    api, artifact_id, _ = upload_png(builtin_client)

    assert (
        api.raw.get(
            f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{artifact_id}/thumbnail",
            params={"edge": 300},
        ).status_code
        == 422
    )


def test_thumbnail_route_does_not_find_another_artifact(
    builtin_client: TestClient,
) -> None:
    api, _, _ = upload_png(builtin_client)

    assert (
        api.raw.get(
            f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{UUID(int=0xFF)}/thumbnail"
        ).status_code
        == 404
    )


def test_content_route_revalidates_stored_bytes(builtin_client: TestClient) -> None:
    api, artifact_id, content = upload_png(builtin_client)

    response = api.artifacts.get_artifact_content(
        workspace_id=WORKSPACE_ID, artifact_id=artifact_id
    )

    assert response.status_code == 200
    assert response.content == content
    assert response.headers["cache-control"] == "private, no-cache"

    revalidated = api.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts/{artifact_id}/content",
        headers={"If-None-Match": response.headers["etag"]},
    )
    assert revalidated.status_code == 304
    assert revalidated.content == b""
