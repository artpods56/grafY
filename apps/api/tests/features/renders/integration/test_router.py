"""Headless render routes on a FastAPI app with overridden dependencies."""

import asyncio
from pathlib import Path
from uuid import UUID, uuid4

from fastapi import FastAPI
from fastapi.testclient import TestClient
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.features.renders.dependencies import (
    collaboration_service,
    project_room_hub,
    render_service,
    run_service,
)
from grafy_api.features.renders.models import (
    RENDER_HEADER,
    CanvasRenderMeta,
    PaneRenderMeta,
    ViewRenderMeta,
)
from grafy_api.features.renders.router import router as renders_router
from grafy_api.features.view_sessions.contracts import (
    SessionMissing,
    ViewInspection,
    ViewSessionCreateRequest,
)
from grafy_api.features.view_sessions.rules import open_inspection
from grafy_api.shared.auth_dependencies import identity_service, workspace_actor
from grafy_client.errors import error_body
from grafy_core.domain.collaboration import ProjectHead
from grafy_core.domain.errors import CapabilityDeniedError, NotFoundError
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspacePatPrincipal,
    WorkspaceRole,
)
from grafy_testkit.api.sdk import TestSDK

from apps.api.tests.features.renders.integration.render_support import (
    FakeRuns,
    Harness,
    decode,
    make_inspection,
    make_service,
    non_uniform,
    seed_table,
    view_of,
)
from apps.api.tests.features.renders.render_documents import (
    GRAPH_ID,
    OTHER_TOKEN_ID,
    OTHER_WORKSPACE_ID,
    PROJECT_ID,
    TOKEN_ID,
    USER_ID,
    WORKSPACE_ID,
)


class _FakeIdentity:
    def __init__(
        self, capabilities: frozenset[WorkspaceCapability] | None = None
    ) -> None:
        self._capabilities = capabilities

    async def authorize(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        capability: WorkspaceCapability,
    ) -> WorkspaceAccess:
        if workspace_id != WORKSPACE_ID:
            raise NotFoundError("workspace", str(workspace_id))
        if self._capabilities is not None and capability not in self._capabilities:
            raise CapabilityDeniedError(
                capability=capability.value,
                workspace_id=workspace_id,
                user_id=actor.user_id,
            )
        return WorkspaceAccess(
            actor=actor,
            workspace_id=workspace_id,
            membership=WorkspaceMembership(
                workspace_id=workspace_id,
                user_id=actor.user_id,
                role=WorkspaceRole.OWNER,
            ),
        )


class _FakeCollaboration:
    def __init__(self, head: ProjectHead | None) -> None:
        self._head = head

    async def get_head(
        self, *, actor: ActorContext, workspace_id: UUID, project_id: UUID
    ) -> ProjectHead:
        del actor
        if (
            workspace_id != WORKSPACE_ID
            or project_id != PROJECT_ID
            or self._head is None
        ):
            raise NotFoundError("project", str(project_id))
        return self._head


class _FakeHub:
    def __init__(self) -> None:
        self.inspections: dict[UUID, tuple[str | None, ViewInspection]] = {}

    async def view_inspection(
        self,
        workspace_id: UUID,
        project_id: UUID,
        session_id: UUID,
        *,
        credential_reference: str | None,
    ) -> ViewInspection:
        del workspace_id, project_id
        entry = self.inspections.get(session_id)
        if entry is None:
            raise SessionMissing
        owner, inspection = entry
        if credential_reference is not None and owner != credential_reference:
            raise SessionMissing
        return inspection


ALL_CAPS = frozenset(
    {WorkspaceCapability.VIEW_PROJECT, WorkspaceCapability.VIEW_ARTIFACTS}
)


def _route_client(
    tmp_path: Path,
    harness: Harness,
    *,
    identity: _FakeIdentity | None = None,
    actor: object | None = None,
    hub: _FakeHub | None = None,
    head: ProjectHead | None = None,
    runs: FakeRuns | None = None,
) -> TestClient:
    app = FastAPI()
    register_http_error_handlers(app)
    app.include_router(renders_router, prefix="/v1")
    app.dependency_overrides[identity_service] = lambda: identity or _FakeIdentity()
    app.dependency_overrides[workspace_actor] = (
        (lambda: actor)
        if actor is not None
        else (
            lambda: ActorContext(user_id=USER_ID, credential_reference="test-session")
        )
    )
    app.dependency_overrides[collaboration_service] = lambda: _FakeCollaboration(
        head if head is not None else harness.head
    )
    app.dependency_overrides[project_room_hub] = lambda: hub or _FakeHub()
    app.dependency_overrides[render_service] = lambda: harness.service
    app.dependency_overrides[run_service] = lambda: runs or FakeRuns({})
    return TestClient(app)


