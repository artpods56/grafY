"""Shared setup for the review routes introduced in issue #503.

Each Project has a table.apply_decisions@1 node. The routes read and write
its decisions origin as a chain of immutable table.data@1 artifacts.
"""

from collections.abc import Sequence
from typing import Any, TypedDict, cast
from uuid import UUID, uuid4

from fastapi import FastAPI
from grafy_api.bootstrap.resources import get_resources
from grafy_api.shared.auth_dependencies import workspace_actor
from grafy_client import wire
from grafy_core.artifacts import ArtifactRef
from grafy_core.contracts.table import TABLE_DATA, Table
from grafy_core.domain.collaboration import (
    AddNodeCommand,
    AddOriginCommand,
    InGraphCommand,
    ProjectCommand,
    PresentationReplacement,
    ReplacePresentationCommand,
    UpdateOriginCommand,
)
from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphNode,
    GraphOrigin,
    GraphPoint,
    GraphPresentationDocument,
    GraphPresentationView,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSourceFlow,
    GraphPresentationViewSplitLeaf,
)
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceCapability,
    WorkspacePatPrincipal,
)
from grafy_core.nodes.context import NodeExecutionContext
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import TEST_USER_ID, WORKSPACE_ID, browser_actor_override
from grafy_workbench.table.decisions import (
    ApplyTableDecisionsConfig,
    ApplyTableDecisionsInput,
    ApplyTableDecisionsNode,
    ReviewEvidence,
)

OTHER_WORKSPACE = UUID(int=0x9902)
TOKEN_ID = UUID(int=0x5150)
FOREIGN_TOKEN_ID = UUID(int=0x5151)

REVIEW_NODE = "review"

ITEMS_COLUMNS: list[dict[str, str]] = [
    {"id": "seat_id", "title": "Seat", "value_type": "text"},
    {"id": "name", "title": "Name", "value_type": "text"},
    {"id": "longitude", "title": "Longitude", "value_type": "number"},
    {"id": "latitude", "title": "Latitude", "value_type": "number"},
]
ITEMS_ROWS: list[dict[str, Any]] = [
    {"seat_id": "a", "name": "Alpha", "longitude": 1.0, "latitude": 2.0},
    {"seat_id": "b", "name": "Beta", "longitude": 3.0, "latitude": 4.0},
    {"seat_id": "c", "name": "Gamma", "longitude": 5.0, "latitude": 6.0},
]

HUMAN_DECISION_COLUMNS: list[dict[str, str]] = [
    {"id": "record_key", "title": "Record key", "value_type": "text"},
    {"id": "decision_status", "title": "Decision status", "value_type": "text"},
    {"id": "picked_candidate", "title": "Picked candidate", "value_type": "text"},
    {"id": "picked_candidate_source", "title": "Source", "value_type": "text"},
    {"id": "decision_lon", "title": "Decision longitude", "value_type": "number"},
    {"id": "decision_lat", "title": "Decision latitude", "value_type": "number"},
    {"id": "decision_note", "title": "Decision note", "value_type": "text"},
    {"id": "field_overrides", "title": "Field overrides", "value_type": "json"},
    {"id": "based_on_hash", "title": "Based on hash", "value_type": "text"},
    {"id": "decided_by", "title": "Decided by", "value_type": "text"},
    {"id": "decided_at", "title": "Decided at", "value_type": "text"},
]


def app(client: TestSDK) -> FastAPI:
    return cast("FastAPI", client.browser.app)


def portal(client: TestSDK):
    portal = client.browser.portal
    assert portal is not None
    return portal


def base(project_id: UUID, node_id: str = REVIEW_NODE) -> str:
    return (
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{project_id}"
        f"/graphs/main/reviews/{node_id}"
    )


def graph(head: wire.ProjectHeadResponse, graph_id: str = "main") -> GraphDocument:
    document = next(
        graph.document for graph in head.document.graphs if graph.id == graph_id
    )
    return GraphDocument.model_validate(document.model_dump(mode="json"))


