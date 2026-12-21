import asyncio
import json
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from grafy_api.adapters.tiler import IMAGE_RESPONSE_MAX_BYTES, HttpTiler
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.features.artifacts.dependencies import artifact_image_service
from grafy_api.features.artifacts.images.router import router
from grafy_api.features.artifacts.images.service import ArtifactImageService
from grafy_api.ports.tiler import ImageProxyError
from grafy_api.shared.auth_dependencies import identity_service, workspace_actor
from grafy_client import GrafyClient
from grafy_core.artifacts import ArtifactObject
from grafy_core.domain.errors import CapabilityDeniedError
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspacePatPrincipal,
    WorkspaceRole,
)
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_crypto.grants import Grant, GrantSource, MosaicGrant
from grafy_shared.config.tiler import TilerConfig
from grafy_testkit.api.sdk import asgi_client
from pydantic import HttpUrl, SecretStr

WS = UUID(int=1)
USER = UUID(int=2)
KEY = "test-key-" * 8


class Identity:
    allowed = True

    async def authorize(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        capability: WorkspaceCapability,
    ) -> WorkspaceAccess:
        assert capability == WorkspaceCapability.VIEW_ARTIFACTS
        if not self.allowed:
            raise HTTPException(403, "Membership revoked")
        return WorkspaceAccess(
            actor=actor,
            workspace_id=workspace_id,
            membership=WorkspaceMembership(
                workspace_id=workspace_id,
                user_id=actor.user_id,
                role=WorkspaceRole.VIEWER,
            ),
        )


@dataclass
class Harness:
    client: GrafyClient
    uow: InMemoryUnitOfWork
    artifact: ArtifactObject
    requests: list[httpx.Request]
    app: FastAPI
    identity: Identity
    config: TilerConfig
    status: int = 200
    body: bytes = b"tile bytes"
    content_type: str = "image/jpeg"
    renderer: str = "1"
    window_metadata: str = ""
    fail: bool = False

    @property
    def path(self) -> str:
        return f"/v1/workspaces/{WS}/artifacts/{self.artifact.id}/image"


@pytest.fixture
async def proxy() -> AsyncIterator[Harness]:
    uow = InMemoryUnitOfWork()
    artifact = ArtifactObject(
        workspace_id=WS,
        artifact_type="file.tiff",
        schema_version=1,
        content_type="image/tiff",
        bucket="bucket",
        object_key="workspace/scan.tif",
        sha256="a" * 64,
        byte_size=100,
    )
    async with uow:
        await uow.artifacts.add(artifact)
        await uow.commit()
    app = FastAPI()
    register_http_error_handlers(app)
    app.include_router(router, prefix="/v1")
    config = TilerConfig(
        _env_file=None,  # pyright: ignore[reportCallIssue]
        tiler_url=HttpUrl("http://tiler:8100"),
        tiler_shared_key=SecretStr(KEY),
    )
    identity = Identity()
    async with asgi_client(app) as client:
        harness = Harness(client, uow, artifact, [], app, identity, config)

        def upstream(request: httpx.Request) -> httpx.Response:
            harness.requests.append(request)
            if harness.fail:
                raise httpx.ConnectError("connection failed", request=request)
            return httpx.Response(
                harness.status,
                content=harness.body,
                headers={
                    "Content-Type": harness.content_type,
                    "X-Grafy-Renderer": harness.renderer,
                    "X-Grafy-Window": harness.window_metadata,
                    "Retry-After": "3",
                    "Location": "https://other.test",
                    "Set-Cookie": "secret=never-forward",
                },
            )

        service = ArtifactImageService(
            uow,
            config,
            HttpTiler(
                config,
                client=httpx.AsyncClient(transport=httpx.MockTransport(upstream)),
            ),
        )
        app.dependency_overrides[artifact_image_service] = lambda: service
        app.dependency_overrides[identity_service] = lambda: identity
        app.dependency_overrides[workspace_actor] = lambda: ActorContext(user_id=USER)

        async def denied(_: Request, exc: Exception) -> JSONResponse:
            return JSONResponse({"detail": str(exc)}, status_code=403)

        app.add_exception_handler(CapabilityDeniedError, denied)

        try:
            yield harness
        finally:
            await service.close()


