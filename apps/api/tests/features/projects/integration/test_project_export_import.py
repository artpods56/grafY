"""Integration tests for whole-Project portable JSON export and import routes."""

import asyncio
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import uuid4

import pytest
from grafy_api.shared.settings import Settings
from grafy_client import wire
from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, ArtifactTypeKey
from grafy_core.domain.graph_documents import (
    CanvasCard,
    CanvasNode,
    CanvasOrigin,
    CardSourceArtifact,
    GraphPoint,
)
from grafy_core.domain.identity import Workspace, WorkspaceKind, WorkspaceRole
from grafy_core.kernel.project import (
    CALL_NODE_KIND,
    CanvasDocument,
)
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import AppConfig
from grafy_testkit.api.app import (
    auth_service,
    create_db_url,
    db,
    sdk_with_overrides,
    with_setting_values,
)
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.factories.identity import IdentitySeeder
from grafy_testkit.identity import WORKSPACE_ID
from pydantic import SecretStr


def test_export_and_import_round_trip_with_a_graph_and_loose_steps(
    builtin_sdk: TestSDK,
) -> None:
    projects = builtin_sdk.projects
    created = projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Dev pipeline")
    ).data
    head = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).data

    # Checkpoint 1 is an empty canvas. Now add a Graph with one step, a loose text
    # step, a loose call of the Graph and a workspace origin, then checkpoint as
    # revision 2.
    ref = wire.ArtifactRef(
        artifact_id=uuid4(), artifact_type="scalar.text", schema_version=1
    )
    submitted = projects.submit_project_commands(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=head.room_epoch,
            observed_sequence=head.collaboration_sequence,
            commands=[
                wire.CreateGraphCommand(
                    kind="create_graph", graph_id="helper", name="Helper"
                ),
                wire.AddNodeCommand(
                    kind="add_node",
                    node=wire.CanvasNodeDraft(
                        kind="builtin",
                        id="transliterate",
                        graph_id="helper",
                        operator_id="text.transliterate_cyrillic",
                        operator_version=1,
                        config={},
                        position=wire.GraphPoint(x=0, y=0),
                    ),
                ),
                wire.AddNodeCommand(
                    kind="add_node",
                    node=wire.CanvasNodeDraft(
                        kind="builtin",
                        id="n1",
                        operator_id="text.input",
                        operator_version=1,
                        config={"text": "draft"},
                        position=wire.GraphPoint(x=0, y=0),
                    ),
                ),
                wire.AddNodeCommand(
                    kind="add_node",
                    node=wire.CanvasNodeDraft(
                        kind="call",
                        id="call-helper",
                        operator_id="helper",
                        operator_version=1,
                        position=wire.GraphPoint(x=150, y=50),
                    ),
                ),
                wire.AddOriginCommand(
                    kind="add_origin",
                    origin=wire.CanvasOrigin(
                        id="origin-1",
                        to_node="call-helper",
                        to_port="text",
                        value=ref,
                    ),
                ),
            ],
        ),
    ).data
    projects.checkpoint_project(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.CheckpointProjectRequest(
            expected_room_epoch=submitted.head.room_epoch,
            expected_sequence=submitted.head.collaboration_sequence,
        ),
    )
    # Advance live head past checkpoint 2 with a rename.
    projects.submit_project_commands(
        workspace_id=WORKSPACE_ID,
        project_id=created.id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=submitted.head.room_epoch,
            observed_sequence=submitted.head.collaboration_sequence,
            commands=[
                wire.RenameProjectCommand(
                    kind="rename_project",
                    name="Dev pipeline v3",
                    expected_name="Dev pipeline",
                )
            ],
        ),
    )

    # Export live head.
    live_res = projects.export_project(workspace_id=WORKSPACE_ID, project_id=created.id)
    assert live_res.status_code == 200
    live_export = live_res.data
    exported = live_res.response.json()
    assert exported["format"] == "grafy.project"
    assert exported["format_version"] == 4
    assert live_export.name == "Dev pipeline v3"
    assert [g.id for g in live_export.document.graphs] == ["helper"]
    # Origins are stripped on export.
    assert exported["document"]["origins"] == []

    # Export checkpoint revision 1, the empty canvas.
    rev1_res = projects.export_project(
        workspace_id=WORKSPACE_ID, project_id=created.id, revision=1
    )
    assert rev1_res.status_code == 200
    rev1_export = rev1_res.data
    assert rev1_export.name == "Dev pipeline"
    assert rev1_export.document.graphs == []
    assert rev1_export.document.nodes == []

    # Import the exported live head as a brand new Project.
    import_payload = {**exported, "name": "Prod pipeline"}
    import_res = projects.import_project(
        workspace_id=WORKSPACE_ID,
        body=wire.ImportProjectRequest.model_validate(import_payload),
    )
    assert import_res.status_code == 201
    imported = import_res.data
    assert imported.project.id != created.id
    assert imported.project.name == "Prod pipeline"
    assert import_res.response.json()["warnings"] == []

    imported_head = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=imported.project.id
    ).data
    assert [g.id for g in imported_head.document.graphs] == ["helper"]
    call_nodes = [n for n in imported_head.document.nodes if n.kind == CALL_NODE_KIND]
    assert len(call_nodes) == 1
    assert call_nodes[0].operator_id == "helper"


