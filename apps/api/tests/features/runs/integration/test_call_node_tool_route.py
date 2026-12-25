"""Calling one node as a tool over HTTP (issue #404).

Arguments and scalar config overrides compute a temporary copy. The copy is
cached by fingerprint. The graph's live instance pointer does not move, and a
setting the node does not publish as a config input is refused.
"""

import asyncio
from collections.abc import AsyncIterator, Collection
from pathlib import Path
from types import SimpleNamespace
from typing import cast
from unittest.mock import AsyncMock
from uuid import UUID

import httpx
import pytest
from fastapi import FastAPI
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.bootstrap.families import build_application_registry
from grafy_api.bootstrap.workbench import build_workbench_components
from grafy_api.features.artifacts.images.service import ArtifactImageService
from grafy_api.features.runs.dependencies import (
    ArgumentArtifacts,
    artifact_authoring_service,
    artifact_content_service,
    run_service,
)
from grafy_api.features.runs.facts import ApplicationFactsFactory
from grafy_api.features.runs.router import router
from grafy_api.features.runs.service import RunService
from grafy_api.shared.auth_dependencies import identity_service, workspace_actor
from grafy_api.shared.project_scope import project_in_workspace
from grafy_client import GrafyClient, wire
from grafy_client.errors import error_body
from grafy_core.artifacts import ArtifactObject, ArtifactRef
from grafy_core.contracts.ocr import TiffPage
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspacePatPrincipal,
    WorkspaceRole,
)
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.project import ProjectDocument
from grafy_core.plugins import PluginRegistry
from grafy_core.ports.node_secrets import ResolvedNodeSecret
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_plugin_ai.litellm_ocr.craft import CraftDetector
from grafy_testkit.api.run_harness import (
    ARTIFACT_ID,
    LIVE_OPERATOR,
    OTHER_WORKSPACE_ID,
    PROJECT_ID,
    WORKSPACE_ID,
    FakeProjectDocumentSource,
    FakeResultStoreFactory,
    FakeRunEvents,
    FakeSecretRevisionResolver,
    FakeUnitOfWorkFactory,
    RunServiceHarness,
    caller_graph,
    child_graph,
    graph,
    harness,
    live_node,
    secret_node,
)
from grafy_testkit.api.sdk import asgi_client
from grafy_testkit.kernel.builders import make_edge, make_node, make_origin
from grafy_workbench.implementation_identity import RegistryImplementationDigests
from pydantic import JsonValue, SecretStr

VIEWER = UUID(int=0xA3)
TOKEN = UUID(int=0xB1)
FOREIGN_ID = UUID("00000000-0000-0000-0000-000000000d99")
MISSING_ID = UUID("00000000-0000-0000-0000-000000000d98")

type RouteSetup = tuple[GrafyClient, RunServiceHarness, FastAPI]


class Identity:
    """Membership for the capability check that follows a PAT scope check."""

    def __init__(self, role: WorkspaceRole = WorkspaceRole.EDITOR) -> None:
        self.role = role

    async def authorize(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        capability: WorkspaceCapability,
    ) -> WorkspaceAccess:
        access = WorkspaceAccess(
            actor=actor,
            workspace_id=workspace_id,
            membership=WorkspaceMembership(
                workspace_id=workspace_id,
                user_id=actor.user_id,
                role=self.role,
            ),
        )
        access.require(capability)
        return access


class WorkspaceArtifacts:
    """Artifact ids this Workspace holds. Another Workspace's ids are absent."""

    def __init__(self) -> None:
        self.rows = {
            (WORKSPACE_ID, ARTIFACT_ID): object(),
            (OTHER_WORKSPACE_ID, FOREIGN_ID): object(),
        }

        self.batches: list[tuple[UUID, tuple[UUID, ...]]] = []

    async def get_many(
        self, workspace_id: UUID, artifact_ids: Collection[UUID]
    ) -> dict[UUID, object]:
        self.batches.append((workspace_id, tuple(artifact_ids)))
        return {
            key: self.rows[workspace_id, key]
            for key in artifact_ids
            if (workspace_id, key) in self.rows
        }