@pytest.mark.parametrize(
    "content_type,artifact_type,object_key",
    [
        ("image/tiff", "file.tiff", "workspaces/one/original.tiff"),
        (
            "image/tiff; application=geotiff; profile=cloud-optimized",
            "file.tiff",
            "workspaces/one/canonical.tif",
        ),
    ],
)
async def test_window_reads_the_workspace_artifacts_stored_object(
    proxy: Harness, content_type: str, artifact_type: str, object_key: str
) -> None:
    artifact = replace(
        proxy.artifact,
        id=uuid4(),
        content_type=content_type,
        artifact_type=artifact_type,
        object_key=object_key,
    )
    async with proxy.uow as uow:
        await uow.artifacts.add(artifact)
        await uow.commit()
    proxy.content_type = "image/png"
    proxy.body = b"native PNG bytes"
    proxy.renderer = "independent of the display renderer"
    proxy.window_metadata = (
        '{"col":7,"row":2,"width":3,"height":5,'
        '"affine":[2,0.25,100,-0.5,-3,200],"crs":"EPSG:2180"}'
    )
    access = await proxy.identity.authorize(
        actor=ActorContext(user_id=USER),
        workspace_id=WS,
        capability=WorkspaceCapability.VIEW_ARTIFACTS,
    )
    service = proxy.app.dependency_overrides[artifact_image_service]()
    coordinates = {"col": 7, "row": 2, "width": 3, "height": 5, "page": 2}

    revoked = replace(
        access,
        membership=replace(access.membership, revoked_at=datetime.now(UTC)),
    )
    with pytest.raises(CapabilityDeniedError):
        await service.read_window(revoked, artifact.id, **coordinates)

    with pytest.raises(ImageProxyError) as failure:
        other_workspace = uuid4()
        other_access = replace(
            access,
            workspace_id=other_workspace,
            membership=replace(access.membership, workspace_id=other_workspace),
        )
        await service.read_window(other_access, artifact.id, **coordinates)
    assert failure.value.status == 404
    assert proxy.requests == []

    result = await service.read_window(access, artifact.id, **coordinates)
    assert result.body == b"native PNG bytes"
    assert result.placement.affine == (2, 0.25, 100, -0.5, -3, 200)
    assert result.placement.crs == "EPSG:2180"
    (request,) = proxy.requests
    assert request.url.path == "/window"
    assert dict(request.url.params) == {
        "col": "7",
        "row": "2",
        "width": "3",
        "height": "5",
    }
    grant = Grant.verify_grant(
        request.headers["X-Grafy-Grant"],
        keys=[KEY.encode()],
        bucket="bucket",
        now=int(time.time()),
        skew_seconds=0,
        max_source_bytes=1024,
    )
    assert (grant.key, grant.page, grant.sha256, grant.byte_size) == (
        object_key,
        2,
        "a" * 64,
        100,
    )


@pytest.mark.parametrize(
    "metadata",
    [
        "",
        '{"col":0,"row":0,"width":1,"height":1,"affine":null,"crs":"EPSG:2180"}',
        '{"col":1,"row":0,"width":1,"height":1,"affine":null,"crs":null}',
    ],
)
async def test_window_rejects_invalid_upstream_placement(
    proxy: Harness, metadata: str
) -> None:
    proxy.content_type = "image/png"
    proxy.window_metadata = metadata
    access = await proxy.identity.authorize(
        actor=ActorContext(user_id=USER),
        workspace_id=WS,
        capability=WorkspaceCapability.VIEW_ARTIFACTS,
    )
    service = proxy.app.dependency_overrides[artifact_image_service]()
    with pytest.raises(ImageProxyError) as failure:
        await service.read_window(
            access, proxy.artifact.id, col=0, row=0, width=1, height=1
        )
    assert failure.value.status == 502


