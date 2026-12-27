"""Exercise the authoring routes through the ASGI transport and read the actual head."""

import asyncio
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from grafy_api.features.python_nodes.contracts import PythonPreview
from grafy_api.features.python_nodes.schemas import (
    PythonAddInputResponse,
    PythonApplyResponse,
    PythonRenamePortResponse,
)
from grafy_api.shared.auth_dependencies import workspace_actor
from grafy_api.shared.settings import Settings
from grafy_client import wire
from grafy_client.errors import error_body
from grafy_core.application.collaboration import CollaborationService
from grafy_core.code.python_ast import analyze_python_source, hash_python_source
from grafy_core.domain.collaboration import ProjectHead, RenameProjectCommand
from grafy_core.domain.identity import ActorContext, WorkspaceRole
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import AppConfig
from grafy_testkit.api.app import db, sdk_with_overrides
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.factories.identity import IdentitySeeder
from grafy_testkit.identity import ActorSwitcher
from pydantic import SecretStr


SOURCE = """from typing import NamedTuple
class Answer(NamedTuple):
    label: str

def run(text: str, suffix: str) -> Answer:
    return Answer(label=text + suffix)
"""
TEXT = {"id": "scalar.text", "schema_version": 1}


@dataclass
class Project:
    api: TestSDK
    actor: ActorSwitcher
    viewer_id: UUID
    workspace_id: UUID
    other_id: UUID
    head: wire.ProjectHeadResponse

    @property
    def path(self) -> str:
        return f"/v1/workspaces/{self.workspace_id}/projects/{self.head.project_id}/nodes/script/python"


@pytest.fixture
def project(tmp_path: Path) -> Iterator[Project]:
    url = f"sqlite+aiosqlite:///{tmp_path / 'python.sqlite3'}"

    async def prepare() -> tuple[UUID, UUID, UUID, UUID, UUID]:
        async with db(url) as database:
            seed = IdentitySeeder(lambda: SqlAlchemyUnitOfWork(database.sessions))
            owner, editor, viewer = (
                await seed.user(),
                await seed.user(),
                await seed.user(),
            )
            workspace, other = (
                await seed.workspace(slug="first"),
                await seed.workspace(slug="other"),
            )
            await seed.membership(user=owner, workspace=workspace)
            await seed.membership(
                user=editor, workspace=workspace, role=WorkspaceRole.EDITOR
            )
            await seed.membership(
                user=editor, workspace=other, role=WorkspaceRole.EDITOR
            )
            await seed.membership(
                user=viewer, workspace=workspace, role=WorkspaceRole.VIEWER
            )
            return owner.id, editor.id, viewer.id, workspace.id, other.id

    owner, editor, viewer, workspace, other = asyncio.run(prepare())
    actor = ActorSwitcher(owner)
    settings = Settings(
        app=AppConfig(workspace=tmp_path / "workspace", database_url=SecretStr(url))
    )
    with sdk_with_overrides(
        settings=settings, overrides={workspace_actor: actor.actor}
    ) as api:
        created = api.projects.create_project(
            workspace_id=workspace, body=wire.CreateProjectRequest(name="Python")
        ).data
        head = api.projects.get_project_head(
            workspace_id=workspace, project_id=created.id
        ).data
        actor.as_user(editor)
        manifest = analyze_python_source(SOURCE).manifest
        assert manifest
        added = api.projects.submit_project_commands(
            workspace_id=workspace,
            project_id=created.id,
            body=wire.SubmitProjectCommandRequest(
                command_id=uuid4(),
                room_epoch=head.room_epoch,
                observed_sequence=head.collaboration_sequence,
                commands=[
                    wire.AddNodeCommand(
                        kind="add_node",
                        node=wire.CanvasNodeDraft(
                            kind="builtin",
                            id="script",
                            operator_id="python.execute",
                            operator_version=1,
                            config={
                                "code": SOURCE,
                                "code_sha256": hash_python_source(SOURCE),
                                "ports": manifest.model_dump(mode="json"),
                            },
                        ),
                    ),
                    wire.AddNodeCommand(
                        kind="add_node",
                        node=wire.CanvasNodeDraft(
                            kind="builtin",
                            id="source",
                            operator_id="text.input",
                            operator_version=1,
                        ),
                    ),
                    wire.AddNodeCommand(
                        kind="add_node",
                        node=wire.CanvasNodeDraft(
                            kind="builtin",
                            id="sink",
                            operator_id="python.execute",
                            operator_version=1,
                        ),
                    ),
                    wire.AddEdgeCommand(
                        kind="add_edge",
                        edge=wire.CanvasEdge(
                            id="in",
                            from_node="source",
                            from_port="text",
                            to_node="script",
                            to_port="text",
                        ),
                    ),
                    wire.AddEdgeCommand(
                        kind="add_edge",
                        edge=wire.CanvasEdge(
                            id="out",
                            from_node="script",
                            from_port="label",
                            to_node="sink",
                            to_port="text",
                        ),
                    ),
                    wire.AddOriginCommand(
                        kind="add_origin",
                        origin=wire.CanvasOrigin(
                            id="held",
                            to_node="script",
                            to_port="suffix",
                            value=wire.ArtifactRef(
                                artifact_id=uuid4(),
                                artifact_type="scalar.text",
                                schema_version=1,
                            ),
                        ),
                    ),
                    wire.AddCardCommand(
                        kind="add_card",
                        card=wire.CanvasCardDraft(
                            id="card-label",
                            source=wire.CardSourceOutput(
                                kind="output", node_id="script", port="label"
                            ),
                        ),
                    ),
                    wire.UpsertViewCommand(
                        kind="upsert_view",
                        view=wire.ProjectView(
                            id="view-label",
                            title="Answer",
                            root=wire.GraphPresentationViewSplitBranch(
                                kind="split",
                                id="split",
                                axis="row",
                                first=wire.GraphPresentationViewSplitLeaf(
                                    kind="leaf", pane_id="result"
                                ),
                                second=wire.GraphPresentationViewSplitLeaf(
                                    kind="leaf", pane_id="tool"
                                ),
                            ),
                            panes=[
                                wire.GraphPresentationViewPane(
                                    id="result",
                                    source=wire.GraphPresentationViewPaneSourceOutput(
                                        kind="output", node_id="script", port="label"
                                    ),
                                ),
                                wire.GraphPresentationViewPane(
                                    id="tool",
                                    source=wire.GraphPresentationViewPaneSourceLiveTool(
                                        kind="live-tool",
                                        node_id="script",
                                        output_port="label",
                                    ),
                                ),
                            ],
                        ),
                    ),
                ],
            ),
        ).data
        yield Project(api, actor, viewer, workspace, other, added.head)