def _call_url(graph_id: str, node_id: str) -> str:
    return (
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}"
        f"/graphs/{graph_id}/nodes/{node_id}/call"
    )


def _ref(artifact_id: UUID, *, content_hash: str = "hash-one") -> dict[str, object]:
    return {
        "artifact_id": str(artifact_id),
        "artifact_type": "scalar.integer",
        "schema_version": 1,
        "content_hash": content_hash,
    }


def _argument(
    artifact_id: UUID = ARTIFACT_ID,
    *,
    port: str = "value",
    content_hash: str = "hash-one",
) -> dict[str, object]:
    return {"to_port": port, "value": _ref(artifact_id, content_hash=content_hash)}


def _app(
    service: RunService, artifacts: WorkspaceArtifacts | ArgumentArtifacts
) -> FastAPI:
    app = FastAPI()
    app.include_router(router, prefix="/v1")
    app.dependency_overrides[run_service] = lambda: service
    app.dependency_overrides[project_in_workspace] = lambda: SimpleNamespace(
        workspace_id=WORKSPACE_ID, id=PROJECT_ID
    )
    app.dependency_overrides[identity_service] = lambda: Identity()
    app.dependency_overrides[workspace_actor] = lambda: ActorContext(user_id=VIEWER)
    app.dependency_overrides[artifact_content_service] = lambda: artifacts
    app.dependency_overrides[artifact_authoring_service] = lambda: None
    register_http_error_handlers(app)
    return app


async def _client_for(service: RunServiceHarness) -> AsyncIterator[RouteSetup]:
    app = _app(service.service, WorkspaceArtifacts())
    async with asgi_client(app) as client:
        yield client, service, app
    await service.close()


@pytest.fixture
async def setup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[RouteSetup]:
    service = harness(
        tmp_path,
        monkeypatch,
        project=ProjectDocument(graphs=(graph("main", [live_node("detect")]),)),
        registers=(LIVE_OPERATOR,),
    )
    async for item in _client_for(service):
        yield item


@pytest.fixture
async def calls(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[RouteSetup]:
    service = harness(
        tmp_path,
        monkeypatch,
        project=ProjectDocument(
            graphs=(
                caller_graph("call-a"),
                child_graph(),
            )
        ),
    )
    async for item in _client_for(service):
        yield item


def _detail(response: httpx.Response) -> dict[str, object]:
    body = cast(object, response.json())
    assert isinstance(body, dict)
    payload = cast(dict[str, object], body)
    result = dict(payload)
    if "rejection_code" in payload:
        result["code"] = payload["rejection_code"]
    if isinstance(payload.get("detail"), str):
        result["message"] = payload["detail"]
    return result


async def test_a_call_caches_the_override_and_leaves_the_live_pointer(
    setup: RouteSetup,
) -> None:
    client, service, _app_ = setup
    run = await service.start()
    await service.running("detect")
    service.release("detect")
    await service.finished(run.id)
    key = InstanceKey(
        project_id=str(PROJECT_ID), graph_id="main", call_path=(), node_id="detect"
    )
    pointer = await service.store.get_pointer(key)
    assert pointer is not None
    saved = service.documents.document.graphs[0].document.nodes[0].config_dict()

    body = {
        "arguments": [_argument(content_hash="hash-tool")],
        "config_overrides": {"page": 2, "width": 4, "scope": "tool"},
    }
    first = await client.endpoints.runs.call_node_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id="main",
        node_id="detect",
        body=wire.CallNodeToolRequest.model_validate(body),
    )
    second = await client.endpoints.runs.call_node_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id="main",
        node_id="detect",
        body=wire.CallNodeToolRequest.model_validate(body),
    )
    other = await client.endpoints.runs.call_node_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id="main",
        node_id="detect",
        body=wire.CallNodeToolRequest.model_validate(
            {
                "arguments": [_argument(content_hash="hash-tool")],
                "config_overrides": {"page": 3},
            }
        ),
    )

    assert first.status_code == 200
    payload = first.data
    assert payload.fingerprint != pointer.last_result_fingerprint
    output = payload.outputs["result"]
    assert isinstance(output, wire.ArtifactRef)
    assert output.artifact_id == ARTIFACT_ID
    assert second.status_code == 200
    assert second.data.fingerprint == payload.fingerprint
    assert other.status_code == 200
    assert other.data.fingerprint != payload.fingerprint
    # Start, the cached call, and the other page. The repeat does not run.
    assert service.runner.calls == ["detect", "detect", "detect"]

    current_pointer = await service.store.get_pointer(key)

    assert current_pointer == pointer
    assert service.documents.document.graphs[0].document.nodes[0].config_dict() == saved
    listed = await service.service.list_runs(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID
    )
    assert [row.id for row in listed] == [run.id]

    stored_result = await service.store.get_result(payload.fingerprint)

    assert stored_result is not None


