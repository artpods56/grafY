from collections.abc import AsyncIterator
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

import pytest
from fastapi import FastAPI
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.features.artifacts.authoring import ArtifactAuthoringService
from grafy_api.features.artifacts.content import ArtifactContentService
from grafy_api.features.artifacts.mutations import ArtifactMutations
from grafy_api.features.library.dependencies import library_service
from grafy_api.features.library.router import router
from grafy_api.features.library.service import LibraryService
from grafy_api.shared.auth_dependencies import identity_service, workspace_actor
from grafy_client import GrafyClient, wire
from grafy_core.artifacts import ArtifactObject, ArtifactRefSequence
from grafy_core.contracts.artifacts import TEXT_VALUE
from grafy_core.domain.collaboration import ProjectHead
from grafy_core.domain.graph_documents import (
    CanvasNode,
    GraphPoint,
)
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspaceRole,
)
from grafy_core.kernel.project import (
    CALL_NODE_KIND,
    CanvasDocument,
)
from grafy_core.kernel.registry_ports import RegistryPortResolver
from grafy_core.plugins import PluginRegistry
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_storage import LocalFileObjectStore
from grafy_testkit.api.sdk import asgi_client
from grafy_testkit.kernel.builders import make_graph
from grafy_workbench.value.plugin import VALUE

WORKSPACE = UUID(int=401)
PROJECT = UUID(int=402)
FINGERPRINT = "a" * 64


class Identity:
    role = WorkspaceRole.EDITOR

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
                workspace_id=workspace_id, user_id=actor.user_id, role=self.role
            ),
        )
        access.require(capability)
        return access


@dataclass
class LibrarySetup:
    client: GrafyClient
    uow: InMemoryUnitOfWork
    identity: Identity
    artifact: ArtifactObject


@pytest.fixture
async def library(tmp_path: Path) -> AsyncIterator[LibrarySetup]:
    uow = InMemoryUnitOfWork()
    artifact = ArtifactObject(
        workspace_id=WORKSPACE,
        artifact_type="scalar.integer",
        schema_version=1,
        content_type="application/json",
        storage_backend="inline",
        inline_payload={"value": 7},
    )
    head = ProjectHead(
        workspace_id=WORKSPACE,
        project_id=PROJECT,
        room_epoch=UUID(int=403),
        collaboration_sequence=9,
        checkpoint_sequence=0,
        checkpoint_revision=1,
        name="Project title",
        document=CanvasDocument(
            graphs=(make_graph("main", name="Main"),),
            nodes=(
                CanvasNode(
                    id="value",
                    graph_id="main",
                    kind="builtin",
                    operator_id="value.integer",
                    operator_version=1,
                    config={"value": 999},
                    position=GraphPoint(x=0, y=0),
                ),
                CanvasNode(
                    id="loose",
                    kind="builtin",
                    operator_id="value.integer",
                    operator_version=1,
                    config={"value": 999},
                    position=GraphPoint(x=0, y=400),
                ),
            ),
        ),
    )
    async with uow as uow:
        await uow.artifacts.add(artifact)
        await uow.collaboration.add_head(head)
        await uow.results.put_result_if_absent(
            WORKSPACE,
            FINGERPRINT,
            {"value": artifact.ref()},
            created_at=datetime.now(UTC),
        )
        await uow.commit()
    storage = LocalFileObjectStore(tmp_path)
    specs = {(TEXT_VALUE.key.id, TEXT_VALUE.key.schema_version): TEXT_VALUE}
    registry = PluginRegistry()
    registry.install(VALUE)
    service = LibraryService(
        uow,
        ArtifactContentService(uow, storage, specs),
        specs,
        artifact_removal=ArtifactMutations(),
        ports=RegistryPortResolver(registry),
    )
    identity = Identity()
    app = FastAPI()
    app.include_router(router, prefix="/v1")
    app.dependency_overrides[library_service] = lambda: service
    app.dependency_overrides[identity_service] = lambda: identity
    app.dependency_overrides[workspace_actor] = lambda: ActorContext(
        user_id=UUID(int=404)
    )

    register_http_error_handlers(app)
    async with asgi_client(app) as client:
        yield LibrarySetup(client, uow, identity, artifact)