def test_viewer_previews_breakage_without_guessing_renames_or_writing(
    project: Project,
) -> None:
    project.actor.as_user(project.viewer_id)
    code = "def run(text: int, ending: str) -> str: return ending"

    response = project.api.raw.post(project.path + "/preview", json={"code": code})
    after = project.api.projects.get_project_head(
        workspace_id=project.workspace_id, project_id=project.head.project_id
    ).data

    assert response.status_code == 200, response.text
    result = PythonPreview.model_validate_json(response.content)
    assert result.valid
    assert result.diff.removed_inputs == ("suffix",)
    assert result.diff.added_inputs == ("ending",)
    assert result.diff.renamed_inputs == {}
    assert [(item.id, item.action) for item in result.diff.affected_edges] == [
        ("in", "broken"),
        ("out", "broken"),
    ]
    assert result.diff.affected_origins[0].action == "broken"
    assert result.diff.affected_cards[0].action == "broken"
    assert len(result.diff.affected_views) == 2
    assert after == project.head


@pytest.mark.parametrize(
    ("route", "payload"),
    [
        ("apply", {"code": SOURCE}),
        ("add-input", {"name_hint": "extra", "artifact_type": TEXT}),
        (
            "rename-port",
            {"direction": "input", "old_name": "text", "new_name": "value"},
        ),
    ],
)
def test_viewer_cannot_edit(
    project: Project, route: str, payload: dict[str, object]
) -> None:
    project.actor.as_user(project.viewer_id)

    response = project.api.raw.post(f"{project.path}/{route}", json=payload)

    assert response.status_code == 403
    assert error_body(response).code == "identity.capability_denied"


def test_project_must_belong_to_path_workspace(project: Project) -> None:
    path = project.path.replace(str(project.workspace_id), str(project.other_id))

    response = project.api.raw.post(path + "/apply", json={"code": SOURCE})

    assert response.status_code == 404


@pytest.mark.parametrize("node_id", ["unrelated", "source"])
def test_missing_or_non_python_node(project: Project, node_id: str) -> None:
    path = project.path.replace("/script/", f"/{node_id}/")

    response = project.api.raw.post(path + "/preview", json={"code": SOURCE})

    assert response.status_code == 404


def test_editor_applies_explicit_renames_to_every_reference_in_one_sequence(
    project: Project,
) -> None:
    code = (
        SOURCE.replace("text", "name")
        .replace("suffix", "ending")
        .replace("label", "line")
    )
    payload = {
        "code": code,
        "renames": {
            "inputs": {"text": "name", "suffix": "ending"},
            "outputs": {"label": "line"},
        },
    }

    preview = project.api.raw.post(project.path + "/preview", json=payload)

    assert preview.status_code == 200, preview.text
    proposed = PythonPreview.model_validate_json(preview.content)
    assert proposed.valid
    assert proposed.diff.renamed_inputs == {"text": "name", "suffix": "ending"}
    assert proposed.diff.removed_outputs == proposed.diff.added_outputs == ()
    assert [item.action for item in proposed.diff.affected_edges] == [
        "rewritten",
        "rewritten",
    ]

    response = project.api.raw.post(project.path + "/apply", json=payload)
    head = project.api.projects.get_project_head(
        workspace_id=project.workspace_id, project_id=project.head.project_id
    ).data

    assert response.status_code == 200, response.text
    applied = PythonApplyResponse.model_validate_json(response.content)
    assert applied.diff == proposed.diff
    assert (
        applied.sequence
        == head.collaboration_sequence
        == project.head.collaboration_sequence + 1
    )
    assert applied.room_epoch == head.room_epoch
    document = head.document
    assert document.nodes[0].config == {
        "code": code,
        "code_sha256": hash_python_source(code),
        "ports": applied.ports.model_dump(mode="json"),
    }
    assert document.edges[0].to_port == "name"
    assert document.edges[1].from_port == "line"
    assert document.origins[0].to_port == "ending"
    card = document.cards[0].source
    assert isinstance(card, wire.CardSourceOutput) and card.port == "line"
    output, tool = document.views[0].panes
    assert (
        isinstance(output.source, wire.GraphPresentationViewPaneSourceOutput)
        and output.source.port == "line"
    )
    assert (
        isinstance(tool.source, wire.GraphPresentationViewPaneSourceLiveTool)
        and tool.source.output_port == "line"
    )


def test_rename_port_edits_source_and_reports_rewrites(project: Project) -> None:
    payload = {"direction": "output", "old_name": "label", "new_name": "line"}

    response = project.api.raw.post(project.path + "/rename-port", json=payload)

    assert response.status_code == 200, response.text
    result = PythonRenamePortResponse.model_validate_json(response.content)
    assert result.code == SOURCE.replace("label", "line")
    assert result.rewritten_cards == ("card-label",)
    assert result.rewritten_edges == ("out",)
    assert result.rewritten_views == ("view-label",)
    assert result.rewritten_origins == ()
    assert result.sequence == project.head.collaboration_sequence + 1