@pytest.mark.parametrize(
    "field_name",
    ["base_url", "credential", "pages", "entries", "no_such_field"],
)
async def test_an_override_outside_config_inputs_is_rejected(
    setup: RouteSetup, field_name: str
) -> None:
    client, service, _app_ = setup
    value: object = "many" if field_name == "pages" else "https://elsewhere.test"

    response = await client.raw.post(
        _call_url("main", "detect"),
        json={"config_overrides": {field_name: value}},
    )

    assert response.status_code == 422
    detail = _detail(response)
    assert detail["code"] == "invalid_config_override"
    assert detail["field"] == field_name
    assert detail["node_id"] == "detect"
    assert service.runner.calls == []


@pytest.mark.parametrize("page", [0, "wide"])
async def test_an_override_the_config_model_rejects_is_422(
    setup: RouteSetup, page: object
) -> None:
    client, service, _app_ = setup

    response = await client.raw.post(
        _call_url("main", "detect"),
        json={"config_overrides": {"page": page}},
    )

    assert response.status_code == 422
    detail = _detail(response)
    assert detail["code"] == "invalid_config_override"
    assert detail["field"] == "page"
    assert service.runner.calls == []


@pytest.mark.parametrize("artifact_id", [FOREIGN_ID, MISSING_ID])
async def test_an_artifact_from_another_workspace_is_not_found(
    setup: RouteSetup, artifact_id: UUID
) -> None:
    client, service, _app_ = setup

    response = await client.raw.post(
        _call_url("main", "detect"),
        json={"arguments": [_argument(artifact_id)]},
    )

    assert response.status_code == 404
    detail = error_body(response).detail
    assert isinstance(detail, str)
    assert detail == "Artifact not found"
    assert service.runner.calls == []


async def test_a_foreign_artifact_inside_a_sequence_is_not_found(
    setup: RouteSetup,
) -> None:
    client, service, app = setup
    artifacts = WorkspaceArtifacts()
    app.dependency_overrides[artifact_content_service] = lambda: artifacts

    response = await client.raw.post(
        _call_url("main", "detect"),
        json={
            "arguments": [
                {
                    "to_port": "value",
                    "value": {
                        "artifact_type": "scalar.integer",
                        "schema_version": 1,
                        "item_refs": [
                            _ref(ARTIFACT_ID),
                            _ref(ARTIFACT_ID),
                            _ref(FOREIGN_ID),
                        ],
                    },
                }
            ]
        },
    )

    assert artifacts.batches == [(WORKSPACE_ID, (ARTIFACT_ID, FOREIGN_ID))]
    assert response.status_code == 404
    detail = error_body(response).detail
    assert isinstance(detail, str)
    assert detail == "Artifact not found"
    assert service.runner.calls == []


async def test_a_viewer_cannot_call_a_node(setup: RouteSetup) -> None:
    client, service, app = setup
    app.dependency_overrides[identity_service] = lambda: Identity(WorkspaceRole.VIEWER)

    response = await client.raw.post(
        _call_url("main", "detect"),
        json={"config_overrides": {"page": 2}},
    )

    assert response.status_code == 403
    assert service.runner.calls == []