@pytest.mark.parametrize(
    "coordinates",
    [
        {"col": -1, "row": 0, "width": 1, "height": 1},
        {"col": 0, "row": 0, "width": 0, "height": 1},
        {"col": 0, "row": False, "width": 1, "height": 1},
        {"col": 0, "row": 0, "width": 1, "height": 1, "page": 1024},
    ],
)
async def test_invalid_window_does_not_send_a_grant(
    proxy: Harness, coordinates: dict[str, int]
) -> None:
    access = await proxy.identity.authorize(
        actor=ActorContext(user_id=USER),
        workspace_id=WS,
        capability=WorkspaceCapability.VIEW_ARTIFACTS,
    )
    service = proxy.app.dependency_overrides[artifact_image_service]()
    with pytest.raises(ImageProxyError) as failure:
        await service.read_window(access, proxy.artifact.id, **coordinates)
    assert failure.value.status == 422
    assert proxy.requests == []


async def test_tile_signs_source_and_returns_only_image_and_cache_headers(
    proxy: Harness,
) -> None:
    response = await proxy.client.endpoints.artifacts.image_tile(
        z=11,
        x=2,
        y=1,
        extension="jpg",
        page=2,
        workspace_id=WS,
        artifact_id=proxy.artifact.id,
    )
    assert response.status_code == 200
    assert response.content == b"tile bytes"
    assert response.headers["content-type"] == "image/jpeg"
    assert response.headers["cache-control"] == "private, max-age=300"
    assert "set-cookie" not in response.headers
    assert "location" not in response.headers
    assert "x-grafy-grant" not in response.headers
    request = proxy.requests[0]
    assert str(request.url) == "http://tiler:8100/tiles/11/2/1.jpg"
    grant = Grant.verify_grant(
        request.headers["X-Grafy-Grant"],
        keys=[KEY.encode()],
        bucket="bucket",
        now=int(time.time()),
        skew_seconds=0,
        max_source_bytes=1024,
    )
    assert (grant.key, grant.page, grant.sha256, grant.byte_size) == (
        "workspace/scan.tif",
        2,
        "a" * 64,
        100,
    )
    assert 58 <= grant.expires_at - int(time.time()) <= 60


async def test_conditional_get_checks_access_before_skipping_upstream(
    proxy: Harness,
) -> None:
    url = proxy.path + "/tiles/11/2/1.jpg"
    first = await proxy.client.raw.get(url)
    headers = {"If-None-Match": '"other", W/' + first.headers["etag"]}
    response = await proxy.client.raw.get(url, headers=headers)
    assert response.status_code == 304 and response.content == b""
    assert len(proxy.requests) == 1
    proxy.identity.allowed = False

    forbidden = await proxy.client.raw.get(url, headers=headers)

    assert forbidden.status_code == 403
    assert len(proxy.requests) == 1


async def test_other_workspace_cannot_read_or_get_304(proxy: Harness) -> None:
    url = proxy.path.replace(str(WS), str(UUID(int=9))) + "/tiles/0/0/0.jpg"

    hidden = await proxy.client.raw.get(url, headers={"If-None-Match": "*"})

    assert hidden.status_code == 404
    assert not proxy.requests


async def test_pat_without_view_scope_is_denied(proxy: Harness) -> None:
    proxy.app.dependency_overrides[workspace_actor] = lambda: WorkspacePatPrincipal(
        actor=ActorContext(user_id=USER),
        workspace_id=WS,
        capabilities=frozenset(),
        token_id=UUID(int=8),
    )

    forbidden = await proxy.client.raw.get(proxy.path + "/info")

    assert forbidden.status_code == 403
    assert not proxy.requests


async def test_no_actor_cannot_read(proxy: Harness) -> None:
    async def unauthenticated() -> ActorContext:
        raise HTTPException(401, "Authentication required")

    proxy.app.dependency_overrides[workspace_actor] = unauthenticated

    no_session = await proxy.client.raw.get(proxy.path + "/info")

    assert no_session.status_code == 401
    assert not proxy.requests