def test_import_emits_warnings_for_unknown_operators_credentials_and_sanitization(
    builtin_sdk: TestSDK,
) -> None:
    projects = builtin_sdk.projects
    ref = ArtifactRef.from_key(
        artifact_id=uuid4(),
        key=ArtifactTypeKey("scalar.text", 1),
    )
    doc = CanvasDocument(
        nodes=(
            CanvasNode(
                kind="builtin",
                id="missing-op",
                operator_id="custom.not_installed",
                operator_version=9,
                config={"upload_key": "stale-upload"},
                position=GraphPoint(x=0, y=0),
            ),
            CanvasNode(
                kind="builtin",
                id="secret-op",
                operator_id="mistral.ocr.provider",
                operator_version=1,
                config={},
                position=GraphPoint(x=100, y=0),
            ),
        ),
        origins=(
            CanvasOrigin(
                id="origin-1",
                to_node="missing-op",
                to_port="value",
                value=ref,
            ),
        ),
        cards=(
            CanvasCard(
                id="card-result",
                position=GraphPoint(x=10, y=10),
                source=CardSourceArtifact(artifact_ref=ref),
            ),
        ),
    )

    response = projects.import_project(
        workspace_id=WORKSPACE_ID,
        body=wire.ImportProjectRequest.model_validate(
            {
                "format": "grafy.project",
                "format_version": 4,
                "name": "With warnings",
                "document": doc.model_dump(mode="json"),
            }
        ),
    )
    assert response.status_code == 201
    imported = response.data
    codes = {warning.code for warning in imported.warnings}
    assert codes == {
        "unknown_operator",
        "credentials_required",
        "stripped_origins",
        "stripped_artifact_cards",
        "stripped_legacy_config_keys",
    }

    credentials = next(
        warning
        for warning in imported.warnings
        if warning.code == "credentials_required"
    )
    assert credentials.node_id is not None
    assert credentials.node_id not in credentials.message
    assert "requires credentials to be configured" in credentials.message

    # Defense in depth: persisted head has none of the workspace-local state.
    head = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=imported.project.id
    )
    canvas = head.response.json()["document"]
    assert canvas["origins"] == []
    assert canvas["cards"] == []
    assert "upload_key" not in canvas["nodes"][0]["config"]


def test_import_reports_the_corrections_it_removed(
    builtin_sdk: TestSDK,
) -> None:
    projects = builtin_sdk.projects
    text = ArtifactTypeKey("scalar.text", 1)
    corrected = [ArtifactRef.from_key(artifact_id=uuid4(), key=text) for _ in range(2)]
    doc = CanvasDocument(
        nodes=(
            CanvasNode(
                kind="builtin",
                id="corrections",
                operator_id="sequence.apply_corrections",
                operator_version=1,
                config={
                    "entries": [
                        {"source_id": f"scan-{index}", "based_on": "r"}
                        for index in range(2)
                    ]
                },
                position=GraphPoint(x=0, y=0),
            ),
        ),
        origins=(
            CanvasOrigin(
                id="corrections-corrected",
                to_node="corrections",
                to_port="corrected",
                value=ArtifactRefSequence.from_key(key=text, item_refs=corrected),
            ),
        ),
    )

    response = projects.import_project(
        workspace_id=WORKSPACE_ID,
        body=wire.ImportProjectRequest.model_validate(
            {
                "format": "grafy.project",
                "format_version": 4,
                "name": "Corrected letters",
                "document": doc.model_dump(mode="json"),
            }
        ),
    )

    assert response.status_code == 201, response.text
    imported = response.data
    [removed] = [
        warning
        for warning in imported.warnings
        if warning.code == "stripped_corrections"
    ]
    assert removed.message.startswith("2 corrections removed.")
    canvas = projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=imported.project.id
    ).data.document
    assert canvas.nodes[0].config == {"entries": []}

    exported = projects.export_project(
        workspace_id=WORKSPACE_ID, project_id=imported.project.id
    )
    assert exported.status_code == 200, exported.text
    assert exported.data.document.nodes[0].config == {"entries": []}


@pytest.mark.parametrize("format_version", [1, 2, 3])
def test_import_refuses_an_export_in_an_earlier_format(
    builtin_sdk: TestSDK, format_version: int
) -> None:
    document = CanvasDocument()

    refused = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/import",
        json={
            "format": "grafy.project",
            "format_version": format_version,
            "name": "Old export",
            "document": document.model_dump(mode="json"),
        },
    )

    assert refused.status_code == 422
    assert f"format {format_version}" in refused.text


def test_import_refuses_a_graph_with_a_removed_boundary_node(
    builtin_sdk: TestSDK,
) -> None:
    boundary = {
        "kind": "builtin",
        "id": "in-1",
        "operator_id": "graph.input",
        "operator_version": 1,
        "config": {"public_name": "prompt"},
        "position": {"x": 0, "y": 0},
    }

    refused = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/import",
        json={
            "format": "grafy.project",
            "format_version": 4,
            "name": "Old lookup",
            "document": {"nodes": [boundary]},
        },
    )

    assert refused.status_code == 422
    assert "uses graph.input, which no longer exists" in refused.text