@pytest.mark.parametrize("connection", ["connect_from", "origin"])
def test_add_input_and_connection_share_one_commit(
    project: Project, connection: str
) -> None:
    artifact = project.api.artifacts.create_artifact(
        workspace_id=project.workspace_id,
        body=wire.CreateArtifactRequest(
            artifact_type="scalar.text", payload={"value": "test"}
        ),
    ).data
    ref = wire.ArtifactRef(
        artifact_id=artifact.artifact_id,
        artifact_type="scalar.text",
        schema_version=1,
        content_hash=artifact.content_hash,
    )
    feed = (
        {"from_node": "source", "from_port": "text"}
        if connection == "connect_from"
        else {"value": ref.model_dump(mode="json")}
    )
    payload = {"name_hint": "text", "artifact_type": TEXT, connection: feed}

    response = project.api.raw.post(project.path + "/add-input", json=payload)
    head = project.api.projects.get_project_head(
        workspace_id=project.workspace_id, project_id=project.head.project_id
    ).data

    assert response.status_code == 200, response.text
    result = PythonAddInputResponse.model_validate_json(response.content)
    assert (
        head.collaboration_sequence
        == result.sequence
        == project.head.collaboration_sequence + 1
    )
    assert result.input_name == "text_2"
    assert head.document.nodes[0].config["code"] == result.code
    assert result.ports.inputs[-1].name == "text_2"
    if connection == "connect_from":
        edge = head.document.edges[-1]
        assert edge.id == result.edge_id and edge.to_port == "text_2"
        assert edge.from_node == "source"
    else:
        origin = head.document.origins[-1]
        assert origin.id == result.origin_id and origin.to_port == "text_2"
        assert origin.value == ref


@pytest.mark.parametrize(
    ("source", "port", "shape", "mode", "reason"),
    [
        ("missing", "text", "one", "direct", "missing_source"),
        ("script", "label", "one", "direct", "cycle"),
        ("sink", "result", "one", "direct", "cycle"),
        ("source", "missing", "one", "direct", "missing_output"),
        ("source", "text", "many", "direct", "incompatible_shape"),
        ("source", "text", "one", "map", "incompatible_shape"),
    ],
)
def test_rejected_edge_rolls_back_the_new_parameter(
    project: Project, source: str, port: str, shape: str, mode: str, reason: str
) -> None:
    payload = {
        "name_hint": "extra",
        "artifact_type": TEXT,
        "shape": shape,
        "connect_from": {
            "from_node": source,
            "from_port": port,
            "collection_mode": mode,
        },
    }

    response = project.api.raw.post(project.path + "/add-input", json=payload)
    head = project.api.projects.get_project_head(
        workspace_id=project.workspace_id, project_id=project.head.project_id
    ).data

    assert response.status_code == 422
    assert error_body(response).code == "python.invalid_python_code"
    assert response.json()["diagnostics"][0]["code"] == reason
    assert head == project.head


def test_implicit_observation_rejects_an_intervening_edit(
    project: Project, monkeypatch: pytest.MonkeyPatch
) -> None:
    read_head = CollaborationService.get_head

    async def read_then_edit(
        service: CollaborationService,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        project_id: UUID,
    ) -> ProjectHead:
        observed = await read_head(
            service, actor=actor, workspace_id=workspace_id, project_id=project_id
        )
        await service.submit_commands(
            actor=actor,
            workspace_id=workspace_id,
            project_id=project_id,
            command_id=uuid4(),
            observed_sequence=observed.collaboration_sequence,
            observed_room_epoch=observed.room_epoch,
            commands=(
                RenameProjectCommand(
                    name="Concurrent edit", expected_name=observed.name
                ),
            ),
        )
        return observed

    with monkeypatch.context() as patch:
        patch.setattr(CollaborationService, "get_head", read_then_edit)

        response = project.api.raw.post(
            project.path + "/apply", json={"code": SOURCE + "\n"}
        )
    head = project.api.projects.get_project_head(
        workspace_id=project.workspace_id, project_id=project.head.project_id
    ).data

    assert response.status_code == 409
    assert error_body(response).code == "collaboration.head_moved"
    assert head.name == "Concurrent edit"
    assert head.collaboration_sequence == project.head.collaboration_sequence + 1
    assert head.document == project.head.document


@pytest.mark.parametrize(
    "observation", [{"observed_sequence": 0}, {"observed_room_epoch": str(uuid4())}]
)
def test_conflicting_head_does_not_change_config(
    project: Project, observation: dict[str, object]
) -> None:
    payload = {"code": SOURCE + "\n", **observation}

    response = project.api.raw.post(project.path + "/apply", json=payload)
    head = project.api.projects.get_project_head(
        workspace_id=project.workspace_id, project_id=project.head.project_id
    ).data

    assert response.status_code == 409
    assert error_body(response).code == "collaboration.head_moved"
    assert head == project.head


@pytest.mark.parametrize(
    ("payload", "reason"),
    [
        ({"code": "def run("}, "syntax_error"),
        (
            {"code": SOURCE, "renames": {"inputs": {"text": "suffix"}}},
            "invalid_renames",
        ),
        (
            {
                "code": "def run(new: str) -> str: return new",
                "renames": {"inputs": {"text": "new", "suffix": "new"}},
            },
            "invalid_renames",
        ),
    ],
)
def test_invalid_edits_are_diagnostics_on_preview_and_problems_on_apply(
    project: Project, payload: dict[str, object], reason: str
) -> None:
    preview = project.api.raw.post(project.path + "/preview", json=payload)

    assert preview.status_code == 200
    diagnostic = PythonPreview.model_validate_json(preview.content)
    assert not diagnostic.valid and diagnostic.diagnostics[0].code == reason

    response = project.api.raw.post(project.path + "/apply", json=payload)
    head = project.api.projects.get_project_head(
        workspace_id=project.workspace_id, project_id=project.head.project_id
    ).data

    assert response.status_code == 422
    assert error_body(response).code == "python.invalid_python_code"
    assert response.json()["diagnostics"][0]["code"] == reason
    assert head == project.head