@pytest.mark.parametrize(
    "suffix",
    [
        "/tiles/-1/0/0.jpg",
        "/tiles/0/-1/0.jpg",
        "/tiles/0/0/0.gif",
        "/info?page=-1",
        "/info?page=1024",
        "/thumbnail?edge=300",
    ],
)
async def test_invalid_parameters_never_call_tiler(proxy: Harness, suffix: str) -> None:
    invalid = await proxy.client.raw.get(proxy.path + suffix)

    assert invalid.status_code == 422
    assert not proxy.requests


@pytest.mark.parametrize(
    ("status", "expected"),
    [
        (403, 502),
        (302, 502),
        (500, 502),
        (404, 404),
        (409, 409),
        (413, 413),
        (415, 415),
        (422, 422),
        (503, 503),
    ],
)
async def test_upstream_errors_are_sanitized(
    proxy: Harness, status: int, expected: int
) -> None:
    proxy.status = status
    proxy.body = b"internal details"
    response = await proxy.client.raw.get(proxy.path + "/tiles/0/0/0.jpg")
    assert response.status_code == expected
    assert b"internal details" not in response.content
    assert len(proxy.requests) == 1
    if expected == 503:
        assert response.headers["retry-after"] == "3"


async def test_unexpected_upstream_status_is_visible(proxy: Harness) -> None:
    proxy.status = 500
    response = await proxy.client.raw.get(proxy.path + "/info")
    assert response.status_code == 502
    body = response.json()
    assert body["code"] == "http.bad_gateway"
    assert body["detail"] == "Tiler returned HTTP 500"


async def test_connection_failure_is_retryable(proxy: Harness) -> None:
    proxy.fail = True
    response = await proxy.client.raw.get(proxy.path + "/info")
    assert response.status_code == 503
    assert response.headers["retry-after"] == "2"


@pytest.mark.parametrize(
    "fault", ["oversize", "content_type", "renderer", "invalid_info"]
)
async def test_invalid_upstream_success_is_rejected(proxy: Harness, fault: str) -> None:
    suffix = "/tiles/0/0/0.jpg"
    if fault == "oversize":
        proxy.body = b"x" * (IMAGE_RESPONSE_MAX_BYTES + 1)
    if fault == "content_type":
        proxy.content_type = "text/html"
    if fault == "renderer":
        proxy.renderer = "2"
    if fault == "invalid_info":
        suffix = "/info"
        proxy.content_type = "application/json"
        proxy.body = b"{}"

    failed = await proxy.client.raw.get(proxy.path + suffix)

    assert failed.status_code == 502


async def test_thumbnail_forwards_edge_and_page(proxy: Harness) -> None:
    response = await proxy.client.endpoints.artifacts.image_thumbnail(
        edge=512, page=1, workspace_id=WS, artifact_id=proxy.artifact.id
    )
    assert response.status_code == 200
    assert proxy.requests[0].url.params["edge"] == "512"


async def test_disabled_proxy_returns_501(proxy: Harness) -> None:
    proxy.config.tiler_url = None

    unsupported = await proxy.client.raw.get(proxy.path + "/info")

    assert unsupported.status_code == 501
    assert not proxy.requests


@pytest.mark.parametrize("content_type", ["image/png", "application/pdf"])
async def test_non_tiff_is_rejected(proxy: Harness, content_type: str) -> None:
    async with proxy.uow:
        artifact = await proxy.uow.artifacts.get(WS, proxy.artifact.id)
        assert artifact is not None
        artifact = replace(artifact, id=uuid4(), content_type=content_type)
        proxy.artifact = artifact
        await proxy.uow.artifacts.add(artifact)
        await proxy.uow.commit()

    rejected = await proxy.client.raw.get(proxy.path + "/info")

    assert rejected.status_code == 415
    assert not proxy.requests