@pytest.mark.parametrize(
    "capabilities",
    [
        frozenset({WorkspaceCapability.VIEW_PROJECT}),
        frozenset({WorkspaceCapability.START_RUN}),
    ],
)
async def test_a_token_missing_either_capability_cannot_call(
    setup: RouteSetup, capabilities: frozenset[WorkspaceCapability]
) -> None:
    client, service, app = setup
    app.dependency_overrides[workspace_actor] = lambda: WorkspacePatPrincipal(
        actor=ActorContext(user_id=VIEWER),
        workspace_id=WORKSPACE_ID,
        capabilities=capabilities,
        token_id=TOKEN,
    )

    response = await client.raw.post(
        _call_url("main", "detect"),
        json={"config_overrides": {"page": 2}},
    )

    assert response.status_code == 403
    assert service.runner.calls == []


async def test_a_failing_call_is_422(setup: RouteSetup) -> None:
    client, _service, _app_ = setup
    _service.runner.fail_with("detect", "the table has no such column")
    _service.release("detect")

    response = await client.raw.post(
        _call_url("main", "detect"),
        json={"config_overrides": {"page": 2}},
    )

    assert response.status_code == 422
    detail = _detail(response)
    assert detail["code"] == "tool_call_failed"
    assert "no such column" in str(detail["message"])


async def test_cancelling_the_request_withdraws_the_call(setup: RouteSetup) -> None:
    client, service, _app_ = setup
    task = asyncio.create_task(
        client.endpoints.runs.call_node_tool(
            workspace_id=WORKSPACE_ID,
            project_id=PROJECT_ID,
            graph_id="main",
            node_id="detect",
            body=wire.CallNodeToolRequest.model_validate(
                {"config_overrides": {"page": 2}}
            ),
        )
    )
    await service.running("detect")
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task

    async with asyncio.timeout(10):
        while "detect" not in service.runner.cancelled:
            await asyncio.sleep(0)


@pytest.mark.parametrize(
    ("graph_id", "node_id", "code"),
    [("missing", "detect", "unknown_graph"), ("main", "ghost", "unknown_target")],
)
async def test_a_missing_graph_or_node_is_404(
    setup: RouteSetup, graph_id: str, node_id: str, code: str
) -> None:
    client, service, _app_ = setup

    response = await client.raw.post(_call_url(graph_id, node_id), json={})

    assert response.status_code == 404
    assert _detail(response)["code"] == code
    assert service.runner.calls == []


async def test_a_call_node_rejects_config_overrides(calls: RouteSetup) -> None:
    client, service, _app_ = calls

    response = await client.raw.post(
        _call_url("main", "call-a"),
        json={"config_overrides": {"page": 2}},
    )

    assert response.status_code == 422
    detail = _detail(response)
    assert detail["code"] == "invalid_config_override"
    assert detail["field"] == "page"
    assert detail["node_id"] == "call-a"
    assert service.runner.calls == []


async def test_a_call_node_runs_on_arguments_without_moving_inner_pointers(
    calls: RouteSetup,
) -> None:
    client, service, _app_ = calls
    run = await service.start()
    await service.running("f")
    service.release("f")
    await service.complete("seen-by-call-a", run_id=run.id)
    key = InstanceKey(
        project_id=str(PROJECT_ID),
        graph_id="child",
        call_path=("call-a",),
        node_id="f",
    )
    pointer = await service.store.get_pointer(key)
    assert pointer is not None

    body = {"arguments": [_argument(content_hash="hash-tool")]}
    first = await client.endpoints.runs.call_node_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id="main",
        node_id="call-a",
        body=wire.CallNodeToolRequest.model_validate(body),
    )
    calls_after = list(service.runner.calls)
    second = await client.endpoints.runs.call_node_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id="main",
        node_id="call-a",
        body=wire.CallNodeToolRequest.model_validate(body),
    )

    assert first.status_code == 200
    assert second.status_code == 200
    assert second.data.fingerprint == first.data.fingerprint
    # The fake runner stores its output under ``result``, not ``value``.
    assert first.data.outputs == {}
    assert service.runner.calls == calls_after
    assert calls_after.count("f") == 2
    assert calls_after.count("seen-by-call-a") == 1

    updated_pointer = await service.store.get_pointer(key)
    stored_result = await service.store.get_result(first.data.fingerprint)

    assert updated_pointer == pointer
    assert stored_result is not None