@pytest.mark.parametrize("route", ["apply", "preview"])
@pytest.mark.parametrize("character", ["a", "é"])
def test_requests_limit_utf8_source_bytes(
    project: Project, route: str, character: str
) -> None:
    code = character * (262_144 // len(character.encode()) + 1)

    rejected = project.api.raw.post(f"{project.path}/{route}", json={"code": code})

    assert rejected.status_code == 422


@pytest.mark.parametrize(
    ("changes", "options", "reason"),
    [
        ({"artifact_id": str(uuid4())}, {}, "missing_artifact"),
        ({"artifact_type": "scalar.integer"}, {}, "artifact_mismatch"),
        ({"schema_version": 2}, {}, "artifact_mismatch"),
        ({"content_hash": "0" * 64}, {}, "artifact_mismatch"),
        ({}, {"source_card_ids": ["missing"]}, "invalid_source_card"),
        ({}, {"source_card_ids": ["card-label"]}, "invalid_source_card"),
        ({}, {"collection_mode": "map"}, "incompatible_shape"),
        (
            {},
            {
                "conversion_path": [
                    {"id": "builtin.scalar.integer_to_text", "version": 1}
                ]
            },
            "invalid_conversion",
        ),
    ],
)
def test_origin_must_match_workspace_artifact_and_card(
    project: Project,
    changes: dict[str, object],
    options: dict[str, object],
    reason: str,
) -> None:
    artifact = project.api.artifacts.create_artifact(
        workspace_id=project.workspace_id,
        body=wire.CreateArtifactRequest(
            artifact_type="scalar.text", payload={"value": "test"}
        ),
    ).data
    ref = {
        "artifact_id": str(artifact.artifact_id),
        "artifact_type": "scalar.text",
        "schema_version": 1,
        **changes,
    }
    payload = {
        "name_hint": "extra",
        "artifact_type": TEXT,
        "origin": {"value": ref, **options},
    }

    rejected = project.api.raw.post(project.path + "/add-input", json=payload)
    after = project.api.projects.get_project_head(
        workspace_id=project.workspace_id, project_id=project.head.project_id
    ).data

    assert rejected.status_code == 422
    assert rejected.json()["diagnostics"][0]["code"] == reason
    assert after == project.head


@pytest.mark.parametrize("name", ["text", "suffix"])
def test_restoring_input_with_a_preserved_feed_refuses_another(
    project: Project, name: str
) -> None:
    _ = project.api.catalog.apply_python_code(
        workspace_id=project.workspace_id,
        project_id=project.head.project_id,
        node_id="script",
        body=wire.PythonApplyRequest(code="def run() -> str: return 'removed'"),
    )
    before = project.api.projects.get_project_head(
        workspace_id=project.workspace_id, project_id=project.head.project_id
    ).data
    payload = {
        "name_hint": name,
        "artifact_type": TEXT,
        "connect_from": {"from_node": "source", "from_port": "text"},
    }

    rejected = project.api.raw.post(project.path + "/add-input", json=payload)
    after = project.api.projects.get_project_head(
        workspace_id=project.workspace_id, project_id=project.head.project_id
    ).data

    assert rejected.status_code == 422
    assert rejected.json()["diagnostics"][0]["code"] == "duplicate_feed"
    assert after == before


@pytest.mark.parametrize("annotation", ["int", "list[str]"])
@pytest.mark.parametrize("wired", [True, False])
def test_rename_cannot_change_a_port_contract(
    project: Project, annotation: str, wired: bool
) -> None:
    if not wired:
        project.head = project.api.projects.submit_project_commands(
            workspace_id=project.workspace_id,
            project_id=project.head.project_id,
            body=wire.SubmitProjectCommandRequest(
                command_id=uuid4(),
                room_epoch=project.head.room_epoch,
                observed_sequence=project.head.collaboration_sequence,
                commands=[
                    wire.RemoveEdgesCommand(kind="remove_edges", edge_ids=["in"])
                ],
            ),
        ).data.head
    code = SOURCE.replace("text", "other").replace("other: str", f"other: {annotation}")
    payload = {"code": code, "renames": {"inputs": {"text": "other"}}}

    preview = project.api.catalog.preview_python_code(
        workspace_id=project.workspace_id,
        project_id=project.head.project_id,
        node_id="script",
        body=wire.PythonPreviewRequest(
            code=code, renames=wire.PythonPortRenames(inputs={"text": "other"})
        ),
    ).data
    rejected = project.api.raw.post(project.path + "/apply", json=payload)

    assert not preview.valid
    assert preview.diagnostics[0].code == "incompatible_rename"
    assert rejected.status_code == 422
    assert rejected.json()["diagnostics"][0]["code"] == "incompatible_rename"


def test_rename_rejects_preserved_connection_at_destination(project: Project) -> None:
    before = project.api.projects.submit_project_commands(
        workspace_id=project.workspace_id,
        project_id=project.head.project_id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=project.head.room_epoch,
            observed_sequence=project.head.collaboration_sequence,
            commands=[
                wire.AddEdgeCommand(
                    kind="add_edge",
                    edge=wire.CanvasEdge(
                        id="dangling",
                        from_node="source",
                        from_port="text",
                        to_node="script",
                        to_port="other",
                    ),
                )
            ],
        ),
    ).data.head

    rejected = project.api.raw.post(
        project.path + "/rename-port",
        json={"direction": "input", "old_name": "text", "new_name": "other"},
    )
    after = project.api.projects.get_project_head(
        workspace_id=project.workspace_id, project_id=project.head.project_id
    ).data

    assert rejected.status_code == 422
    assert rejected.json()["diagnostics"][0]["code"] == "rename_collision"
    assert after == before