async def test_info_returns_a_typed_descriptor(proxy: Harness) -> None:
    info = {
        "width": 1024,
        "height": 512,
        "page": 0,
        "page_count": 1,
        "band_count": 1,
        "dtype": "uint8",
        "bit_depth": 8,
        "kind": "gray",
        "has_alpha": False,
        "tile_size": 512,
        "min_level": 1,
        "max_level": 10,
        "tile_format": "jpg",
        "resampling": "average",
        "overview_count": 0,
        "overview_level": None,
        "value_range": None,
        "palette": None,
        "georeferenced": True,
        "crs": "EPSG:4326",
        "bounds_wgs84": [10.0, 10.0, 20.0, 20.0],
    }
    proxy.body = json.dumps(info).encode()
    proxy.content_type = "application/json"
    response = await proxy.client.endpoints.artifacts.image_info(
        workspace_id=WS, artifact_id=proxy.artifact.id
    )
    assert response.status_code == 200
    page = {"col": 0, "row": 0, "width": 1024, "height": 512}
    assert response.response.json() == {"frame": page, "extent": page} | {
        key: info[key]
        for key in (
            "width",
            "height",
            "page_count",
            "has_alpha",
            "tile_size",
            "min_level",
            "max_level",
            "tile_format",
            "georeferenced",
            "bounds_wgs84",
        )
    }


async def test_etags_distinguish_page_coordinates_edge_and_renderer(
    proxy: Harness,
) -> None:
    urls = [
        "/tiles/10/0/0.jpg",
        "/tiles/10/0/0.jpg?page=1",
        "/tiles/10/1/0.jpg",
        "/tiles/9/0/0.jpg",
        "/thumbnail?edge=128",
        "/thumbnail?edge=512",
    ]
    tags: set[str] = set()
    for suffix in urls:
        response = await proxy.client.raw.get(proxy.path + suffix)
        assert response.status_code == 200
        tags.add(response.headers["etag"])
    proxy.config.tiler_renderer_version = proxy.renderer = "2"
    response = await proxy.client.raw.get(proxy.path + urls[0])
    assert response.status_code == 200
    tags.add(response.headers["etag"])
    assert len(tags) == len(urls) + 1


async def test_rotation_signs_with_current_key(proxy: Harness) -> None:
    previous = "previous-key-" * 4
    proxy.config.tiler_shared_key = SecretStr(f" {KEY} , {previous} ")
    response = await proxy.client.endpoints.artifacts.image_tile(
        z=10, x=0, y=0, extension="jpg", workspace_id=WS, artifact_id=proxy.artifact.id
    )
    assert response.status_code == 200
    grant = Grant.verify_grant(
        proxy.requests[0].headers["X-Grafy-Grant"],
        keys=[KEY.encode()],
        bucket="bucket",
        now=int(time.time()),
        skew_seconds=0,
        max_source_bytes=1024,
    )
    assert grant.sha256 == proxy.artifact.sha256


async def test_operation_timeouts(proxy: Harness) -> None:
    await proxy.client.endpoints.artifacts.image_thumbnail(
        workspace_id=WS, artifact_id=proxy.artifact.id
    )
    assert proxy.requests[-1].extensions["timeout"]["read"] == 10
    await proxy.client.raw.get(proxy.path + "/info")
    assert proxy.requests[-1].extensions["timeout"]["read"] == 30