def submit(
    client: TestSDK, project_id: UUID, commands: Sequence[ProjectCommand]
) -> None:
    head_response = client.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert head_response.status_code == 200, head_response.text
    head = head_response.data
    response = client.projects.submit_project_commands(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        body=wire.SubmitProjectCommandRequest.model_validate(
            {
                "command_id": uuid4(),
                "room_epoch": head.room_epoch,
                "observed_sequence": head.collaboration_sequence,
                "commands": [command.model_dump(mode="json") for command in commands],
            }
        ),
    )
    if response.status_code != 200:
        raise AssertionError(response.text)


def add_review_node(
    client: TestSDK,
    project_id: UUID,
    *,
    items_artifact_id: UUID | None = None,
    node_id: str = REVIEW_NODE,
) -> None:
    commands: list[ProjectCommand] = [
        InGraphCommand(
            graph_id="main",
            command=AddNodeCommand(
                node=GraphNode(
                    kind="builtin",
                    id=node_id,
                    operator_id="table.apply_decisions",
                    operator_version=1,
                    config={
                        "key_column": "seat_id",
                        "lon_column": "longitude",
                        "lat_column": "latitude",
                    },
                    position=GraphPoint(x=0, y=0),
                )
            ),
        )
    ]
    if items_artifact_id is not None:
        commands.append(
            InGraphCommand(
                graph_id="main",
                command=AddOriginCommand(
                    origin=GraphOrigin(
                        id=f"items-{node_id}",
                        to_node=node_id,
                        to_port="items",
                        value=ArtifactRef.from_key(
                            artifact_id=items_artifact_id, key=TABLE_DATA.key
                        ),
                        source_card_ids=None,
                    )
                ),
            )
        )
    submit(client, project_id, commands)


def set_table_origin(
    client: TestSDK,
    project_id: UUID,
    artifact_id: UUID,
    node_id: str = REVIEW_NODE,
    *,
    port: str = "decisions",
) -> None:
    head_response = client.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert head_response.status_code == 200, head_response.text
    head = head_response.data
    document = graph(head)
    existing = next(
        (
            origin
            for origin in document.origins
            if origin.to_node == node_id and origin.to_port == port
        ),
        None,
    )
    ref = ArtifactRef.from_key(artifact_id=artifact_id, key=TABLE_DATA.key)
    if existing is not None:
        command = UpdateOriginCommand(
            origin=existing.model_copy(update={"value": ref, "source_card_ids": None}),
            expected_origin=existing,
        )
    else:
        command = AddOriginCommand(
            origin=GraphOrigin(
                id=f"{port}-{node_id}",
                to_node=node_id,
                to_port=port,
                value=ref,
                source_card_ids=None,
            )
        )
    submit(client, project_id, [InGraphCommand(graph_id="main", command=command)])


def human_decisions_artifact(client: TestSDK, rows: list[dict[str, Any]]) -> UUID:
    normalized = [
        {column["id"]: None for column in HUMAN_DECISION_COLUMNS}
        | {"based_on_hash": "0" * 64}
        | row
        for row in rows
    ]
    create_table_response = client.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest.model_validate(
            {
                "artifact_type": TABLE_DATA.key.id,
                "schema_version": TABLE_DATA.key.schema_version,
                "payload": {"columns": HUMAN_DECISION_COLUMNS, "rows": normalized},
                "title": "A table",
            }
        ),
    )
    assert create_table_response.status_code == 201, create_table_response.text
    return create_table_response.data.artifact_id


def add_view(client: TestSDK, project_id: UUID) -> GraphPresentationView:
    head_response = client.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert head_response.status_code == 200, head_response.text
    head = head_response.data
    document = graph(head)
    view = GraphPresentationView(
        id="view-1",
        title="Places",
        root=GraphPresentationViewSplitLeaf(pane_id="p"),
        panes=(
            GraphPresentationViewPane(
                id="p", source=GraphPresentationViewPaneSourceFlow()
            ),
        ),
    )
    presentation = GraphPresentationDocument.model_validate(
        {**document.presentation.model_dump(), "views": [view.model_dump()]}
    )
    submit(
        client,
        project_id,
        [
            InGraphCommand(
                graph_id="main",
                command=ReplacePresentationCommand(
                    presentation=PresentationReplacement.from_document(presentation)
                ),
            )
        ],
    )
    return view