@pytest.fixture
def called(project: Project) -> Project:
    """Expose script twice, once directly and once through an enclosing Graph."""
    project.head = project.api.projects.submit_project_commands(
        workspace_id=project.workspace_id,
        project_id=project.head.project_id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=project.head.room_epoch,
            observed_sequence=project.head.collaboration_sequence,
            commands=[
                wire.CreateGraphCommand(
                    kind="create_graph",
                    graph_id="inner",
                    name="Inner",
                    member_assignments=[
                        wire.GraphMemberAssignment(
                            kind="node", id="script", expected_graph_id=None
                        )
                    ],
                ),
                wire.CreateGraphCommand(
                    kind="create_graph", graph_id="outer", name="Outer"
                ),
                wire.AddNodeCommand(
                    kind="add_node",
                    node=wire.CanvasNodeDraft(
                        kind="call",
                        id="call",
                        graph_id="outer",
                        operator_id="inner",
                        operator_version=1,
                    ),
                ),
                wire.AddNodeCommand(
                    kind="add_node",
                    node=wire.CanvasNodeDraft(
                        kind="call",
                        id="nested",
                        operator_id="outer",
                        operator_version=1,
                    ),
                ),
                wire.AddNodeCommand(
                    kind="add_node",
                    node=wire.CanvasNodeDraft(
                        kind="builtin",
                        id="reader",
                        operator_id="python.execute",
                        operator_version=1,
                    ),
                ),
                wire.AddEdgeCommand(
                    kind="add_edge",
                    edge=wire.CanvasEdge(
                        id="call-in",
                        from_node="source",
                        from_port="text",
                        to_node="call",
                        to_port="text",
                    ),
                ),
                wire.AddOriginCommand(
                    kind="add_origin",
                    origin=wire.CanvasOrigin(
                        id="nested-in",
                        to_node="nested",
                        to_port="text",
                        value=wire.ArtifactRef(
                            artifact_id=uuid4(),
                            artifact_type="scalar.text",
                            schema_version=1,
                        ),
                    ),
                ),
                wire.AddEdgeCommand(
                    kind="add_edge",
                    edge=wire.CanvasEdge(
                        id="nested-out",
                        from_node="nested",
                        from_port="label",
                        to_node="reader",
                        to_port="text",
                    ),
                ),
                wire.AddCardCommand(
                    kind="add_card",
                    card=wire.CanvasCardDraft(
                        id="card-call",
                        source=wire.CardSourceOutput(
                            kind="output", node_id="call", port="label"
                        ),
                    ),
                ),
                wire.UpsertViewCommand(
                    kind="upsert_view",
                    view=wire.ProjectView(
                        id="view-graph",
                        title="Live graph",
                        root=wire.GraphPresentationViewSplitBranch(
                            kind="split",
                            id="split",
                            axis="row",
                            first=wire.GraphPresentationViewSplitLeaf(
                                kind="leaf", pane_id="live"
                            ),
                            second=wire.GraphPresentationViewSplitLeaf(
                                kind="leaf", pane_id="nested-output"
                            ),
                        ),
                        panes=[
                            wire.GraphPresentationViewPane(
                                id="live",
                                source=wire.GraphPresentationViewPaneSourceLiveTool(
                                    kind="live-tool",
                                    graph_id="outer",
                                    output_port="label",
                                ),
                            ),
                            wire.GraphPresentationViewPane(
                                id="nested-output",
                                source=wire.GraphPresentationViewPaneSourceOutput(
                                    kind="output", node_id="nested", port="label"
                                ),
                            ),
                        ],
                    ),
                ),
            ],
        ),
    ).data.head
    return project


def test_preview_and_apply_follow_nested_call_provenance(called: Project) -> None:
    code = SOURCE.replace("text", "message").replace("label", "title")
    renames = wire.PythonPortRenames(
        inputs={"text": "message"}, outputs={"label": "title"}
    )
    catalog = called.api.catalog

    preview = catalog.preview_python_code(
        workspace_id=called.workspace_id,
        project_id=called.head.project_id,
        node_id="script",
        body=wire.PythonPreviewRequest(code=code, renames=renames),
    ).data

    assert preview.valid
    assert {item.id for item in preview.diff.affected_edges} == {
        "in",
        "out",
        "call-in",
        "nested-out",
    }
    assert [item.id for item in preview.diff.affected_origins] == ["nested-in"]
    assert {item.id for item in preview.diff.affected_cards} == {
        "card-label",
        "card-call",
    }
    assert {
        item.pane_id for item in preview.diff.affected_views if item.id == "view-graph"
    } == {"live", "nested-output"}

    applied = catalog.apply_python_code(
        workspace_id=called.workspace_id,
        project_id=called.head.project_id,
        node_id="script",
        body=wire.PythonApplyRequest(
            code=code,
            renames=renames,
            observed_sequence=preview.sequence,
            observed_room_epoch=preview.room_epoch,
        ),
    ).data
    head = called.api.projects.get_project_head(
        workspace_id=called.workspace_id, project_id=called.head.project_id
    ).data

    assert applied.diff == preview.diff
    assert head.collaboration_sequence == preview.sequence + 1
    assert head.document.edges[-2].to_port == "message"
    assert head.document.edges[-1].from_port == "title"
    assert head.document.origins[-1].to_port == "message"
    card = head.document.cards[-1].source
    assert isinstance(card, wire.CardSourceOutput) and card.port == "title"
    live, output = head.document.views[-1].panes
    assert (
        isinstance(live.source, wire.GraphPresentationViewPaneSourceLiveTool)
        and live.source.output_port == "title"
    )
    assert (
        isinstance(output.source, wire.GraphPresentationViewPaneSourceOutput)
        and output.source.port == "title"
    )


def test_rename_port_rewrites_call_and_nested_origin(called: Project) -> None:
    request = wire.PythonRenamePortRequest(
        direction="input", old_name="text", new_name="message"
    )

    result = called.api.catalog.rename_python_port(
        workspace_id=called.workspace_id,
        project_id=called.head.project_id,
        node_id="script",
        body=request,
    ).data

    assert result.rewritten_edges == ["in", "call-in"]
    assert result.rewritten_origins == ["nested-in"]


