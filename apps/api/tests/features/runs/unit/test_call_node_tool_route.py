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
from uuid import UUID

import httpx
import pytest
from fastapi import FastAPI
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.features.runs.dependencies import (
    artifact_authoring_service,
    artifact_content_service,
    run_service,
)
from grafy_api.features.runs.router import router
from grafy_api.shared.auth_dependencies import identity_service, workspace_actor
from grafy_api.shared.project_scope import project_in_workspace
from grafy_client import GrafyClient, wire
from grafy_client.errors import error_body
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
from grafy_testkit.api.run_harness import (
    ARTIFACT_ID,
    LIVE_OPERATOR,
    OTHER_WORKSPACE_ID,
    PROJECT_ID,
    WORKSPACE_ID,
    RunServiceHarness,
    caller_graph,
    child_graph,
    graph,
    harness,
    live_node,
)
from grafy_testkit.api.sdk import asgi_client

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


def _app(service: RunServiceHarness, artifacts: WorkspaceArtifacts) -> FastAPI:
    app = FastAPI()
    app.include_router(router, prefix="/v1")
    app.dependency_overrides[run_service] = lambda: service.service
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
    app = _app(service, WorkspaceArtifacts())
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
    detail = cast(object, body["detail"])
    assert isinstance(detail, dict)
    return cast(dict[str, object], detail)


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
    await service.running("in")
    service.release("in")
    await service.running("f")
    service.release("f")
    await service.running("out")
    service.release("out")
    await service.complete("seen-by-call-a", run_id=run.id)
    keys = [
        InstanceKey(
            project_id=str(PROJECT_ID),
            graph_id="child",
            call_path=("call-a",),
            node_id=node_id,
        )
        for node_id in ("in", "f", "out")
    ]
    pointers = [await service.store.get_pointer(key) for key in keys]
    assert all(pointer is not None for pointer in pointers)

    body = {"arguments": [_argument(port="x", content_hash="hash-tool")]}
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
    # The fake runner stores the boundary output under ``result``, not ``value``.
    assert first.data.outputs == {}
    assert service.runner.calls == calls_after
    assert calls_after.count("in") == 2
    assert "seen-by-call-a" in calls_after
    assert calls_after.count("seen-by-call-a") == 1

    updated_pointers = [await service.store.get_pointer(key) for key in keys]
    stored_result = await service.store.get_result(first.data.fingerprint)

    assert updated_pointers == pointers
    assert stored_result is not None