async def test_saves_exact_prior_result_without_requiring_current_freshness(
    library: LibrarySetup,
) -> None:
    response = (
        await library.client.endpoints.library.save_library_artifact_from_instance(
            workspace_id=WORKSPACE,
            body=wire.SaveInstanceArtifactRequest(
                project_id=PROJECT,
                node_id="value",
                result_fingerprint=FINGERPRINT,
                output_port="value",
                name="Saved previous value",
            ),
        )
    )

    async with library.uow as uow:
        result = await uow.results.get_result(WORKSPACE, FINGERPRINT)
        stored = await uow.artifacts.get(WORKSPACE, library.artifact.id)

    assert response.status_code == 200, response.text
    item = response.data
    assert item.artifact.artifact_id == library.artifact.id
    assert item.provenance.source == "instance"
    assert item.provenance.result_fingerprint == FINGERPRINT
    assert item.provenance.project_id == PROJECT
    assert item.provenance.graph_id == "main"
    assert item.provenance.graph_title == "Main"
    assert response.response.json()["provenance"]["call_path"] == []
    assert item.provenance.output_port == "value"
    assert result is not None
    assert result.outputs["value"] == library.artifact.ref()
    assert stored is not None
    assert stored.inline_payload == {"value": 7}


async def test_a_saved_result_of_a_loose_step_names_no_graph(
    library: LibrarySetup,
) -> None:
    response = (
        await library.client.endpoints.library.save_library_artifact_from_instance(
            workspace_id=WORKSPACE,
            body=wire.SaveInstanceArtifactRequest(
                project_id=PROJECT,
                node_id="loose",
                result_fingerprint=FINGERPRINT,
                output_port="value",
                name="Saved loose value",
            ),
        )
    )

    assert response.status_code == 200, response.text
    provenance = response.response.json()["provenance"]
    assert provenance["project_title"] == "Project title"
    assert provenance["graph_id"] is None
    assert provenance["graph_title"] is None


async def test_saves_the_result_of_a_step_reached_through_a_call_node(
    library: LibrarySetup,
) -> None:
    project_id = UUID(int=405)
    step = CanvasNode(
        id="value",
        graph_id="template",
        kind="builtin",
        operator_id="value.integer",
        operator_version=1,
        config={"value": 7},
        position=GraphPoint(x=0, y=0),
    )
    call = CanvasNode(
        id="place",
        kind=CALL_NODE_KIND,
        operator_id="template",
        operator_version=1,
        position=GraphPoint(x=0, y=0),
    )
    async with library.uow as uow:
        await uow.collaboration.add_head(
            ProjectHead(
                workspace_id=WORKSPACE,
                project_id=project_id,
                room_epoch=UUID(int=406),
                collaboration_sequence=1,
                checkpoint_sequence=0,
                checkpoint_revision=1,
                name="Project that calls",
                document=CanvasDocument(
                    graphs=(make_graph("template"),), nodes=(call, step)
                ),
            )
        )
        await uow.commit()

    response = (
        await library.client.endpoints.library.save_library_artifact_from_instance(
            workspace_id=WORKSPACE,
            body=wire.SaveInstanceArtifactRequest(
                project_id=project_id,
                call_path=["place"],
                node_id="value",
                result_fingerprint=FINGERPRINT,
                output_port="value",
                name="Saved through a call",
            ),
        )
    )

    assert response.status_code == 200, response.text
    assert response.data.provenance.graph_id == "template"
    assert response.data.provenance.call_path == ["place"]


@pytest.mark.parametrize(
    "overrides",
    [
        dict(project_id=str(UUID(int=999))),
        dict(node_id="missing"),
        dict(call_path=["missing"]),
        dict(result_fingerprint="b" * 64),
    ],
)
async def test_unknown_or_unscoped_source_is_not_found(
    library: LibrarySetup, overrides: dict[str, object]
) -> None:
    response = await library.client.raw.post(
        f"/v1/workspaces/{WORKSPACE}/library/artifacts/from-instance",
        json={
            "project_id": str(PROJECT),
            "node_id": "value",
            "result_fingerprint": FINGERPRINT,
            "output_port": "value",
            "name": "Saved previous value",
            **overrides,
        },
    )

    assert response.status_code == 404


async def test_cannot_save_another_workspace_result(library: LibrarySetup) -> None:
    response = await library.client.raw.post(
        f"/v1/workspaces/{UUID(int=999)}/library/artifacts/from-instance",
        json={
            "project_id": str(PROJECT),
            "node_id": "value",
            "result_fingerprint": FINGERPRINT,
            "output_port": "value",
            "name": "Saved previous value",
        },
    )

    assert response.status_code == 404