def test_dangling_call_site_blocks_rename(called: Project) -> None:
    before = called.api.projects.submit_project_commands(
        workspace_id=called.workspace_id,
        project_id=called.head.project_id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=called.head.room_epoch,
            observed_sequence=called.head.collaboration_sequence,
            commands=[
                wire.AddEdgeCommand(
                    kind="add_edge",
                    edge=wire.CanvasEdge(
                        id="dangling",
                        from_node="source",
                        from_port="text",
                        to_node="nested",
                        to_port="message",
                    ),
                )
            ],
        ),
    ).data.head

    rejected = called.api.raw.post(
        called.path + "/rename-port",
        json={"direction": "input", "old_name": "text", "new_name": "message"},
    )
    after = called.api.projects.get_project_head(
        workspace_id=called.workspace_id, project_id=called.head.project_id
    ).data

    assert rejected.status_code == 422
    assert rejected.json()["diagnostics"][0]["code"] == "rename_collision"
    assert after == before


def test_add_input_accepts_nested_dynamic_output(called: Project) -> None:
    request = wire.PythonAddInputRequest(
        name_hint="extra",
        artifact_type=wire.ArtifactTypeKeyResponse(id="scalar.text", schema_version=1),
        connect_from=wire.PythonAddInputEdge(from_node="nested", from_port="label"),
    )

    result = called.api.catalog.add_python_input(
        workspace_id=called.workspace_id,
        project_id=called.head.project_id,
        node_id="reader",
        body=request,
    ).data

    assert result.edge_id
    assert result.input_name == "extra"


def test_retry_add_input_replays_the_original_batch(project: Project) -> None:
    request = wire.PythonAddInputRequest(
        name_hint="extra",
        artifact_type=wire.ArtifactTypeKeyResponse(id="scalar.text", schema_version=1),
        connect_from=wire.PythonAddInputEdge(from_node="source", from_port="text"),
        command_id=uuid4(),
    )
    catalog = project.api.catalog
    first = catalog.add_python_input(
        workspace_id=project.workspace_id,
        project_id=project.head.project_id,
        node_id="script",
        body=request,
    ).data

    retry = catalog.add_python_input(
        workspace_id=project.workspace_id,
        project_id=project.head.project_id,
        node_id="script",
        body=request,
    ).data
    head = project.api.projects.get_project_head(
        workspace_id=project.workspace_id, project_id=project.head.project_id
    ).data

    assert retry == first
    assert head.collaboration_sequence == project.head.collaboration_sequence + 1
    assert [
        edge.to_port for edge in head.document.edges if edge.id == first.edge_id
    ] == ["extra"]

    changed = project.api.raw.post(
        project.path + "/add-input",
        json={
            **request.model_dump(mode="json", exclude_unset=True),
            "name_hint": "other",
        },
    )

    assert changed.status_code == 409
    assert error_body(changed).code == "collaboration.idempotency_mismatch"


def test_sequence_checks_every_artifact_in_the_project_workspace(
    project: Project,
) -> None:
    refs: list[wire.ArtifactRef] = []
    for workspace in (project.workspace_id, project.other_id):
        artifact = project.api.artifacts.create_artifact(
            workspace_id=workspace,
            body=wire.CreateArtifactRequest(
                artifact_type="scalar.text", payload={"value": "test"}
            ),
        ).data
        refs.append(
            wire.ArtifactRef(
                artifact_id=artifact.artifact_id,
                artifact_type="scalar.text",
                schema_version=1,
            )
        )
    value = wire.ArtifactRefSequence(
        artifact_type="scalar.text", schema_version=1, item_refs=refs
    )
    payload = {
        "name_hint": "values",
        "artifact_type": TEXT,
        "shape": "many",
        "origin": {"value": value.model_dump(mode="json", exclude_unset=True)},
    }

    rejected = project.api.raw.post(project.path + "/add-input", json=payload)

    assert rejected.status_code == 422
    assert rejected.json()["diagnostics"][0]["code"] == "missing_artifact"


def test_mapped_origin_pins_card_content_and_converts_each_item(
    project: Project,
) -> None:
    artifact = project.api.artifacts.create_artifact(
        workspace_id=project.workspace_id,
        body=wire.CreateArtifactRequest(
            artifact_type="scalar.integer", payload={"value": 42}
        ),
    ).data
    ref = wire.ArtifactRef(
        artifact_id=artifact.artifact_id,
        artifact_type="scalar.integer",
        schema_version=1,
    )
    _ = project.api.projects.submit_project_commands(
        workspace_id=project.workspace_id,
        project_id=project.head.project_id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=project.head.room_epoch,
            observed_sequence=project.head.collaboration_sequence,
            commands=[
                wire.AddCardCommand(
                    kind="add_card",
                    card=wire.CanvasCardDraft(
                        id="card-value",
                        source=wire.CardSourceArtifact(
                            kind="artifact", artifact_ref=ref
                        ),
                    ),
                )
            ],
        ),
    )
    request = wire.PythonAddInputRequest(
        name_hint="number_as_text",
        artifact_type=wire.ArtifactTypeKeyResponse(id="scalar.text", schema_version=1),
        origin=wire.PythonAddInputOrigin(
            value=wire.ArtifactRefSequence(
                artifact_type="scalar.integer", schema_version=1, item_refs=[ref]
            ),
            collection_mode="map",
            source_card_ids=["card-value"],
            conversion_path=[
                wire.GraphConversion(id="builtin.scalar.integer_to_text", version=1)
            ],
        ),
    )

    result = project.api.catalog.add_python_input(
        workspace_id=project.workspace_id,
        project_id=project.head.project_id,
        node_id="sink",
        body=request,
    ).data
    head = project.api.projects.get_project_head(
        workspace_id=project.workspace_id, project_id=project.head.project_id
    ).data

    origin = head.document.origins[-1]
    assert origin.id == result.origin_id
    assert origin.source_card_ids == ["card-value"]
    assert isinstance(origin.value, wire.ArtifactRefSequence)
    assert origin.value.item_refs[0].content_hash == artifact.content_hash
    assert origin.collection_mode == "map"
    assert origin.conversion_path[0].id == "builtin.scalar.integer_to_text"