@pytest.mark.parametrize(
    "fault", ["ReadTimeout", "ReadError", "WriteError", "RemoteProtocolError"]
)
async def test_a_transient_window_failure_is_retried_once(
    proxy: Harness, fault: str
) -> None:
    import httpx
    from grafy_api.ports.tiler import TiffSource

    calls = 0

    async def once(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        assert request.extensions["timeout"]["read"] == 30
        if calls == 1:
            raise getattr(httpx, fault)("transient", request=request)
        return httpx.Response(
            200,
            content=b"png",
            headers={
                "Content-Type": "image/png",
                "X-Grafy-Window": (
                    '{"col":1,"row":2,"width":3,"height":4,"affine":null,"crs":null}'
                ),
            },
        )

    tiler = HttpTiler(
        proxy.config, client=httpx.AsyncClient(transport=httpx.MockTransport(once))
    )
    try:
        window = await tiler.read_window(
            TiffSource("bucket", "scan.tif", "a" * 64, 100, 0),
            col=1,
            row=2,
            width=3,
            height=4,
        )
    finally:
        await tiler.close()
    assert calls == 2
    assert window.body == b"png"


async def test_a_closed_tiler_is_not_called_a_timeout(proxy: Harness) -> None:
    import httpx
    from grafy_api.ports.tiler import ImageProxyError, TiffSource

    async def refused(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    tiler = HttpTiler(
        proxy.config, client=httpx.AsyncClient(transport=httpx.MockTransport(refused))
    )
    try:
        with pytest.raises(ImageProxyError) as failure:
            await tiler.read_window(
                TiffSource("bucket", "scan.tif", "a" * 64, 100, 0),
                col=0,
                row=0,
                width=1,
                height=1,
            )
    finally:
        await tiler.close()
    assert str(failure.value) == "Tiler is unavailable"
    assert failure.value.status == 503


async def test_whole_request_deadline_releases_stalled_upstream(proxy: Harness) -> None:
    import asyncio

    from grafy_api.ports.tiler import ImageProxyError, TiffSource

    entered = asyncio.Event()
    never_finishes = asyncio.Event()

    async def stalled(request: httpx.Request) -> httpx.Response:
        entered.set()
        await never_finishes.wait()
        return httpx.Response(200)

    proxy.config.tiler_timeout_seconds = 0.01
    tiler = HttpTiler(
        proxy.config, client=httpx.AsyncClient(transport=httpx.MockTransport(stalled))
    )
    try:
        with pytest.raises(ImageProxyError) as failure:
            await tiler.thumbnail(
                TiffSource("bucket", "scan.tif", "a" * 64, 100, 0), edge=256
            )
        assert entered.is_set()
        assert failure.value.status == 503
        assert str(failure.value) == "Tiler timed out"
        assert failure.value.retry_after == "2"
    finally:
        await tiler.close()


@pytest.mark.parametrize(
    "affine,crs",
    [((2.0, 0.25, 100.0, -0.5, -3.0, 200.0), "EPSG:2180"), (None, None)],
)
async def test_a_run_page_carries_the_georeference_of_its_origin_pixel(
    proxy: Harness,
    affine: tuple[float, float, float, float, float, float] | None,
    crs: str | None,
) -> None:
    info = {
        "width": 640,
        "height": 480,
        "page_count": 3,
        "has_alpha": False,
        "tile_size": 512,
        "min_level": 1,
        "max_level": 10,
        "tile_format": "jpg",
    }
    placement = {"col": 0, "row": 0, "width": 1, "height": 1}
    placement |= {"affine": affine, "crs": crs}
    windows: list[dict[str, str]] = []

    def upstream(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/info":
            return httpx.Response(200, json=info)
        assert request.url.path == "/window"
        windows.append(dict(request.url.params))
        return httpx.Response(
            200,
            content=b"one pixel",
            headers={
                "Content-Type": "image/png",
                "X-Grafy-Window": json.dumps(placement),
            },
        )

    service = ArtifactImageService(
        proxy.uow,
        proxy.config,
        HttpTiler(
            proxy.config,
            client=httpx.AsyncClient(transport=httpx.MockTransport(upstream)),
        ),
    )
    try:
        page = await service.open_run_tiff_page(WS, proxy.artifact.id, page=2)
    finally:
        await service.close()

    assert (page.width, page.height, page.page) == (640, 480, 2)
    assert (page.affine, page.crs) == (affine, crs)
    assert windows == [{"col": "0", "row": "0", "width": "1", "height": "1"}]


async def test_mosaic_tile_posts_one_signed_grant_for_every_source(
    proxy: Harness,
) -> None:
    from grafy_api.ports.tiler import TiffSource

    def upstream(request: httpx.Request) -> httpx.Response:
        proxy.requests.append(request)
        return httpx.Response(
            200,
            content=b"mosaic",
            headers={"Content-Type": "image/png", "X-Grafy-Renderer": "1"},
        )

    tiler = HttpTiler(
        proxy.config, client=httpx.AsyncClient(transport=httpx.MockTransport(upstream))
    )
    sources = [
        TiffSource("bucket", "bottom.tif", "a" * 64, 100, 0),
        TiffSource("bucket", "top.tif", "b" * 64, 200, 1),
    ]
    try:
        image = await tiler.geo_mosaic_tile(sources, z=5, x=3, y=4, extension="png")
        with pytest.raises(ImageProxyError) as mixed:
            await tiler.geo_mosaic_tile(
                [sources[0], replace(sources[1], bucket="other")],
                z=5,
                x=3,
                y=4,
                extension="png",
            )
        with pytest.raises(ImageProxyError):
            await tiler.geo_mosaic_tile([], z=5, x=3, y=4, extension="png")
    finally:
        await tiler.close()

    assert image.body == b"mosaic"
    assert mixed.value.status == 422
    assert len(proxy.requests) == 1
    request = proxy.requests[0]
    assert request.method == "POST"
    assert str(request.url) == "http://tiler:8100/geo/mosaic/tiles/5/3/4.png"
    assert "X-Grafy-Grant" not in request.headers
    token = json.loads(request.content)["grant"]
    grant = MosaicGrant.verify_grant(
        token,
        keys=[KEY.encode()],
        bucket="bucket",
        now=int(time.time()),
        skew_seconds=0,
        max_source_bytes=1024,
    )
    assert grant.sources == (
        GrantSource("bottom.tif", "a" * 64, 100, 0),
        GrantSource("top.tif", "b" * 64, 200, 1),
    )


async def test_mosaic_tile_checks_the_renderer_version(proxy: Harness) -> None:
    from grafy_api.ports.tiler import TiffSource

    tiler = HttpTiler(
        proxy.config,
        client=httpx.AsyncClient(
            transport=httpx.MockTransport(
                lambda _: httpx.Response(
                    200,
                    content=b"mosaic",
                    headers={"Content-Type": "image/png", "X-Grafy-Renderer": "0"},
                )
            )
        ),
    )
    try:
        with pytest.raises(ImageProxyError, match="renderer version") as raised:
            await tiler.geo_mosaic_tile(
                [TiffSource("bucket", "a.tif", "a" * 64, 1, 0)] * 2,
                z=1,
                x=0,
                y=0,
                extension="png",
            )
    finally:
        await tiler.close()
    assert raised.value.status == 502


async def test_open_run_tiff_page_exposes_overview_thumbnail_reader(
    proxy: Harness,
) -> None:
    requested: list[str] = []

    info = {
        "width": 640,
        "height": 480,
        "page_count": 1,
        "has_alpha": True,
        "tile_size": 512,
        "min_level": 1,
        "max_level": 10,
        "tile_format": "png",
    }

    def upstream(request: httpx.Request) -> httpx.Response:
        requested.append(f"{request.url.path}?{request.url.query.decode()}")
        if request.url.path == "/info":
            return httpx.Response(200, json=info)
        if request.url.path == "/thumbnail":
            return httpx.Response(
                200,
                content=b"thumb-png",
                headers={"Content-Type": "image/png", "X-Grafy-Renderer": "1"},
            )
        placement = {
            "col": 0,
            "row": 0,
            "width": 1,
            "height": 1,
            "affine": None,
            "crs": None,
        }
        return httpx.Response(
            200,
            content=b"one pixel",
            headers={
                "Content-Type": "image/png",
                "X-Grafy-Window": json.dumps(placement),
            },
        )

    service = ArtifactImageService(
        proxy.uow,
        proxy.config,
        HttpTiler(
            proxy.config,
            client=httpx.AsyncClient(transport=httpx.MockTransport(upstream)),
        ),
    )
    try:
        page = await service.open_run_tiff_page(WS, proxy.artifact.id, page=0)
        assert page.read_thumbnail is not None
        thumb = await page.read_thumbnail(edge=1024)
    finally:
        await service.close()

    assert thumb == b"thumb-png"
    assert "/thumbnail?edge=1024" in requested


async def test_http_tiler_bounds_concurrent_window_reads(proxy: Harness) -> None:
    from grafy_api.ports.tiler import TiffSource

    active = 0
    peak = 0
    reached_limit = asyncio.Event()
    release = asyncio.Event()

    async def upstream(request: httpx.Request) -> httpx.Response:
        nonlocal active, peak
        active += 1
        peak = max(peak, active)
        if active == 2:
            reached_limit.set()
        await release.wait()
        active -= 1
        placement = {
            "col": int(request.url.params["col"]),
            "row": 0,
            "width": 1,
            "height": 1,
            "affine": None,
            "crs": None,
        }
        return httpx.Response(
            200,
            content=b"px",
            headers={
                "Content-Type": "image/png",
                "X-Grafy-Window": json.dumps(placement),
            },
        )

    tiler = HttpTiler(
        proxy.config,
        client=httpx.AsyncClient(transport=httpx.MockTransport(upstream)),
        max_in_flight_windows=2,
    )
    source = TiffSource("bucket", "a.tif", "a" * 64, 100, 0)
    try:
        tasks = [
            asyncio.create_task(
                tiler.read_window(source, col=index, row=0, width=1, height=1)
            )
            for index in range(5)
        ]
        await reached_limit.wait()
        # Let any waiting tasks attempt to acquire the semaphore before release.
        await asyncio.sleep(0)
        assert active == 2
        release.set()
        windows = await asyncio.gather(*tasks)
    finally:
        await tiler.close()

    assert peak == 2
    assert len(windows) == 5


async def test_masked_jpeg_pyramid_serves_png_tile_and_webp_card(
    proxy: Harness,
) -> None:
    from PIL import Image
    from grafy_api.features.artifacts.dependencies import artifact_thumbnail_service
    from grafy_api.features.artifacts.thumbnails.router import (
        router as thumbnail_router,
    )
    from apps.api.tests.features.artifacts.raster_support import make_masked

    harness = await make_masked(
        Image.new("RGB", (512, 512), "blue"), tile_format="jpg", max_level=1
    )
    proxy.app.include_router(thumbnail_router, prefix="/v1")
    proxy.app.dependency_overrides[artifact_image_service] = lambda: harness.images
    proxy.app.dependency_overrides[artifact_thumbnail_service] = (
        lambda: harness.thumbnails
    )
    api = proxy.client.endpoints.artifacts

    tile = await api.image_tile(
        workspace_id=WS, artifact_id=harness.virtual.id, z=1, x=0, y=0, extension="png"
    )
    card = await api.artifact_thumbnail(workspace_id=WS, artifact_id=harness.virtual.id)

    assert tile.status_code == card.status_code == 200
    assert tile.data.startswith(b"\x89PNG")
    assert card.data[8:12] == b"WEBP"


async def test_window_info_revalidates_older_and_different_frames(
    proxy: Harness,
) -> None:
    from PIL import Image
    from grafy_api.features.artifacts.images.targeting import stored_tiff_source
    from apps.api.tests.features.artifacts.raster_support import (
        make,
        store_window,
        tiler_config,
    )

    harness = await make(Image.new("RGB", (1024, 512)), [], max_level=10)
    left = await store_window(harness)
    right = await store_window(harness, col=512)
    proxy.app.dependency_overrides[artifact_image_service] = lambda: harness.images
    api = proxy.client.endpoints.artifacts
    old = stored_tiff_source(harness.tiff, page=0).get_etag(
        operation="info:georeference",
        edge=None,
        tiler_renderer_version=tiler_config().tiler_renderer_version,
    )

    first = await api.image_info(
        workspace_id=WS, artifact_id=left.id, headers={"If-None-Match": old}
    )

    assert first.status_code == 200
    assert first.data.frame and first.data.frame.col == 256

    second = await api.image_info(
        workspace_id=WS,
        artifact_id=right.id,
        headers={"If-None-Match": first.response.headers["etag"]},
    )

    assert second.status_code == 200
    assert second.data.frame and second.data.frame.col == 512
    assert second.response.headers["etag"] != first.response.headers["etag"]