async def test_library_write_capability_is_required(library: LibrarySetup) -> None:
    library.identity.role = WorkspaceRole.VIEWER

    response = await library.client.raw.post(
        f"/v1/workspaces/{WORKSPACE}/library/artifacts/from-instance",
        json={
            "project_id": str(PROJECT),
            "node_id": "value",
            "result_fingerprint": FINGERPRINT,
            "output_port": "value",
            "name": "Saved previous value",
        },
    )

    assert response.status_code == 403


async def test_selects_sequence_item_on_server_and_rejects_invalid_selection(
    library: LibrarySetup,
) -> None:
    sequence_fingerprint = "c" * 64
    async with library.uow as uow:
        await uow.results.put_result_if_absent(
            WORKSPACE,
            sequence_fingerprint,
            {
                "value": ArtifactRefSequence.from_key(
                    key=library.artifact.ref().key(), item_refs=[library.artifact.ref()]
                )
            },
            created_at=datetime.now(UTC),
        )
        await uow.commit()

    response = (
        await library.client.endpoints.library.save_library_artifact_from_instance(
            workspace_id=WORKSPACE,
            body=wire.SaveInstanceArtifactRequest(
                project_id=PROJECT,
                node_id="value",
                result_fingerprint=sequence_fingerprint,
                output_port="value",
                name="Saved previous value",
                item_index=0,
            ),
        )
    )

    assert response.status_code == 200
    assert response.data.provenance.item_index == 0
    for overrides in [dict(item_index=1), dict(output_port="absent")]:
        response = await library.client.raw.post(
            f"/v1/workspaces/{WORKSPACE}/library/artifacts/from-instance",
            json={
                "project_id": str(PROJECT),
                "node_id": "value",
                "result_fingerprint": sequence_fingerprint,
                "output_port": "value",
                "name": "Saved previous value",
                **overrides,
            },
        )

        assert response.status_code == 400


async def test_promotes_an_authored_artifact_once_and_lists_its_download_formats(
    library: LibrarySetup, tmp_path: Path
) -> None:
    uow = library.uow
    storage = LocalFileObjectStore(tmp_path)
    values = ArtifactValues(
        (), uow=uow, storage=storage, bucket="artifacts", storage_backend="local"
    )
    authoring = ArtifactAuthoringService(
        uow,
        storage,
        {("scalar.text", 1): TEXT_VALUE},
        values,
        bucket="artifacts",
        storage_backend="local",
    )
    artifact, _ = await authoring.create(
        WORKSPACE,
        artifact_type="scalar.text",
        schema_version=1,
        payload={"value": "Edited transcription"},
        author_id=UUID(int=404),
        authored_by="user",
    )

    response = (
        await library.client.endpoints.library.save_library_artifact_from_artifact(
            workspace_id=WORKSPACE,
            body=wire.SaveArtifactRequest(
                artifact_id=artifact.id, name="  Transcription  "
            ),
        )
    )

    assert response.status_code == 200, response.text
    item = response.data
    assert item.artifact.artifact_id == artifact.id
    assert item.provenance.source == "authored"
    assert item.name == "Transcription"
    assert response.response.json()["folder_id"] is None
    assert {entry.format for entry in item.artifact.download_formats} == {
        "json",
        "txt",
    }

    repeated = (
        await library.client.endpoints.library.save_library_artifact_from_artifact(
            workspace_id=WORKSPACE,
            body=wire.SaveArtifactRequest(artifact_id=artifact.id, name="Another name"),
        )
    )
    listed = await library.client.endpoints.library.list_library_artifacts(
        workspace_id=WORKSPACE
    )

    assert repeated.status_code == 200
    assert repeated.response.json() == response.response.json()
    assert listed.response.json()["items"] == [response.response.json()]


@pytest.mark.parametrize("case", ["missing", "cross-workspace", "viewer"])
async def test_artifact_promotion_enforces_scope_and_capability(
    library: LibrarySetup, case: str
) -> None:
    workspace_id = UUID(int=999) if case == "cross-workspace" else WORKSPACE
    artifact_id = UUID(int=999) if case == "missing" else library.artifact.id
    if case == "viewer":
        library.identity.role = WorkspaceRole.VIEWER

    response = await library.client.raw.post(
        f"/v1/workspaces/{workspace_id}/library/artifacts/from-artifact",
        json={"artifact_id": str(artifact_id), "name": "Transcription"},
    )

    async with library.uow as uow:
        stored = await uow.artifacts.get(WORKSPACE, library.artifact.id)

    assert response.status_code == (403 if case == "viewer" else 404)
    assert stored is not None
    assert stored.library_provenance is None