@pytest.mark.parametrize(
    ("target", "path", "reason"),
    [
        ("scalar.integer", [], "incompatible_type"),
        ("scalar.text", [{"id": "missing", "version": 1}], "invalid_conversion"),
        (
            "scalar.text",
            [{"id": "builtin.scalar.integer_to_text", "version": 1}],
            "invalid_conversion",
        ),
    ],
)
def test_edge_must_deliver_the_input_type(
    project: Project, target: str, path: list[dict[str, object]], reason: str
) -> None:
    payload = {
        "name_hint": "extra",
        "artifact_type": {"id": target, "schema_version": 1},
        "connect_from": {
            "from_node": "source",
            "from_port": "text",
            "conversion_path": path,
        },
    }

    rejected = project.api.raw.post(project.path + "/add-input", json=payload)

    assert rejected.status_code == 422
    assert rejected.json()["diagnostics"][0]["code"] == reason


def test_mapping_an_input_cannot_widen_an_existing_scalar_feed(
    project: Project,
) -> None:
    artifact = project.api.artifacts.create_artifact(
        workspace_id=project.workspace_id,
        body=wire.CreateArtifactRequest(
            artifact_type="scalar.text", payload={"value": "test"}
        ),
    ).data
    sequence = wire.ArtifactRefSequence(
        artifact_type="scalar.text",
        schema_version=1,
        item_refs=[
            wire.ArtifactRef(
                artifact_id=artifact.artifact_id,
                artifact_type="scalar.text",
                schema_version=1,
            )
        ],
    )
    payload = {
        "name_hint": "extra",
        "artifact_type": TEXT,
        "origin": {
            "value": sequence.model_dump(mode="json", exclude_unset=True),
            "collection_mode": "map",
        },
    }

    rejected = project.api.raw.post(project.path + "/add-input", json=payload)
    after = project.api.projects.get_project_head(
        workspace_id=project.workspace_id, project_id=project.head.project_id
    ).data

    assert rejected.status_code == 422
    assert rejected.json()["diagnostics"][0]["code"] == "incompatible_shape"
    assert after == project.head


def test_inner_edge_must_accept_the_shape_at_each_call(called: Project) -> None:
    code = "def run(value: str) -> str: return value"
    manifest = analyze_python_source(code).manifest
    assert manifest
    before = called.api.projects.submit_project_commands(
        workspace_id=called.workspace_id,
        project_id=called.head.project_id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=called.head.room_epoch,
            observed_sequence=called.head.collaboration_sequence,
            commands=[
                wire.AddNodeCommand(
                    kind="add_node",
                    node=wire.CanvasNodeDraft(
                        kind="builtin",
                        id="producer",
                        graph_id="inner",
                        operator_id="python.execute",
                        operator_version=1,
                        config={
                            "code": code,
                            "code_sha256": hash_python_source(code),
                            "ports": manifest.model_dump(mode="json"),
                        },
                    ),
                ),
                wire.AddOriginCommand(
                    kind="add_origin",
                    origin=wire.CanvasOrigin(
                        id="driver",
                        to_node="call",
                        to_port="value",
                        collection_mode="map",
                        value=wire.ArtifactRefSequence(
                            artifact_type="scalar.text",
                            schema_version=1,
                            item_refs=[
                                wire.ArtifactRef(
                                    artifact_id=uuid4(),
                                    artifact_type="scalar.text",
                                    schema_version=1,
                                )
                            ],
                        ),
                    ),
                ),
            ],
        ),
    ).data.head
    payload = {
        "name_hint": "extra",
        "artifact_type": TEXT,
        "connect_from": {"from_node": "producer", "from_port": "result"},
    }

    rejected = called.api.raw.post(called.path + "/add-input", json=payload)
    after = called.api.projects.get_project_head(
        workspace_id=called.workspace_id, project_id=called.head.project_id
    ).data

    assert rejected.status_code == 422
    assert rejected.json()["diagnostics"][0]["code"] == "incompatible_shape"
    assert after == before


def _add_called_collector(
    called: Project, collector_id: str
) -> wire.ProjectHeadResponse:
    return called.api.projects.submit_project_commands(
        workspace_id=called.workspace_id,
        project_id=called.head.project_id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=called.head.room_epoch,
            observed_sequence=called.head.collaboration_sequence,
            commands=[
                wire.AddNodeCommand(
                    kind="add_node",
                    node=wire.CanvasNodeDraft(
                        kind="builtin",
                        id=collector_id,
                        graph_id="inner",
                        operator_id="sequence.collect",
                        operator_version=1,
                    ),
                ),
                wire.SetNodeInputPlugsCommand(
                    kind="set_node_input_plugs",
                    node_id="call",
                    expected_plug_ids=[],
                    input_plugs=[
                        wire.GraphInputPlug(id=slot, port="items")
                        for slot in ("first", "second", "spare")
                    ],
                ),
                wire.AddEdgeCommand(
                    kind="add_edge",
                    edge=wire.CanvasEdge(
                        id="collect-edge",
                        from_node="source",
                        from_port="text",
                        to_node="call",
                        to_port="items",
                        to_plug="first",
                    ),
                ),
                wire.AddOriginCommand(
                    kind="add_origin",
                    origin=wire.CanvasOrigin(
                        id="collect-origin",
                        to_node="call",
                        to_port="items",
                        to_plug="second",
                        value=wire.ArtifactRef(
                            artifact_id=uuid4(),
                            artifact_type="scalar.text",
                            schema_version=1,
                        ),
                    ),
                ),
            ],
        ),
    ).data.head