async def test_a_call_node_with_a_connection_its_graph_lost_is_422(
    calls: RouteSetup,
) -> None:
    client, service, _app_ = calls
    service.documents.edit(
        service.documents.document.replace_graph_document(
            "child", graph("child", [secret_node("f"), secret_node("g")]).document
        )
    )

    response = await client.raw.post(_call_url("main", "call-a"), json={})

    assert response.status_code == 422
    detail = _detail(response)
    assert detail["code"] == "invalid_document"
    assert detail["node_id"] == "call-a"
    assert "has no input 'value'" in str(detail["message"])
    assert service.runner.calls == []


async def test_a_call_node_refuses_an_output_its_graph_does_not_expose(
    calls: RouteSetup,
) -> None:
    client, service, _app_ = calls

    response = await client.raw.post(
        _call_url("main", "call-a"),
        json={"outputs": ["r"]},
    )

    assert response.status_code == 404
    detail = _detail(response)
    assert detail["code"] == "unknown_target"
    assert detail["node_id"] == "call-a"
    assert service.runner.calls == []


type TiffRoute = tuple[GrafyClient, InMemoryUnitOfWork, ArtifactObject, ArtifactObject]


@pytest.fixture(scope="module")
def tiff_registry() -> tuple[PluginRegistry, RegistryImplementationDigests]:
    registry = build_application_registry()
    return registry, RegistryImplementationDigests.from_registry(
        registry, uv_lock=Path(__file__).resolve().parents[6] / "uv.lock"
    )