class ReviewTarget(TypedDict):
    workspace_id: UUID
    project_id: UUID
    graph_id: str
    node_id: str


def item_hash(rows: list[dict[str, Any]]) -> str:
    evidence = ReviewEvidence(
        ApplyTableDecisionsConfig(
            key_column="seat_id", lon_column="longitude", lat_column="latitude"
        ),
        Table.model_validate({"columns": ITEMS_COLUMNS, "rows": rows}),
    )
    return evidence.snapshot(rows[0]["seat_id"])


ITEM_HASHES = {row["seat_id"]: item_hash([row]) for row in ITEMS_ROWS}


def use_pat(
    client: TestSDK,
    capabilities: frozenset[WorkspaceCapability],
    *,
    token_id: UUID = TOKEN_ID,
    workspace_id: UUID = WORKSPACE_ID,
) -> None:
    app(client).dependency_overrides[workspace_actor] = lambda: WorkspacePatPrincipal(
        actor=ActorContext(
            user_id=TEST_USER_ID, credential_reference=f"pat:{token_id}"
        ),
        workspace_id=workspace_id,
        capabilities=capabilities,
        token_id=token_id,
    )


def use_browser(client: TestSDK) -> None:
    app(client).dependency_overrides[workspace_actor] = browser_actor_override


def load_table(client: TestSDK, artifact_id: UUID) -> Table:
    async def load() -> Table:
        tables = get_resources(app(client)).workbench.artifact_tables
        artifact = await tables.get(WORKSPACE_ID, artifact_id)
        assert artifact is not None
        page = await tables.load_table_page(artifact, offset=0, limit=10_000)
        return Table(columns=page.columns, rows=page.rows)

    return portal(client).call(load)


def run_node(client: TestSDK, items: Table, decisions: Table | None):
    async def run():
        return await ApplyTableDecisionsNode().run(
            NodeExecutionContext(workspace_id=WORKSPACE_ID),
            ApplyTableDecisionsConfig.model_validate(
                {
                    "key_column": "seat_id",
                    "lon_column": "longitude",
                    "lat_column": "latitude",
                }
            ),
            ApplyTableDecisionsInput(items=items, decisions=decisions),
        )

    return portal(client).call(run)


def project_with_review_node(
    client: TestSDK, *, with_items: bool = True
) -> tuple[UUID, UUID | None]:
    project_response = client.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Field notes")
    )
    assert project_response.status_code == 201, project_response.text
    project_id = project_response.data.id
    items_artifact_id = None
    if with_items:
        items_response = client.artifacts.create_artifact(
            workspace_id=WORKSPACE_ID,
            body=wire.CreateArtifactRequest.model_validate(
                {
                    "artifact_type": TABLE_DATA.key.id,
                    "schema_version": TABLE_DATA.key.schema_version,
                    "payload": {"columns": ITEMS_COLUMNS, "rows": ITEMS_ROWS},
                    "title": "A table",
                }
            ),
        )
        assert items_response.status_code == 201, items_response.text
        items_artifact_id = items_response.data.artifact_id
    add_review_node(client, project_id, items_artifact_id=items_artifact_id)
    return project_id, items_artifact_id


EVIDENCE: dict[str, Any] = {
    "summary": "OCR page 3 reads 'Alpha'",
    "confidence": 0.92,
    "sources": [
        {
            "kind": "source_region",
            "label": "Page 3, top line",
            "page": 2,
            "region": {"x": 10, "y": 20, "width": 300, "height": 40},
            "quote": "Alpha",
        },
        {"kind": "table_row", "label": "Row 0", "row_index": 0},
    ],
}