def _canvas_url(
    workspace_id: UUID = WORKSPACE_ID, project_id: UUID = PROJECT_ID
) -> str:
    return f"/v1/workspaces/{workspace_id}/projects/{project_id}/render"


def _view_url(view_id: str = "view-main") -> str:
    return f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}/views/{view_id}/render"


def _pane_url(view_id: str, pane_id: str) -> str:
    return (
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}"
        f"/views/{view_id}/panes/{pane_id}/render"
    )


def test_canvas_route_returns_png_with_render_header(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    client = _route_client(tmp_path, harness)
    api = TestSDK(client)
    response = api.renders.render_canvas(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        width=320,
        height=256,
    )
    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "image/png"
    assert response.headers["cache-control"] == "private, no-store"
    meta = CanvasRenderMeta.model_validate_json(response.headers[RENDER_HEADER])
    assert meta.kind == "canvas"
    assert meta.width == 320 and meta.height == 256
    assert meta.node_count == 2
    assert non_uniform(decode(response.content))

    focused = api.renders.render_canvas(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        width=320,
        height=256,
        node_ids=["b"],
    )
    assert focused.status_code == 200
    meta = CanvasRenderMeta.model_validate_json(focused.headers[RENDER_HEADER])
    assert meta.visible_node_ids == ("b",)

    framed = api.renders.render_canvas(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id=GRAPH_ID,
        width=320,
        height=256,
    )
    assert framed.status_code == 200
    meta = CanvasRenderMeta.model_validate_json(framed.headers[RENDER_HEADER])
    assert meta.graph_id == GRAPH_ID
    assert meta.visible_node_ids == ("a",)


def test_route_pixel_budget_413_and_invalid_edges_422(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    client = _route_client(tmp_path, harness)
    api = TestSDK(client)
    too_big = api.raw.get(_canvas_url(), params={"width": 1600, "height": 1300})
    assert too_big.status_code == 413
    detail = error_body(too_big).detail
    assert isinstance(detail, str)
    assert "pixel budget" in detail.lower()
    for params in ({"width": 100}, {"width": 1700}, {"height": 255}):
        response = api.raw.get(_canvas_url(), params=params)
        assert response.status_code == 422, params
    too_many = api.raw.get(
        _canvas_url(),
        params={"node_ids": [f"n{i}" for i in range(65)]},
    )
    assert too_many.status_code == 422


def test_route_authorization_and_tenancy_errors(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    # Missing VIEW_ARTIFACTS on the membership -> 403.
    client = _route_client(
        tmp_path,
        harness,
        identity=_FakeIdentity(frozenset({WorkspaceCapability.VIEW_PROJECT})),
    )
    api = TestSDK(client)
    response = api.raw.get(_canvas_url())
    assert response.status_code == 403
    # A PAT scoped without view_artifacts -> 403 at the scope intersection.
    pat_client = _route_client(
        tmp_path,
        harness,
        actor=WorkspacePatPrincipal(
            actor=ActorContext(user_id=USER_ID, credential_reference=f"pat:{TOKEN_ID}"),
            workspace_id=WORKSPACE_ID,
            capabilities=frozenset({WorkspaceCapability.VIEW_PROJECT}),
            token_id=TOKEN_ID,
        ),
    )

    forbidden = TestSDK(pat_client).raw.get(_canvas_url())

    assert forbidden.status_code == 403
    # Cross-workspace and unknown ids -> 404, never a hint.
    client = _route_client(tmp_path, harness)
    api = TestSDK(client)

    foreign_workspace = api.raw.get(_canvas_url(workspace_id=OTHER_WORKSPACE_ID))
    missing_project = api.raw.get(_canvas_url(project_id=uuid4()))

    assert foreign_workspace.status_code == 404
    assert missing_project.status_code == 404
    unknown_graph = (
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}/graphs/nope/render"
    )

    missing_graph = api.raw.get(unknown_graph)
    missing_view = api.raw.get(_view_url("view-nope"))
    missing_pane = api.raw.get(_pane_url("view-main", "nope"))

    assert missing_graph.status_code == 404
    assert missing_view.status_code == 404
    assert missing_pane.status_code == 404


def test_route_view_and_pane_with_session(tmp_path: Path) -> None:
    harness = make_service(tmp_path)

    async def seed() -> None:
        await seed_table(harness.uow, harness.storage, rows=5)

    asyncio.run(seed())
    hub = _FakeHub()
    view = view_of(harness.document, "view-main")
    inspection = make_inspection(view, active_pane_id="table-pane")
    hub.inspections[inspection.state.session_id] = (None, inspection)
    client = _route_client(tmp_path, harness, hub=hub)
    api = TestSDK(client)
    response = api.renders.render_view(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        view_id=view.id,
        width=320,
        height=256,
        session_id=inspection.state.session_id,
    )
    assert response.status_code == 200, response.text
    meta = ViewRenderMeta.model_validate_json(response.headers[RENDER_HEADER])
    assert meta.kind == "view"
    assert meta.session_id == inspection.state.session_id
    assert meta.active_pane_id == "table-pane"
    assert len(meta.panes) == 3

    pane_response = api.renders.render_pane(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        view_id=view.id,
        pane_id="table-pane",
        width=320,
        height=256,
        session_id=inspection.state.session_id,
    )
    assert pane_response.status_code == 200
    pane_meta = PaneRenderMeta.model_validate_json(pane_response.headers[RENDER_HEADER])
    assert pane_meta.kind == "pane"
    assert pane_meta.pane_id == "table-pane"
    assert pane_meta.content_kind == "table"


def test_route_session_missing_foreign_pat_and_changed_view(tmp_path: Path) -> None:
    harness = make_service(tmp_path)
    hub = _FakeHub()
    view = view_of(harness.document, "view-main")
    inspection = make_inspection(view)
    hub.inspections[inspection.state.session_id] = (f"pat:{TOKEN_ID}", inspection)
    # A different view object under the same id: the saved View changed.
    changed_view = view.model_copy(update={"title": "Renamed"})
    changed = open_inspection(changed_view, ViewSessionCreateRequest(view_id=view.id))
    hub.inspections[changed.state.session_id] = (None, changed)

    client = _route_client(tmp_path, harness, hub=hub)
    api = TestSDK(client)
    session_id = inspection.state.session_id
    # Unknown session -> 404.
    missing_session = api.raw.get(_view_url(), params={"session_id": str(uuid4())})

    assert missing_session.status_code == 404
    # Browser (no credential) may follow its own workspace session here.
    browser = api.renders.render_view(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        view_id=view.id,
        session_id=session_id,
    )
    assert browser.status_code == 200
    # A foreign PAT sees nothing of the session -> 404.
    foreign = WorkspacePatPrincipal(
        actor=ActorContext(
            user_id=USER_ID, credential_reference=f"pat:{OTHER_TOKEN_ID}"
        ),
        workspace_id=WORKSPACE_ID,
        capabilities=ALL_CAPS,
        token_id=OTHER_TOKEN_ID,
    )
    foreign_client = _route_client(tmp_path, harness, hub=hub, actor=foreign)

    foreign_session = TestSDK(foreign_client).raw.get(
        _view_url(), params={"session_id": str(session_id)}
    )

    assert foreign_session.status_code == 404
    # The owning PAT reads it.
    owner_client = _route_client(
        tmp_path,
        harness,
        hub=hub,
        actor=WorkspacePatPrincipal(
            actor=ActorContext(user_id=USER_ID, credential_reference=f"pat:{TOKEN_ID}"),
            workspace_id=WORKSPACE_ID,
            capabilities=ALL_CAPS,
            token_id=TOKEN_ID,
        ),
    )
    owner = TestSDK(owner_client).renders.render_view(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        view_id=view.id,
        session_id=session_id,
    )
    assert owner.status_code == 200
    # A session whose saved View changed -> 409.
    stale_session = api.raw.get(
        _view_url(), params={"session_id": str(changed.state.session_id)}
    )

    assert stale_session.status_code == 409


def test_route_busy_503_with_retry_after_and_timeout_504(tmp_path: Path) -> None:
    harness = make_service(tmp_path, acquire_timeout=0.0, slots=asyncio.Semaphore(0))
    client = _route_client(tmp_path, harness)
    response = TestSDK(client).raw.get(
        _canvas_url(), params={"width": 320, "height": 256}
    )
    assert response.status_code == 503
    assert response.headers["retry-after"] == "2"

    fast = make_service(tmp_path / "fast", timeout=0.0)
    timeout_client = _route_client(tmp_path / "fast", fast)
    response = TestSDK(timeout_client).raw.get(
        _canvas_url(), params={"width": 320, "height": 256}
    )
    assert response.status_code == 504


def test_openapi_operation_ids_are_unchanged() -> None:
    app = FastAPI()
    app.include_router(renders_router, prefix="/v1")
    schema = app.openapi()
    graph = "/v1/workspaces/{workspace_id}/projects/{project_id}"
    expected = {
        graph
        + "/render": "render_canvas_v1_workspaces__workspace_id__projects__project_id__render_get",
        graph
        + "/views/{view_id}/render": "render_view_v1_workspaces__workspace_id__projects__project_id__views__view_id__render_get",
        graph
        + "/views/{view_id}/panes/{pane_id}/render": "render_pane_v1_workspaces__workspace_id__projects__project_id__views__view_id__panes__pane_id__render_get",
    }
    for path, operation_id in expected.items():
        assert schema["paths"][path]["get"]["operationId"] == operation_id