@pytest.fixture
async def tiff_route(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    tiff_registry: tuple[PluginRegistry, RegistryImplementationDigests],
) -> AsyncIterator[TiffRoute]:
    """Real planner, runtime and argument storage with local pixel and detector doubles."""
    source = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="file.tiff",
        schema_version=1,
        content_type="image/tiff",
        sha256="a" * 64,
    )
    raster = ArtifactObject(
        workspace_id=WORKSPACE_ID,
        artifact_type="image.virtual_raster",
        schema_version=1,
        content_type="application/json",
        inline_payload={"source": source.ref().model_dump(mode="json")},
        sha256="b" * 64,
    )
    uow = InMemoryUnitOfWork()
    async with uow:
        await uow.artifacts.add(source)
        await uow.artifacts.add(raster)
        await uow.commit()

    async def open_page(
        self: ArtifactImageService, workspace_id: UUID, artifact_id: UUID, *, page: int
    ) -> TiffPage:
        assert workspace_id == WORKSPACE_ID

        return TiffPage(
            900,
            600,
            AsyncMock(return_value=b"pixels"),
            "a" * 64,
            page,
            source_ref=source.ref(),
            affine=(0.01, 0, 0, 0, -0.01, 10),
            crs="EPSG:4326",
        )

    monkeypatch.setattr(ArtifactImageService, "open_run_tiff_page", open_page)
    monkeypatch.setattr(CraftDetector, "detect", AsyncMock(return_value=[]))
    secrets = AsyncMock()
    secrets.resolve_secret.return_value = SecretStr("test")
    secrets.resolve_secret_with_config.return_value = ResolvedNodeSecret(
        SecretStr("test")
    )
    registry, digests = tiff_registry
    components = build_workbench_components(
        plugin_registry=registry,
        workspace=tmp_path,
        unit_of_work=uow,
        node_secrets=secrets,
    )
    features, _ = await components.artifact_authoring.create(
        WORKSPACE_ID,
        artifact_type="geo.feature_collection",
        schema_version=1,
        author_id=UUID(int=7),
        authored_by="user",
        payload={
            "source_name": "mask",
            "bounds": [0, 4, 9, 10],
            "features": [
                {
                    "type": "Feature",
                    "properties": {},
                    "geometry": {
                        "type": "Polygon",
                        "coordinates": [[[0, 4], [9, 4], [9, 10], [0, 10], [0, 4]]],
                    },
                }
            ],
        },
    )
    definition = graph(
        "main",
        [
            make_node("mask", operator_id="gis.raster.mask"),
            make_node("preprocess", operator_id="image.preprocess"),
            make_node(
                "split",
                operator_id="ocr.split_tiff_windows",
                operator_version=2,
                config={"tile_width": 600},
            ),
            make_node(
                "pick",
                operator_id="sequence.item_at",
                bindings=[("T", "image.virtual_raster", 1)],
                config={"index": 1},
            ),
            make_node(
                "select",
                operator_id="image.select_tiff_window",
                config={
                    "scope": "Selected area",
                    "col": 620,
                    "row": 20,
                    "width": 200,
                    "height": 120,
                },
            ),
            make_node(
                "resplit", operator_id="ocr.split_tiff_windows", operator_version=2
            ),
            make_node("craft", operator_id="ocr.craft_provider"),
            make_node(
                "detect",
                operator_id="ocr.detect_tiff_text",
                operator_version=2,
                config={"strategy": "Single crop"},
            ),
            make_node(
                "mapped",
                operator_id="ocr.detect_tiff_text",
                operator_version=2,
                config={"strategy": "Single crop"},
            ),
        ],
        edges=[
            make_edge("items", "split", "pick", from_port="windows", to_port="items"),
            make_edge("masked", "mask", "split", from_port="raster", to_port="window"),
            make_edge("one", "pick", "preprocess", from_port="item", to_port="tiff"),
            make_edge(
                "filtered", "preprocess", "select", from_port="tiff", to_port="tiff"
            ),
            make_edge(
                "again", "select", "resplit", from_port="window", to_port="window"
            ),
            make_edge("area", "select", "detect", from_port="window", to_port="window"),
            make_edge(
                "all",
                "split",
                "mapped",
                from_port="windows",
                to_port="window",
                collection_mode="map",
            ),
            make_edge(
                "engine", "craft", "detect", from_port="detector", to_port="detector"
            ),
            make_edge(
                "other", "craft", "mapped", from_port="detector", to_port="detector"
            ),
        ],
        origins=[
            make_origin("input", "mask", to_port="raster", value=source.ref()),
            make_origin("features", "mask", to_port="features", value=features.ref()),
        ],
    )
    service = RunService(
        documents=FakeProjectDocumentSource(ProjectDocument(graphs=(definition,))),
        uow_factory=FakeUnitOfWorkFactory(),
        result_store_factory=FakeResultStoreFactory(),
        facts=ApplicationFactsFactory(
            registry=registry,
            digests=digests,
            secrets=FakeSecretRevisionResolver(),
        ),
        runners=components.runner_factory,
        events=FakeRunEvents(),
        concurrency=2,
        service_operators=registry.service_operators,
        registry=registry,
    )
    app = _app(service, components.artifact_content)
    app.dependency_overrides[artifact_authoring_service] = (
        lambda: components.artifact_authoring
    )
    try:
        async with asgi_client(app) as client:
            yield client, uow, source, raster
    finally:
        await service.close()