def test_import_opens_an_empty_canvas(builtin_sdk: TestSDK) -> None:
    """What a new Project exports is an empty canvas, so it must come back in."""
    projects = builtin_sdk.projects
    created = projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Empty")
    ).data
    exported = projects.export_project(
        workspace_id=WORKSPACE_ID, project_id=created.id
    ).response.json()

    imported = projects.import_project(
        workspace_id=WORKSPACE_ID,
        body=wire.ImportProjectRequest.model_validate(exported),
    )

    assert imported.status_code == 201, imported.text
    assert imported.data.warnings == []


def test_export_and_import_enforce_tenancy_and_pat_capabilities(
    tmp_path: Path,
) -> None:
    database_url = create_db_url(tmp_path, "export_import_scoping")
    settings = with_setting_values(
        Settings(
            app=AppConfig(
                public_origin="http://testserver",
                database_url=SecretStr("sqlite+aiosqlite:///"),
            )
        ),
        database_url=SecretStr(database_url),
        workspace=tmp_path / "runtime",
    )

    from grafy_api.features.auth.contracts import IssuedSession

    async def seed() -> tuple[Workspace, Workspace, IssuedSession]:
        async with db(database_url) as database:
            seeder = IdentitySeeder(lambda: SqlAlchemyUnitOfWork(database.sessions))
            owner = await seeder.user(email="owner@example.test", display_name="Owner")
            ws_a = Workspace(slug="ws-a", name="WS A", kind=WorkspaceKind.SHARED)
            ws_b = Workspace(slug="ws-b", name="WS B", kind=WorkspaceKind.SHARED)
            async with SqlAlchemyUnitOfWork(database.sessions) as uow:
                await uow.identity.add_workspace(ws_a)
                await uow.identity.add_workspace(ws_b)
                await uow.commit()
            await seeder.membership(
                user=owner, workspace=ws_a, role=WorkspaceRole.OWNER
            )
            await seeder.membership(
                user=owner, workspace=ws_b, role=WorkspaceRole.OWNER
            )
            auth = auth_service(settings, database)
            session = await auth.issue_session(owner.id)
            return ws_a, ws_b, session

    ws_a, ws_b, session = asyncio.run(seed())
    csrf = {"Origin": "http://testserver", "X-CSRF-Token": session.csrf_value}

    with sdk_with_overrides(settings=settings) as api:
        api.authenticate(session)
        # Create a project in ws_a as owner.
        create_res = api.projects.create_project(
            workspace_id=ws_a.id,
            body=wire.CreateProjectRequest(name="Workspace A project"),
            headers=csrf,
        )
        assert create_res.status_code == 201
        project_id = create_res.data.id

        # Tenancy: exporting ws_a's project under ws_b returns 404.
        cross_res = api.raw.get(
            f"/v1/workspaces/{ws_b.id}/projects/{project_id}/export",
        )
        assert cross_res.status_code == 404

        # Issue PATs on ws_a with narrow scopes.
        def issue_pat(
            label: str, scopes: tuple[wire.PersonalAccessTokenScope, ...]
        ) -> dict[str, str]:
            api.authenticate(session)
            issued = api.workspaces.create_personal_access_token(
                workspace_id=ws_a.id,
                body=wire.PersonalAccessTokenCreateRequest(
                    label=label,
                    scopes=list(scopes),
                    expires_at=datetime.now(UTC) + timedelta(hours=1),
                ),
                headers=csrf,
            ).data
            api.raw.cookies.clear()
            return {"Authorization": f"Bearer {issued.token}"}

        view_only = issue_pat("view", ("view_project",))
        create_only = issue_pat("create-only", ("create_project",))
        create_and_checkpoint = issue_pat(
            "create-and-checkpoint",
            ("create_project", "checkpoint_project"),
        )
        artifacts_only = issue_pat("artifacts-only", ("view_artifacts",))

        # Export requires VIEW_PROJECT.
        forbidden_export = api.raw.get(
            f"/v1/workspaces/{ws_a.id}/projects/{project_id}/export",
            headers=artifacts_only,
        )

        assert forbidden_export.status_code == 403
        export_res = api.projects.export_project(
            workspace_id=ws_a.id,
            project_id=project_id,
            headers=view_only,
        )
        assert export_res.status_code == 200
        exported_json = export_res.response.json()

        # Import requires BOTH CREATE_PROJECT and CHECKPOINT_PROJECT.
        forbidden_import = api.raw.post(
            f"/v1/workspaces/{ws_a.id}/projects/import",
            json=exported_json,
            headers=create_only,
        )

        assert forbidden_import.status_code == 403
        ok_import = api.projects.import_project(
            workspace_id=ws_a.id,
            body=wire.ImportProjectRequest.model_validate(exported_json),
            headers=create_and_checkpoint,
        )
        assert ok_import.status_code == 201