def test_rename_qualifies_sibling_plugs_and_feeds_in_one_batch(called: Project) -> None:
    before = _add_called_collector(called, "collector")

    result = called.api.catalog.rename_python_port(
        workspace_id=called.workspace_id,
        project_id=called.head.project_id,
        node_id="script",
        body=wire.PythonRenamePortRequest(
            direction="input", old_name="text", new_name="items"
        ),
    ).data
    after = called.api.projects.get_project_head(
        workspace_id=called.workspace_id, project_id=called.head.project_id
    ).data

    assert (
        result.sequence
        == after.collaboration_sequence
        == before.collaboration_sequence + 1
    )
    call = next(node for node in after.document.nodes if node.id == "call")
    assert call.input_plugs == [
        wire.GraphInputPlug(id=slot, port="items@collector")
        for slot in ("first", "second", "spare")
    ]
    edges = {edge.id: edge for edge in after.document.edges}
    assert edges["call-in"].to_port == "items@script"
    assert edges["collect-edge"].to_port == "items@collector"
    assert edges["collect-edge"].to_plug == "first"
    assert after.document.origins[-1].to_port == "items@collector"
    assert after.document.origins[-1].to_plug == "second"


def test_rename_rejects_qualified_sibling_port_longer_than_255(called: Project) -> None:
    before = _add_called_collector(called, "c" * 250)

    rejected = called.api.raw.post(
        called.path + "/rename-port",
        json={"direction": "input", "old_name": "text", "new_name": "items"},
    )
    after = called.api.projects.get_project_head(
        workspace_id=called.workspace_id, project_id=called.head.project_id
    ).data

    assert rejected.status_code == 422
    assert "255" in rejected.json()["diagnostics"][0]["message"]
    assert after == before


def test_add_input_map_refuses_downstream_config_port_consumer(
    project: Project,
) -> None:
    existing_out = [
        edge.id for edge in project.head.document.edges if edge.from_node == "script"
    ]
    before = project.api.projects.submit_project_commands(
        workspace_id=project.workspace_id,
        project_id=project.head.project_id,
        body=wire.SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=project.head.room_epoch,
            observed_sequence=project.head.collaboration_sequence,
            commands=[
                *(
                    [
                        wire.RemoveEdgesCommand(
                            kind="remove_edges", edge_ids=existing_out
                        )
                    ]
                    if existing_out
                    else []
                ),
                wire.AddNodeCommand(
                    kind="add_node",
                    node=wire.CanvasNodeDraft(
                        kind="builtin",
                        id="consumer",
                        operator_id="text.input",
                        operator_version=1,
                    ),
                ),
                wire.AddEdgeCommand(
                    kind="add_edge",
                    edge=wire.CanvasEdge(
                        id="to-config",
                        from_node="script",
                        from_port="result",
                        to_node="consumer",
                        to_port="config.text",
                    ),
                ),
            ],
        ),
    ).data.head
    artifact = project.api.artifacts.create_artifact(
        workspace_id=project.workspace_id,
        body=wire.CreateArtifactRequest(
            artifact_type="scalar.text", payload={"value": "one"}
        ),
    ).data
    sequence = wire.ArtifactRefSequence(
        artifact_type="scalar.text",
        schema_version=1,
        item_refs=[
            wire.ArtifactRef(
                artifact_id=artifact.artifact_id,
                artifact_type="scalar.text",
                schema_version=1,
            )
        ],
    )
    payload = {
        "name_hint": "items",
        "artifact_type": TEXT,
        "origin": {
            "value": sequence.model_dump(mode="json", exclude_unset=True),
            "collection_mode": "map",
        },
    }

    rejected = project.api.raw.post(project.path + "/add-input", json=payload)
    after = project.api.projects.get_project_head(
        workspace_id=project.workspace_id, project_id=project.head.project_id
    ).data

    assert rejected.status_code == 422
    assert rejected.json()["diagnostics"][0]["code"] == "incompatible_shape"
    assert "config.text" in rejected.json()["diagnostics"][0]["message"]
    assert after == before


def test_add_uploaded_blob_and_apply_blob_return(project: Project) -> None:
    api = project.api
    workspace = project.workspace_id
    content = b"\x00\xff\xfe"
    target = api.uploads.create_upload(
        workspace_id=workspace,
        body=wire.CreateUploadRequest(
            filename="data.bin",
            byte_size=len(content),
            content_type="application/octet-stream",
        ),
    ).data
    sent = api.raw.request(
        target.method, target.url, content=content, headers=target.headers or None
    )
    sent.raise_for_status()
    uploaded = api.uploads.complete_upload(
        workspace_id=workspace, upload_id=target.upload_id
    ).data
    key = wire.ArtifactTypeKeyResponse(id="file.blob", schema_version=1)
    assert uploaded.artifact_id and uploaded.artifact_type == "file.blob@1"
    ref = wire.ArtifactRef(
        artifact_id=uploaded.artifact_id, artifact_type=key.id, schema_version=1
    )

    added = api.catalog.add_python_input(
        workspace_id=workspace,
        project_id=project.head.project_id,
        node_id="script",
        body=wire.PythonAddInputRequest(
            name_hint="blob",
            artifact_type=key,
            origin=wire.PythonAddInputOrigin(value=ref),
        ),
    ).data

    assert added.origin_id
    assert 'blob: Annotated[Path, "file.blob"]' in added.code

    applied = api.catalog.apply_python_code(
        workspace_id=workspace,
        project_id=project.head.project_id,
        node_id="script",
        body=wire.PythonApplyRequest(
            code="def run(blob: BlobFile) -> BlobFile: return blob"
        ),
    ).data

    assert (
        applied.ports.inputs[0].artifact_type == applied.ports.outputs[0].artifact_type
    )
    assert applied.ports.outputs[0].artifact_type.id == "file.blob"