@pytest.mark.parametrize("target", ["detect", "resplit", "mapped"])
async def test_window_edges_through_the_runner(
    tiff_route: TiffRoute, target: str
) -> None:
    client, uow, source, _ = tiff_route

    response = await client.endpoints.runs.call_node_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id="main",
        node_id=target,
        body=wire.CallNodeToolRequest(),
    )

    output = response.data.outputs["windows" if target == "resplit" else "regions"]
    refs = (
        output.item_refs if isinstance(output, wire.ArtifactRefSequence) else [output]
    )
    areas: list[object] = []
    async with uow:
        for ref in refs:
            item = await uow.artifacts.get(WORKSPACE_ID, ref.artifact_id)
            assert item is not None and item.inline_payload is not None
            assert item.inline_payload["source"] == source.ref().model_dump(mode="json")
            descriptor = item.inline_payload
            if target != "resplit":
                selected = await uow.artifacts.get(
                    WORKSPACE_ID,
                    ArtifactRef.model_validate(descriptor["raster"]).artifact_id,
                )
                assert selected is not None and selected.inline_payload is not None
                descriptor = selected.inline_payload
                assert descriptor["window"] == item.inline_payload["window"]
            assert descriptor["source"] == source.ref().model_dump(mode="json")
            assert (
                isinstance(descriptor["masks"], list) and len(descriptor["masks"]) == 1
            )
            assert bool(descriptor["steps"]) == (target != "mapped")
            areas.append(item.inline_payload["window"])
    if target == "mapped":
        assert areas == [
            dict(page=0, col=0, row=0, width=600, height=600),
            dict(page=0, col=600, row=0, width=300, height=600),
        ]
    else:
        assert areas == [dict(page=0, col=620, row=20, width=200, height=120)]


async def test_live_inline_then_stored_window(tiff_route: TiffRoute) -> None:
    client, uow, source, _ = tiff_route
    area: dict[str, JsonValue] = dict(page=3, col=40, row=20, width=200, height=120)
    inline = wire.InlineToolArgument(
        artifact_type="image.virtual_raster",
        payload={
            "source": source.ref().model_dump(mode="json"),
            "steps": [{"transform_id": "image.grayscale"}],
            "window": area,
        },
    )

    split = await client.endpoints.runs.call_node_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id="main",
        node_id="split",
        body=wire.CallNodeToolRequest(
            arguments=[wire.CallNodeToolArgument(to_port="window", inline=inline)]
        ),
    )

    windows = split.data.outputs["windows"]
    assert isinstance(windows, wire.ArtifactRefSequence)
    assert len(windows.item_refs) == 1

    for argument in (
        wire.CallNodeToolArgument(to_port="window", value=windows.item_refs[0]),
        wire.CallNodeToolArgument(to_port="window", inline=inline),
    ):
        detected = await client.endpoints.runs.call_node_tool(
            workspace_id=WORKSPACE_ID,
            project_id=PROJECT_ID,
            graph_id="main",
            node_id="detect",
            body=wire.CallNodeToolRequest(arguments=[argument]),
        )

        result = detected.data.outputs["regions"]
        assert isinstance(result, wire.ArtifactRef)
        async with uow:
            item = await uow.artifacts.get(WORKSPACE_ID, result.artifact_id)
        assert item is not None and item.inline_payload is not None
        assert item.inline_payload["window"] == area
        assert item.inline_payload["raster"] is not None


@pytest.mark.parametrize("target", ["split", "detect"])
@pytest.mark.parametrize("virtual", [False, True])
async def test_live_scan_defaults_to_full_first_page(
    tiff_route: TiffRoute, target: str, virtual: bool
) -> None:
    client, uow, source, raster = tiff_route
    scan = raster if virtual else source
    argument = wire.CallNodeToolArgument(
        to_port="window", value=wire.ArtifactRef.model_validate(scan.ref().model_dump())
    )

    response = await client.endpoints.runs.call_node_tool(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id="main",
        node_id=target,
        body=wire.CallNodeToolRequest(arguments=[argument]),
    )

    output = response.data.outputs["windows" if target == "split" else "regions"]
    refs = (
        output.item_refs if isinstance(output, wire.ArtifactRefSequence) else [output]
    )
    areas: list[object] = []
    async with uow:
        for ref in refs:
            item = await uow.artifacts.get(WORKSPACE_ID, ref.artifact_id)
            assert item is not None and item.inline_payload is not None
            assert item.inline_payload["source"] == source.ref().model_dump(mode="json")
            assert item.inline_payload.get("raster") is None
            areas.append(item.inline_payload["window"])
    if target == "split":
        assert areas == [
            dict(page=0, col=0, row=0, width=600, height=600),
            dict(page=0, col=600, row=0, width=300, height=600),
        ]
    else:
        assert areas == [dict(page=0, col=0, row=0, width=900, height=600)]
