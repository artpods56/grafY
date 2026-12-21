"""Review routes (Stage 6 of issue #503): proposals, the human guard, handback.

The routes under ``/graphs/{graph_id}/reviews/{node_id}`` read and write the
``decisions`` origin of one ``table.apply_decisions@1`` node as an immutable
``table.data@1`` artifact chain. These tests drive them over HTTP against a
real app: a Project with the review step and a wired items table, then

* batch proposals (up to 50) with evidence and an auto-captured
  ``inspection_context`` from the caller's active View session,
* the human authority guard (409 over any human decision, nothing changes),
* handback -> list -> agent re-proposes cleanly,
* ``table.apply_decisions@1`` run on the resulting table: ``proposed`` and
  ``handback`` rows never reach the gold output and never mutate the source
  row, while a human ``approved`` row does,
* capability and workspace isolation (403/404), foreign PAT session 404.
"""

from collections.abc import Sequence
from dataclasses import replace
from typing import Any, TypedDict, cast
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from grafy_api.bootstrap.resources import get_resources
from grafy_api.features.reviews._engine.inspection import view_version
from grafy_api.shared.app_state import get_identity
from grafy_api.shared.auth_dependencies import workspace_actor
from grafy_client import wire
from grafy_client.errors import error_body
from grafy_core.artifacts import ArtifactObject, ArtifactRef
from grafy_core.contracts.table import TABLE_DATA, Table
from grafy_core.domain.collaboration import (
    AddEdgeCommand,
    AddNodeCommand,
    AddOriginCommand,
    InGraphCommand,
    ProjectCommand,
    RenameProjectCommand,
    ReplacePresentationCommand,
    UpdateNodeConfigurationCommand,
    UpdateOriginCommand,
)
from grafy_core.domain.errors import (
    CapabilityDeniedError,
    CollaborationCommandRejectedError,
    CollaborationHeadConflictError,
)
from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphEdge,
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
    User,
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspacePatPrincipal,
    WorkspaceRole,
)
from grafy_core.nodes.context import NodeExecutionContext
from grafy_core.ports.artifacts import UnitOfWorkPort
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import (
    TEST_USER_ID,
    WORKSPACE_ID,
    ActorSwitcher,
    browser_actor_override,
)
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


def _app(client: TestSDK) -> FastAPI:
    return cast("FastAPI", client.browser.app)


def _portal(client: TestSDK):
    portal = client.browser.portal
    assert portal is not None
    return portal


def _base(project_id: UUID, node_id: str = REVIEW_NODE) -> str:
    return (
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{project_id}"
        f"/graphs/main/reviews/{node_id}"
    )


def _graph(head: wire.ProjectHeadResponse, graph_id: str = "main") -> GraphDocument:
    document = next(
        graph.document for graph in head.document.graphs if graph.id == graph_id
    )
    return GraphDocument.model_validate(document.model_dump(mode="json"))


def _submit(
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


def _add_review_node(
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
    _submit(client, project_id, commands)


def _set_table_origin(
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
    graph = _graph(head)
    existing = next(
        (
            origin
            for origin in graph.origins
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
    _submit(client, project_id, [InGraphCommand(graph_id="main", command=command)])


def _human_decisions_artifact(client: TestSDK, rows: list[dict[str, Any]]) -> UUID:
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


def _add_view(client: TestSDK, project_id: UUID) -> GraphPresentationView:
    head_response = client.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert head_response.status_code == 200, head_response.text
    head = head_response.data
    graph = _graph(head)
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
        {**graph.presentation.model_dump(), "views": [view.model_dump()]}
    )
    _submit(
        client,
        project_id,
        [
            InGraphCommand(
                graph_id="main",
                command=ReplacePresentationCommand(presentation=presentation),
            )
        ],
    )
    return view


class ReviewTarget(TypedDict):
    workspace_id: UUID
    project_id: UUID
    graph_id: str
    node_id: str


def _item_hash(rows: list[dict[str, Any]]) -> str:
    evidence = ReviewEvidence(
        ApplyTableDecisionsConfig(
            key_column="seat_id", lon_column="longitude", lat_column="latitude"
        ),
        Table.model_validate({"columns": ITEMS_COLUMNS, "rows": rows}),
    )
    return evidence.snapshot(rows[0]["seat_id"])


ITEM_HASHES = {row["seat_id"]: _item_hash([row]) for row in ITEMS_ROWS}


def _use_pat(
    client: TestSDK,
    capabilities: frozenset[WorkspaceCapability],
    *,
    token_id: UUID = TOKEN_ID,
    workspace_id: UUID = WORKSPACE_ID,
) -> None:
    _app(client).dependency_overrides[workspace_actor] = lambda: WorkspacePatPrincipal(
        actor=ActorContext(
            user_id=TEST_USER_ID, credential_reference=f"pat:{token_id}"
        ),
        workspace_id=workspace_id,
        capabilities=capabilities,
        token_id=token_id,
    )


def _use_browser(client: TestSDK) -> None:
    _app(client).dependency_overrides[workspace_actor] = browser_actor_override


def _load_table(client: TestSDK, artifact_id: UUID) -> Table:
    async def load() -> Table:
        tables = get_resources(_app(client)).workbench.artifact_tables
        artifact = await tables.get(WORKSPACE_ID, artifact_id)
        assert artifact is not None
        page = await tables.load_table_page(artifact, offset=0, limit=10_000)
        return Table(columns=page.columns, rows=page.rows)

    return _portal(client).call(load)


def _run_node(client: TestSDK, items: Table, decisions: Table | None):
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

    return _portal(client).call(run)


def _project_with_review_node(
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
    _add_review_node(client, project_id, items_artifact_id=items_artifact_id)
    return project_id, items_artifact_id


_EVIDENCE: dict[str, Any] = {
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


# --- listing and counts ------------------------------------------------------


def test_list_decisions_on_a_fresh_node_is_an_empty_queue(builtin_sdk: TestSDK) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)

    response = builtin_sdk.reviews.list_review_decisions(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )

    assert response.status_code == 200, response.text
    body = response.data
    assert body.project_id == project_id
    assert body.graph_id == "main"
    assert body.node_id == REVIEW_NODE
    assert body.decisions_artifact_id is None
    assert response.response.json()["counts"] == {
        "pending": 3,
        "proposed": 0,
        "handback": 0,
        "verified": 0,
        "rejected": 0,
        "total": 3,
    }
    assert body.decisions == []


def test_list_decisions_falls_back_to_the_decisions_rows_without_items(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk, with_items=False)
    proposals = builtin_sdk.raw.post(
        f"{_base(project_id)}/proposals",
        json={"proposals": [{"record_key": "x"}, {"record_key": "y"}]},
    )
    assert proposals.status_code == 409, proposals.text
    artifact = _human_decisions_artifact(
        builtin_sdk,
        [
            {
                "record_key": "x",
                "decision_status": "proposed",
                "based_on_hash": "0" * 64,
            },
            {
                "record_key": "y",
                "decision_status": "proposed",
                "based_on_hash": "0" * 64,
            },
        ],
    )
    _set_table_origin(builtin_sdk, project_id, artifact)
    body = builtin_sdk.reviews.list_review_decisions(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    ).data
    assert body.evidence_hashes == {}
    assert body.counts.total == 2
    assert body.counts.proposed == 2
    assert body.counts.pending == 0
    assert [record.record_key for record in body.decisions] == ["x", "y"]


# --- proposals -----------------------------------------------------------------


def test_batch_proposals_round_trip_evidence_and_hashes(builtin_sdk: TestSDK) -> None:
    project_id, items_artifact_id = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )

    proposals = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest.model_validate(
            {
                "proposals": [
                    {
                        "record_key": "a",
                        "lon": 11.0,
                        "lat": 12.0,
                        "note": "matches the ledger",
                        "field_overrides": {"name": "Alpha (ledger)"},
                        "evidence": _EVIDENCE,
                    },
                    {"record_key": "b"},
                ]
            }
        ),
    )

    assert proposals.status_code == 200, proposals.text
    body = proposals.data
    assert body.proposed_keys == ["a", "b"]
    assert len(body.content_hash) == 64
    assert proposals.response.json()["counts"] == {
        "pending": 1,
        "proposed": 2,
        "handback": 0,
        "verified": 0,
        "rejected": 0,
        "total": 3,
    }

    result = builtin_sdk.reviews.list_review_decisions(**target)
    listed = result.data
    assert listed.decisions_artifact_id == body.decisions_artifact_id
    by_key = {record.record_key: record for record in listed.decisions}
    assert set(by_key) == {"a", "b"}
    record_a = by_key["a"]
    assert record_a.decision_status == "proposed"
    assert record_a.decision_lon == 11.0
    assert record_a.decision_lat == 12.0
    assert record_a.decision_note == "matches the ledger"
    payload_a = next(
        record
        for record in result.response.json()["decisions"]
        if record["record_key"] == "a"
    )
    assert payload_a["picked_candidate"] is None
    assert record_a.field_overrides == {"name": "Alpha (ledger)"}
    # The server expands omitted source attributes to explicit nulls.
    absent = {
        "artifact_id": None,
        "candidate_id": None,
        "content_hash": None,
        "page": None,
        "quote": None,
        "region": None,
        "row_index": None,
        "url": None,
    }
    assert payload_a["evidence"] == {
        **_EVIDENCE,
        "sources": [absent | source for source in _EVIDENCE["sources"]],
    }
    assert record_a.decided_by == "Owner"
    assert record_a.decided_at
    assert listed.items_artifact_id == items_artifact_id
    assert listed.candidates_artifact_id is None
    assert listed.item_keys == ["a", "b", "c"]
    for key in ("a", "b"):
        assert by_key[key].based_on_hash == listed.evidence_hashes[key].item

    # Filters: the counts always describe the full queue, decisions are filtered.
    filtered = builtin_sdk.reviews.list_review_decisions(
        **target, status="proposed"
    ).data
    assert [record.record_key for record in filtered.decisions] == ["a", "b"]
    assert filtered.counts.proposed == 2

    verified = builtin_sdk.reviews.list_review_decisions(**target, status="verified")

    assert verified.data.decisions == []
    one = builtin_sdk.reviews.list_review_decisions(**target, record_key="a").data
    assert [record.record_key for record in one.decisions] == ["a"]


def test_proposals_accept_a_batch_of_fifty(builtin_sdk: TestSDK) -> None:
    project_response = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Field notes")
    )
    assert project_response.status_code == 201, project_response.text
    project_id = project_response.data.id
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    rows = [dict(ITEMS_ROWS[0], seat_id=f"r-{index:02d}") for index in range(50)]
    create_table_response = builtin_sdk.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest.model_validate(
            {
                "artifact_type": TABLE_DATA.key.id,
                "schema_version": TABLE_DATA.key.schema_version,
                "payload": {"columns": ITEMS_COLUMNS, "rows": rows},
                "title": "A table",
            }
        ),
    )
    assert create_table_response.status_code == 201, create_table_response.text
    _add_review_node(
        builtin_sdk,
        project_id,
        items_artifact_id=create_table_response.data.artifact_id,
    )

    proposals = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest.model_validate(
            {"proposals": [{"record_key": f"r-{index:02d}"} for index in range(50)]}
        ),
    )

    assert proposals.status_code == 200, proposals.text
    assert len(proposals.data.proposed_keys) == 50
    listed = builtin_sdk.reviews.list_review_decisions(**target).data
    assert len(listed.decisions) == 50
    assert listed.counts.total == 50
    assert listed.counts.pending == 0
    assert listed.counts.proposed == 50


def test_duplicate_record_keys_in_one_batch_are_refused(builtin_sdk: TestSDK) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)

    response = builtin_sdk.raw.post(
        f"{_base(project_id)}/proposals",
        json={"proposals": [{"record_key": "a"}, {"record_key": "a"}]},
    )

    assert response.status_code == 422, response.text

    remaining = builtin_sdk.reviews.list_review_decisions(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )

    assert remaining.data.decisions == []


def test_reproposing_over_a_proposed_or_handback_row_is_allowed(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    first = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest.model_validate(
            {
                "proposals": [
                    {
                        "record_key": "a",
                        "evidence": {"summary": "first pass", "confidence": 0.5},
                    }
                ]
            }
        ),
    )
    assert first.status_code == 200, first.text

    handed = builtin_sdk.reviews.handback_review_decision(
        **target,
        body=wire.ReviewHandbackRequest(record_key="a", note="look again"),
    )
    assert handed.status_code == 200, handed.text
    handed_body = handed.data
    assert handed_body.decision.decision_status == "handback"
    assert handed_body.decision.decision_note == "look again"
    # The handback preserved the proposal's evidence.
    assert handed_body.decision.evidence is not None
    assert handed_body.decision.evidence.summary == "first pass"

    listed = builtin_sdk.reviews.list_review_decisions(**target, status="handback").data
    assert [record.record_key for record in listed.decisions] == ["a"]
    assert listed.counts.handback == 1
    assert listed.counts.proposed == 0

    # The agent re-proposes cleanly on top of the handback.
    again = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest.model_validate(
            {
                "proposals": [
                    {
                        "record_key": "a",
                        "evidence": {"summary": "second pass", "confidence": 0.8},
                    }
                ]
            }
        ),
    )
    assert again.status_code == 200, again.text
    record = builtin_sdk.reviews.list_review_decisions(
        **target, record_key="a"
    ).data.decisions[0]
    assert record.decision_status == "proposed"
    assert record.evidence is not None
    assert record.evidence.summary == "second pass"
    assert record.evidence.confidence == 0.8


# --- the human authority guard -------------------------------------------------


@pytest.mark.parametrize(
    "human_status", ["approved", "picked", "manual_pin", "edited", "rejected"]
)
def test_proposing_over_a_human_decision_is_a_409_and_changes_nothing(
    builtin_sdk: TestSDK, human_status: str
) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    human = _human_decisions_artifact(
        builtin_sdk,
        [
            {
                "record_key": "a",
                "decision_status": human_status,
                "decision_note": "human",
                "decision_lon": 11.0,
                "decision_lat": 12.0,
                "field_overrides": {"name": "Human name"},
                "decided_by": "Owner",
                "decided_at": "2024-01-01T00:00:00+00:00",
            }
        ],
    )
    _set_table_origin(builtin_sdk, project_id, human)
    before = builtin_sdk.reviews.list_review_decisions(**target).response.json()

    response = builtin_sdk.raw.post(
        f"{_base(project_id)}/proposals",
        json={"proposals": [{"record_key": "a", "note": "agent disagrees"}]},
    )

    assert response.status_code == 409, response.text
    detail = error_body(response).detail
    assert isinstance(detail, str)
    assert "already has a human decision" in detail
    assert "hand it back" in detail
    after = builtin_sdk.reviews.list_review_decisions(**target).response.json()
    assert after == before


def test_handback_then_repropose_unlocks_the_record(builtin_sdk: TestSDK) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    human = _human_decisions_artifact(
        builtin_sdk,
        [
            {
                "record_key": "a",
                "decision_status": "approved",
                "picked_candidate": "geonames",
                "picked_candidate_source": "group",
                "decision_lon": 11.0,
                "decision_lat": 12.0,
                "field_overrides": {"name": "Human name"},
                "based_on_hash": "a" * 64,
                "decided_by": "Owner",
                "decided_at": "2024-01-01T00:00:00+00:00",
            }
        ],
    )
    _set_table_origin(builtin_sdk, project_id, human)

    forbidden_proposal = builtin_sdk.raw.post(
        f"{_base(project_id)}/proposals", json={"proposals": [{"record_key": "a"}]}
    )

    assert forbidden_proposal.status_code == 409

    # The human hands the record back; everything but status/note/decider is kept.
    handed = builtin_sdk.reviews.handback_review_decision(
        **target,
        body=wire.ReviewHandbackRequest(record_key="a", note="not sure, re-check"),
    )
    assert handed.status_code == 200, handed.text
    decision = handed.data.decision
    assert decision.decision_status == "handback"
    assert decision.decision_note == "not sure, re-check"
    assert decision.picked_candidate == "geonames"
    assert decision.decision_lon == 11.0
    assert decision.decision_lat == 12.0
    assert decision.field_overrides == {"name": "Human name"}
    assert decision.based_on_hash == "a" * 64
    assert decision.decided_by == "Owner"

    # Now a proposal over the same key is accepted again.
    reproposed = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest.model_validate(
            {"proposals": [{"record_key": "a", "note": "agent again"}]}
        ),
    )
    assert reproposed.status_code == 200, reproposed.text
    record = builtin_sdk.reviews.list_review_decisions(
        **target, record_key="a"
    ).data.decisions[0]
    assert record.decision_status == "proposed"
    assert record.decision_note == "agent again"


def test_handback_without_a_proposal_requires_a_live_item(builtin_sdk: TestSDK) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )

    unknown_handback = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions/handback",
        json={"record_key": "zz", "note": "unknown"},
    )

    assert unknown_handback.status_code == 422
    response = builtin_sdk.reviews.handback_review_decision(
        **target,
        body=wire.ReviewHandbackRequest(
            record_key="a", note="handed back without a proposal"
        ),
    )
    assert response.status_code == 200, response.text
    decision = response.data.decision
    assert decision.record_key == "a"
    assert decision.decision_status == "handback"
    listed = builtin_sdk.reviews.list_review_decisions(**target, status="handback").data
    assert listed.decisions == [decision]
    assert decision.based_on_hash == listed.evidence_hashes["a"].item


# --- the node proves the boundary ----------------------------------------------


def test_apply_decisions_node_never_applies_proposed_or_handback_rows(
    builtin_sdk: TestSDK,
) -> None:
    project_id, items_artifact_id = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    assert items_artifact_id is not None
    proposal = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest.model_validate(
            {
                "proposals": [
                    {
                        "record_key": "a",
                        "lon": 91.0,
                        "lat": 82.0,
                        "field_overrides": {"name": "agent edit"},
                        "evidence": _EVIDENCE,
                    }
                ]
            }
        ),
    )
    assert proposal.status_code == 200
    human = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=proposal.data.decisions_artifact_id,
            changes=[
                wire.ReviewDecisionChange(
                    record_key="c",
                    decision_status="approved",
                    based_on_hash=ITEM_HASHES["c"],
                    decision_lon=51.0,
                    decision_lat=52.0,
                    field_overrides={"name": "Human name"},
                )
            ],
            reset_keys=[],
        ),
    )
    assert human.status_code == 200

    handback_result = builtin_sdk.reviews.handback_review_decision(
        **target,
        body=wire.ReviewHandbackRequest(record_key="b", note="re-check"),
    )

    assert handback_result.status_code == 200
    artifact_id = builtin_sdk.reviews.list_review_decisions(
        **target
    ).data.decisions_artifact_id
    assert artifact_id is not None

    items = _load_table(builtin_sdk, items_artifact_id)
    decisions = _load_table(builtin_sdk, artifact_id)
    output = _run_node(builtin_sdk, items, decisions)

    gold = {row["seat_id"]: row for row in output.decisions.rows}
    assert set(gold) == {"c"}
    resolved = {row["seat_id"]: row for row in output.resolved.rows}
    # proposed and handback rows never mutate the source row.
    assert resolved["a"]["name"] == "Alpha"
    assert resolved["a"]["longitude"] == 1.0
    assert resolved["a"]["latitude"] == 2.0
    assert resolved["a"]["decision_status"] == "proposed"
    assert resolved["b"]["name"] == "Beta"
    assert resolved["b"]["longitude"] == 3.0
    assert resolved["b"]["decision_status"] == "handback"
    # The human row applies and enters the gold table.
    assert resolved["c"]["name"] == "Human name"
    assert resolved["c"]["longitude"] == 51.0
    assert resolved["c"]["latitude"] == 52.0
    assert gold["c"]["name"] == "Human name"
    assert resolved["a"]["decision_status"] not in {"approved"}


def test_promoted_rows_apply_once_a_human_verifies_them(builtin_sdk: TestSDK) -> None:
    project_id, items_artifact_id = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    assert items_artifact_id is not None
    proposal = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest.model_validate(
            {"proposals": [{"record_key": "a", "lon": 91.0}]}
        ),
    )
    assert proposal.status_code == 200
    handback = builtin_sdk.reviews.handback_review_decision(
        **target,
        body=wire.ReviewHandbackRequest(record_key="a", note="re-check"),
    )
    assert handback.status_code == 200
    human = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=handback.data.decisions_artifact_id,
            changes=[
                wire.ReviewDecisionChange(
                    record_key="a",
                    decision_status="edited",
                    based_on_hash=ITEM_HASHES["a"],
                    decision_lon=21.0,
                    decision_lat=22.0,
                    field_overrides={"name": "Verified name"},
                )
            ],
            reset_keys=[],
        ),
    )
    assert human.status_code == 200
    artifact_id = human.data.decisions_artifact_id

    output = _run_node(
        builtin_sdk,
        _load_table(builtin_sdk, items_artifact_id),
        _load_table(builtin_sdk, artifact_id),
    )

    resolved = {row["seat_id"]: row for row in output.resolved.rows}
    gold = {row["seat_id"]: row for row in output.decisions.rows}
    assert set(gold) == {"a"}
    assert resolved["a"]["name"] == "Verified name"
    assert resolved["a"]["longitude"] == 21.0
    assert resolved["a"]["decision_status"] == "edited"


# --- inspection context capture -------------------------------------------------


def test_proposal_captures_the_active_view_session(builtin_sdk: TestSDK) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    view = _add_view(builtin_sdk, project_id)
    _use_pat(
        builtin_sdk,
        frozenset(
            {
                WorkspaceCapability.VIEW_PROJECT,
                WorkspaceCapability.VIEW_ARTIFACTS,
                WorkspaceCapability.EDIT_PROJECT,
            }
        ),
    )
    opened = builtin_sdk.view_sessions.open_view_session(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        body=wire.ViewSessionCreateRequest(graph_id="main", view_id="view-1"),
    )
    assert opened.status_code == 201, opened.text
    session_id = str(opened.data.session_id)

    response = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest.model_validate(
            {
                "proposals": [{"record_key": "a"}],
                "session_id": session_id,
            }
        ),
    )

    assert response.status_code == 200, response.text
    record = builtin_sdk.reviews.list_review_decisions(
        **target, record_key="a"
    ).data.decisions[0]
    context = record.inspection_context
    assert context is not None
    assert context.graph_id == "main"
    assert context.view_id == "view-1"
    assert context.view_version == view_version(view)
    assert context.view_title == "Places"
    assert context.captured_at
    assert [pane.pane_id for pane in context.panes] == ["p"]


def test_explicit_inspection_context_wins_over_session_capture(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    _add_view(builtin_sdk, project_id)
    _use_pat(
        builtin_sdk,
        frozenset(
            {
                WorkspaceCapability.VIEW_PROJECT,
                WorkspaceCapability.VIEW_ARTIFACTS,
                WorkspaceCapability.EDIT_PROJECT,
            }
        ),
    )
    opened = builtin_sdk.view_sessions.open_view_session(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        body=wire.ViewSessionCreateRequest(graph_id="main", view_id="view-1"),
    )
    assert opened.status_code == 201, opened.text
    explicit: dict[str, Any] = {
        "graph_id": "main",
        "view_id": "view-other",
        "view_version": "0123456789abcdef",
        "panes": [],
    }

    response = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest.model_validate(
            {
                "proposals": [{"record_key": "a", "inspection_context": explicit}],
                "session_id": str(opened.data.session_id),
            }
        ),
    )

    assert response.status_code == 200, response.text
    record = builtin_sdk.reviews.list_review_decisions(
        **target, record_key="a"
    ).data.decisions[0]
    assert record.inspection_context is not None
    assert record.inspection_context.view_id == "view-other"
    assert record.inspection_context.view_version == "0123456789abcdef"


def test_a_foreign_pat_session_is_not_found(builtin_sdk: TestSDK) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    _add_view(builtin_sdk, project_id)
    full = frozenset(
        {
            WorkspaceCapability.VIEW_PROJECT,
            WorkspaceCapability.VIEW_ARTIFACTS,
            WorkspaceCapability.EDIT_PROJECT,
        }
    )
    _use_pat(builtin_sdk, full)
    opened = builtin_sdk.view_sessions.open_view_session(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        body=wire.ViewSessionCreateRequest(graph_id="main", view_id="view-1"),
    )
    assert opened.status_code == 201, opened.text
    session_id = str(opened.data.session_id)

    # Another token of the same user cannot read that session: 404, no hint.
    _use_pat(builtin_sdk, full, token_id=FOREIGN_TOKEN_ID)
    response = builtin_sdk.raw.post(
        f"{_base(project_id)}/proposals",
        json={"proposals": [{"record_key": "a"}], "session_id": session_id},
    )
    assert response.status_code == 404, response.text

    # An unknown session id is a 404 too.
    response = builtin_sdk.raw.post(
        f"{_base(project_id)}/proposals",
        json={"proposals": [{"record_key": "a"}], "session_id": str(uuid4())},
    )
    assert response.status_code == 404, response.text

    remaining = builtin_sdk.reviews.list_review_decisions(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )

    assert remaining.data.decisions == []


# --- capabilities and isolation --------------------------------------------------


def test_capability_gating_on_read_and_write(builtin_sdk: TestSDK) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    read_caps = frozenset(
        {WorkspaceCapability.VIEW_PROJECT, WorkspaceCapability.VIEW_ARTIFACTS}
    )

    _use_pat(builtin_sdk, read_caps)

    visible = builtin_sdk.reviews.list_review_decisions(**target)

    assert visible.status_code == 200
    refused = builtin_sdk.raw.post(
        f"{_base(project_id)}/proposals", json={"proposals": [{"record_key": "a"}]}
    )
    assert refused.status_code == 403, refused.text

    forbidden_handback = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions/handback", json={"record_key": "a", "note": "x"}
    )

    assert forbidden_handback.status_code == 403

    _use_pat(
        builtin_sdk,
        frozenset({WorkspaceCapability.VIEW_PROJECT, WorkspaceCapability.EDIT_PROJECT}),
    )

    forbidden_read = builtin_sdk.raw.get(f"{_base(project_id)}/decisions")
    forbidden_proposal = builtin_sdk.raw.post(
        f"{_base(project_id)}/proposals", json={"proposals": [{"record_key": "a"}]}
    )

    assert forbidden_read.status_code == 403
    assert forbidden_proposal.status_code == 403

    # The full browser role can do both.
    _use_browser(builtin_sdk)

    visible = builtin_sdk.reviews.list_review_decisions(**target)
    allowed_proposal = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest.model_validate(
            {"proposals": [{"record_key": "a"}]}
        ),
    )

    assert visible.status_code == 200
    assert allowed_proposal.status_code == 200


def test_workspace_project_graph_and_node_isolation(builtin_sdk: TestSDK) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    other_project_response = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Field notes")
    )
    assert other_project_response.status_code == 201, other_project_response.text
    other_project = other_project_response.data.id

    # Another workspace: 404, for a PAT bound elsewhere and for the browser.
    _use_pat(
        builtin_sdk,
        frozenset(
            {WorkspaceCapability.VIEW_PROJECT, WorkspaceCapability.VIEW_ARTIFACTS}
        ),
        workspace_id=OTHER_WORKSPACE,
    )
    response = builtin_sdk.raw.get(
        f"/v1/workspaces/{OTHER_WORKSPACE}/projects/{project_id}"
        f"/graphs/main/reviews/{REVIEW_NODE}/decisions"
    )
    assert response.status_code == 404, response.text
    _use_browser(builtin_sdk)
    response = builtin_sdk.raw.get(
        f"/v1/workspaces/{uuid4()}/projects/{project_id}"
        f"/graphs/main/reviews/{REVIEW_NODE}/decisions"
    )
    assert response.status_code == 404, response.text

    # Unknown project, graph and node.
    missing_project = builtin_sdk.raw.get(f"{_base(uuid4())}/decisions")

    assert missing_project.status_code == 404
    response = builtin_sdk.raw.get(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{project_id}/graphs/nope/reviews/{REVIEW_NODE}/decisions"
    )
    assert response.status_code == 404, response.text

    visible = builtin_sdk.reviews.list_review_decisions(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )

    assert visible.status_code == 200
    response = builtin_sdk.raw.get(f"{_base(project_id, 'missing')}/decisions")
    assert response.status_code == 404, response.text

    # A node that is not a review step: 422.
    head_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert head_response.status_code == 200, head_response.text
    head = head_response.data
    _submit(
        builtin_sdk,
        project_id,
        [
            InGraphCommand(
                graph_id="main",
                command=AddNodeCommand(
                    node=GraphNode(
                        kind="builtin",
                        id="plain",
                        operator_id="text.input",
                        operator_version=1,
                        config={"text": "draft"},
                        position=GraphPoint(x=10, y=10),
                    )
                ),
            )
        ],
    )
    del head
    response = builtin_sdk.raw.get(f"{_base(project_id, 'plain')}/decisions")
    assert response.status_code == 422, response.text
    detail = error_body(response).detail
    assert isinstance(detail, str)
    assert "table.apply_decisions" in detail
    refused = builtin_sdk.raw.post(
        f"{_base(other_project)}/proposals", json={"proposals": [{"record_key": "a"}]}
    )
    assert refused.status_code == 404


def test_stale_decisions_are_visible_but_no_longer_verified(
    builtin_sdk: TestSDK,
) -> None:
    items_rows = [
        *ITEMS_ROWS,
        {"seat_id": "d", "name": "Delta", "longitude": 7.0, "latitude": 8.0},
        {"seat_id": "e", "name": "Epsilon", "longitude": 9.0, "latitude": 10.0},
        {"seat_id": "f", "name": "Foxtrot", "longitude": 11.0, "latitude": 12.0},
        {"seat_id": "g", "name": "Unsaved", "longitude": 13.0, "latitude": 14.0},
    ]
    project_response = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Field notes")
    )
    assert project_response.status_code == 201, project_response.text
    project_id = project_response.data.id
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    items_response = builtin_sdk.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest.model_validate(
            {
                "artifact_type": TABLE_DATA.key.id,
                "schema_version": TABLE_DATA.key.schema_version,
                "payload": {"columns": ITEMS_COLUMNS, "rows": items_rows},
                "title": "A table",
            }
        ),
    )
    assert items_response.status_code == 201, items_response.text
    items_artifact_id = items_response.data.artifact_id
    _add_review_node(builtin_sdk, project_id, items_artifact_id=items_artifact_id)
    rows_by_key = {row["seat_id"]: row for row in items_rows}

    def stale_hash(key: str) -> str:
        return _item_hash([{**rows_by_key[key], "name": "Changed"}])

    artifact = _human_decisions_artifact(
        builtin_sdk,
        [
            {
                "record_key": "a",
                "decision_status": "approved",
                "based_on_hash": stale_hash("a"),
                "decision_note": "Preserve this",
                "field_overrides": {"name": "Keep this too"},
                "decided_by": "Owner",
                "decided_at": "2024-06-01T00:00:00+00:00",
            },
            {
                "record_key": "b",
                "decision_status": "approved",
                "based_on_hash": _item_hash([rows_by_key["b"]]),
            },
            {
                "record_key": "c",
                "decision_status": "rejected",
                "based_on_hash": stale_hash("c"),
            },
            {
                "record_key": "d",
                "decision_status": "picked",
                "based_on_hash": stale_hash("d"),
            },
            {
                "record_key": "e",
                "decision_status": "manual_pin",
                "based_on_hash": stale_hash("e"),
            },
            {
                "record_key": "f",
                "decision_status": "edited",
                "based_on_hash": stale_hash("f"),
            },
            {
                "record_key": "gone",
                "decision_status": "approved",
                "decision_note": "Sheet 336",
            },
        ],
    )
    _set_table_origin(builtin_sdk, project_id, artifact)

    result = builtin_sdk.reviews.list_review_decisions(**target)
    listed = result.data

    assert result.response.json()["counts"] == {
        "pending": 6,
        "proposed": 0,
        "handback": 0,
        "verified": 1,
        "rejected": 0,
        "total": 7,
    }
    records = {record.record_key: record for record in listed.decisions}
    assert set(records) == {"a", "b", "c", "d", "e", "f", "gone"}
    assert records["a"].decision_status == "approved"
    assert records["a"].needs_review
    assert records["a"].based_on_hash == stale_hash("a")
    assert records["a"].decision_note == "Preserve this"
    assert records["a"].field_overrides == {"name": "Keep this too"}
    assert records["a"].decided_by == "Owner"
    assert records["a"].decided_at == "2024-06-01T00:00:00+00:00"
    record_b = next(
        record
        for record in result.response.json()["decisions"]
        if record["record_key"] == "b"
    )
    assert record_b["needs_review"] is False
    for key, status in {
        "c": "rejected",
        "d": "picked",
        "e": "manual_pin",
        "f": "edited",
    }.items():
        assert records[key].decision_status == status
        assert records[key].needs_review
    assert records["gone"].needs_review
    assert records["gone"].decision_status == "approved"
    assert records["gone"].decision_note == "Sheet 336"

    expected_filters: dict[wire.StatusFilter, set[str]] = {
        "pending": {"a", "c", "d", "e", "f"},
        "verified": {"b"},
        "approved": {"b"},
        "edited": set(),
        "picked": set(),
        "manual_pin": set(),
        "rejected": set(),
    }
    for status, expected_keys in expected_filters.items():
        response = builtin_sdk.reviews.list_review_decisions(**target, status=status)
        assert response.status_code == 200, response.text
        filtered = response.data
        assert {record.record_key for record in filtered.decisions} == expected_keys
        assert filtered.counts == listed.counts

    for_g = builtin_sdk.reviews.list_review_decisions(**target, record_key="g")
    for_gone = builtin_sdk.reviews.list_review_decisions(**target, record_key="gone")

    assert for_g.data.decisions == []
    assert for_gone.data.decisions == [records["gone"]]
    assert listed.decisions_artifact_id == artifact


def test_review_checks_the_picked_candidate_on_reads_and_proposal_writes(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    candidate = {**ITEMS_ROWS[0], "candidate_id": "c1", "longitude": 30.25}
    columns = [
        *ITEMS_COLUMNS,
        {"id": "candidate_id", "title": "Candidate", "value_type": "text"},
    ]
    original_response = builtin_sdk.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest.model_validate(
            {
                "artifact_type": TABLE_DATA.key.id,
                "schema_version": TABLE_DATA.key.schema_version,
                "payload": {"columns": columns, "rows": [candidate]},
                "title": "A table",
            }
        ),
    )
    assert original_response.status_code == 201, original_response.text
    original = original_response.data.artifact_id
    _set_table_origin(builtin_sdk, project_id, original, port="candidates")
    queue = builtin_sdk.reviews.list_review_decisions(**target).data
    assert queue.candidates_artifact_id == original
    assert queue.related_candidate_keys == [("a", "c1")]
    snapshot = queue.evidence_hashes["a"].related["c1"]
    saved = _human_decisions_artifact(
        builtin_sdk,
        [
            {
                "record_key": "a",
                "picked_candidate": "c1",
                "picked_candidate_source": "related",
                "decision_status": "picked",
                "based_on_hash": snapshot,
                "decision_note": "Sheet 336",
            }
        ],
    )
    _set_table_origin(builtin_sdk, project_id, saved)
    current = builtin_sdk.reviews.list_review_decisions(**target, status="verified")
    assert current.data.counts.verified == 1
    assert current.response.json()["decisions"][0]["needs_review"] is False

    replaced_response = builtin_sdk.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest.model_validate(
            {
                "artifact_type": TABLE_DATA.key.id,
                "schema_version": TABLE_DATA.key.schema_version,
                "payload": {
                    "columns": columns,
                    "rows": [{**candidate, "longitude": 32.75}],
                },
                "title": "A table",
            }
        ),
    )
    assert replaced_response.status_code == 201, replaced_response.text
    replaced = replaced_response.data.artifact_id
    _set_table_origin(builtin_sdk, project_id, replaced, port="candidates")
    stale = builtin_sdk.reviews.list_review_decisions(**target, status="pending").data
    assert stale.counts.verified == 0
    assert stale.decisions_artifact_id == saved
    assert stale.decisions[0].needs_review

    refused_proposal = builtin_sdk.raw.post(
        f"{_base(project_id)}/proposals", json={"proposals": [{"record_key": "a"}]}
    )

    assert refused_proposal.status_code == 409
    accepted = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest.model_validate(
            {"proposals": [{"record_key": "b"}]}
        ),
    )
    assert accepted.status_code == 200
    assert accepted.data.counts.verified == 0
    reread = builtin_sdk.reviews.list_review_decisions(**target, record_key="a").data
    assert reread.decisions == stale.decisions
    assert reread.decisions[0].based_on_hash == snapshot

    _set_table_origin(builtin_sdk, project_id, original, port="candidates")
    restored = builtin_sdk.reviews.list_review_decisions(
        **target, status="verified"
    ).data
    assert restored.decisions == current.data.decisions


# --- human submissions -------------------------------------------------------


def test_reviewer_can_submit_only_decisions_and_loses_access_on_revoke(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    viewer = ActorSwitcher(uuid4())
    identity = get_identity(_app(builtin_sdk))

    async def seed_viewer() -> None:
        async with identity.identity_uow_factory() as uow:
            await uow.identity.add_user(
                User(
                    id=viewer.user_id,
                    email="viewer@example.test",
                    display_name="Viktoria",
                )
            )
            await uow.identity.add_membership(
                WorkspaceMembership(
                    workspace_id=WORKSPACE_ID,
                    user_id=viewer.user_id,
                    role=WorkspaceRole.VIEWER,
                )
            )
            await uow.commit()

    async def allow_reviews(allowed: bool) -> None:
        await identity.identity_service.change_member_role(
            actor=browser_actor_override(),
            workspace_id=WORKSPACE_ID,
            user_id=viewer.user_id,
            role=WorkspaceRole.VIEWER,
            can_submit_decisions=allowed,
        )

    _portal(builtin_sdk).call(seed_viewer)
    _app(builtin_sdk).dependency_overrides[workspace_actor] = viewer.actor
    before_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert before_response.status_code == 200, before_response.text
    before = before_response.data

    visible = builtin_sdk.reviews.list_review_decisions(**target)
    forbidden_save = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [
                {
                    "record_key": "a",
                    "decision_status": "approved",
                    "based_on_hash": ITEM_HASHES["a"],
                }
            ],
            "reset_keys": [],
        },
    )

    assert visible.status_code == 200
    assert forbidden_save.status_code == 403
    _portal(builtin_sdk).call(allow_reviews, True)

    saved = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=None,
            changes=[
                wire.ReviewDecisionChange(
                    record_key="a",
                    decision_status="approved",
                    based_on_hash=ITEM_HASHES["a"],
                )
            ],
            reset_keys=[],
        ),
    )
    assert saved.status_code == 200, saved.text
    result = saved.data
    assert result.decisions[0].decided_by == "Viktoria"
    assert result.decisions[0].decided_at
    assert saved.response.json()["decisions"][0]["needs_review"] is False
    assert len(result.content_hash) == 64
    after_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert after_response.status_code == 200, after_response.text
    after = after_response.data
    assert after.collaboration_sequence == before.collaboration_sequence + 1
    original = _graph(before)
    updated = _graph(after)
    assert updated.model_copy(update={"origins": original.origins}) == original
    assert len(updated.origins) == len(original.origins) + 1
    origin = next(o for o in updated.origins if o.to_port == "decisions")
    assert origin.to_node == REVIEW_NODE
    assert isinstance(origin.value, ArtifactRef)
    assert origin.value.artifact_id == result.decisions_artifact_id
    assert origin.value.content_hash == result.content_hash
    assert origin.value.key() == TABLE_DATA.key
    assert origin.source_card_ids is None

    # Both the generic route and its service must always require EDIT_PROJECT.
    rename = RenameProjectCommand(name="Forbidden", expected_name="Field notes")
    body = wire.SubmitProjectCommandRequest.model_validate(
        {
            "command_id": uuid4(),
            "room_epoch": after.room_epoch,
            "observed_sequence": after.collaboration_sequence,
            "commands": [rename.model_dump(mode="json")],
        }
    )
    command = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{project_id}/commands",
        json=body.model_dump(mode="json"),
    )
    assert command.status_code == 403, command.text

    async def submit_directly() -> None:
        with pytest.raises(CapabilityDeniedError):
            await get_resources(_app(builtin_sdk)).collaboration.submit_commands(
                actor=viewer.actor(),
                workspace_id=WORKSPACE_ID,
                project_id=project_id,
                command_id=uuid4(),
                observed_room_epoch=after.room_epoch,
                observed_sequence=after.collaboration_sequence,
                commands=(rename,),
            )

    _portal(builtin_sdk).call(submit_directly)
    denied = builtin_sdk.raw.post(
        f"{_base(project_id)}/proposals", json={"proposals": [{"record_key": "b"}]}
    )
    assert denied.status_code == 403, denied.text
    authored = builtin_sdk.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts",
        json={
            "artifact_type": TABLE_DATA.key.id,
            "schema_version": TABLE_DATA.key.schema_version,
            "payload": {"columns": ITEMS_COLUMNS, "rows": ITEMS_ROWS},
            "title": "Arbitrary table",
        },
    )
    assert authored.status_code == 403, authored.text
    _portal(builtin_sdk).call(allow_reviews, False)
    denied = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": str(result.decisions_artifact_id),
            "changes": [
                {
                    "record_key": "b",
                    "decision_status": "approved",
                    "based_on_hash": ITEM_HASHES["b"],
                }
            ],
            "reset_keys": [],
        },
    )
    assert denied.status_code == 403

    after_refusal_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert after_refusal_response.status_code == 200, after_refusal_response.text
    after_refusal = after_refusal_response.data

    assert after_refusal.collaboration_sequence == after.collaboration_sequence


def test_submit_decisions_rejects_pat_and_foreign_workspace(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    other_url = _base(project_id).replace(str(WORKSPACE_ID), str(OTHER_WORKSPACE))
    foreign = builtin_sdk.raw.post(
        f"{other_url}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [
                {
                    "record_key": "a",
                    "decision_status": "approved",
                    "based_on_hash": ITEM_HASHES["a"],
                }
            ],
            "reset_keys": [],
        },
    )
    assert foreign.status_code == 404, foreign.text
    _use_pat(builtin_sdk, frozenset(WorkspaceCapability))
    denied = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [
                {
                    "record_key": "a",
                    "decision_status": "approved",
                    "based_on_hash": ITEM_HASHES["a"],
                }
            ],
            "reset_keys": [],
        },
    )
    assert denied.status_code == 403, denied.text
    _use_browser(builtin_sdk)

    remaining = builtin_sdk.reviews.list_review_decisions(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )

    assert remaining.data.decisions == []


def test_submit_decisions_preserves_evidence_and_unedited_rows_and_resets_only_requested_keys(
    builtin_sdk: TestSDK,
) -> None:
    project_id, items_id = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    assert items_id is not None
    proposal = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest.model_validate(
            {
                "proposals": [
                    {
                        "record_key": "a",
                        "evidence": _EVIDENCE,
                        "inspection_context": {"graph_id": "main", "view_id": "places"},
                    },
                    {"record_key": "b", "note": "Still checking"},
                ]
            }
        ),
    )
    assert proposal.status_code == 200, proposal.text
    prior_id = proposal.data.decisions_artifact_id
    prior = builtin_sdk.reviews.list_review_decisions(**target).data.decisions
    approved = wire.ReviewDecisionChange(
        record_key="a",
        decision_status="approved",
        based_on_hash=ITEM_HASHES["a"],
        field_overrides={"name": "Alpha village"},
    )
    pinned = wire.ReviewDecisionChange(
        record_key="c",
        decision_status="manual_pin",
        based_on_hash=ITEM_HASHES["c"],
        decision_lon=30.25,
        decision_lat=54,
    )
    saved = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=prior_id,
            changes=[
                approved,
                pinned,
            ],
            reset_keys=[],
        ),
    )
    assert saved.status_code == 200, saved.text
    data = saved.data
    assert data.decisions_artifact_id != prior_id
    a, b, c = data.decisions
    assert a.decision_status == "approved"
    assert a.inspection_context == prior[0].inspection_context
    assert a.evidence == prior[0].evidence
    assert b == prior[1]
    assert c.decision_status == "manual_pin"

    reloaded = builtin_sdk.reviews.list_review_decisions(**target)

    assert reloaded.data.decisions == data.decisions
    old = _load_table(builtin_sdk, prior_id)
    assert old.rows[0]["decision_status"] == "proposed"
    new = _load_table(builtin_sdk, data.decisions_artifact_id)
    applied = _run_node(builtin_sdk, _load_table(builtin_sdk, items_id), new)
    assert [row["name"] for row in applied.decisions.rows] == ["Alpha village", "Gamma"]
    assert applied.decisions.rows[1]["longitude"] == 30.25

    # Two clients read the same old table. A stale reset cannot delete a new decision.
    conflict = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": str(prior_id),
            "changes": [],
            "reset_keys": ["a"],
        },
    )
    assert conflict.status_code == 409, conflict.text

    conflict = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [
                {
                    "record_key": "b",
                    "decision_status": "approved",
                    "based_on_hash": ITEM_HASHES["b"],
                }
            ],
            "reset_keys": [],
        },
    )

    assert conflict.status_code == 409
    reset = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=data.decisions_artifact_id,
            changes=[],
            reset_keys=["a"],
        ),
    )
    assert reset.status_code == 200, reset.text
    assert reset.data.decisions == [
        b,
        c,
    ]

    reloaded = builtin_sdk.reviews.list_review_decisions(**target)

    assert reloaded.data.decisions == [b, c]


def test_submit_decisions_protects_user_data_and_rejects_bad_deltas(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    before_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert before_response.status_code == 200, before_response.text
    before = before_response.data
    approved = {
        "record_key": "a",
        "decision_status": "approved",
        "based_on_hash": ITEM_HASHES["a"],
    }
    invalid = [
        {
            "record_key": "not-an-item",
            "decision_status": "approved",
            "based_on_hash": "0" * 64,
        },
        {**approved, "decision_status": "proposed"},
        {**approved, "decision_status": "handback"},
        {**approved, "decision_status": "manual_pin"},
        {**approved, "decision_status": "picked"},
        {
            **approved,
            "decision_status": "picked",
            "picked_candidate": "tool:unverified",
        },
        {**approved, "decision_lon": 1},
        {**approved, "decision_lon": True, "decision_lat": 1},
        {**approved, "decision_lon": 1, "decision_lat": 91},
        {**approved, "field_overrides": {"seat_id": "b"}},
        {**approved, "field_overrides": {"unknown": "stray column"}},
        {**approved, "field_overrides": {"longitude": "west"}},
        {**approved, "field_overrides": {"latitude": 93}},
        {**approved, "decided_by": "Not me"},
        {**approved, "decided_at": "2025-01-02"},
        {**approved, "evidence": _EVIDENCE},
        {**approved, "inspection_context": {"view_id": "places", "graph_id": "main"}},
        {**approved, "needs_review": False},
    ]
    for change in invalid:
        bad = builtin_sdk.raw.post(
            f"{_base(project_id)}/decisions",
            json={
                "expected_decisions_artifact_id": None,
                "changes": [change],
                "reset_keys": [],
            },
        )
        assert bad.status_code == 422, (change, bad.text)

    empty_batch = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [],
            "reset_keys": [],
        },
    )
    duplicate_keys = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [approved, approved],
            "reset_keys": [],
        },
    )
    conflicting_reset = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [approved],
            "reset_keys": ["a"],
        },
    )
    missing_reset = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [],
            "reset_keys": ["a"],
        },
    )

    assert empty_batch.status_code == 422
    assert duplicate_keys.status_code == 422
    assert conflicting_reset.status_code == 422
    assert missing_reset.status_code == 422
    missing_base = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={"changes": [approved], "reset_keys": []},
    )
    assert missing_base.status_code == 422
    for digest in ("", "stale", "related:" + "0" * 64):
        invalid_digest = builtin_sdk.raw.post(
            f"{_base(project_id)}/decisions",
            json={
                "expected_decisions_artifact_id": None,
                "changes": [{**approved, "based_on_hash": digest}],
                "reset_keys": [],
            },
        )

        assert invalid_digest.status_code == 422
    for digest in ("0" * 64, ITEM_HASHES["b"]):
        stale = builtin_sdk.raw.post(
            f"{_base(project_id)}/decisions",
            json={
                "expected_decisions_artifact_id": None,
                "changes": [
                    {
                        "record_key": "a",
                        "decision_status": "approved",
                        "based_on_hash": digest,
                    }
                ],
                "reset_keys": [],
            },
        )
        assert stale.status_code == 409, stale.text

    after_rejections_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert after_rejections_response.status_code == 200, after_rejections_response.text
    after_rejections = after_rejections_response.data

    assert after_rejections.collaboration_sequence == before.collaboration_sequence


def test_submit_decisions_note_only_keeps_stale_hashes(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    previous = [
        {
            "record_key": "a",
            "decision_status": "approved",
            "based_on_hash": "a" * 64,
            "field_overrides": {"name": "Old Alpha"},
        },
        {
            "record_key": "b",
            "decision_status": "picked",
            "based_on_hash": "b" * 64,
            "picked_candidate": "obsolete",
            "picked_candidate_source": "related",
        },
        {
            "record_key": "deleted",
            "decision_status": "approved",
            "based_on_hash": "c" * 64,
        },
    ]
    prior = _human_decisions_artifact(builtin_sdk, previous)
    _set_table_origin(builtin_sdk, project_id, prior)
    noted = [dict(record, decision_note="Check the map") for record in previous[:2]]
    saved = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=prior,
            changes=[
                wire.ReviewDecisionChange.model_validate(change) for change in noted
            ],
            reset_keys=[],
        ),
    )
    assert saved.status_code == 200, saved.text
    data = saved.data
    a, b, orphan = data.decisions
    assert a.needs_review and a.based_on_hash == "a" * 64
    assert a.field_overrides == {"name": "Old Alpha"}
    assert b.needs_review and b.based_on_hash == "b" * 64
    assert b.picked_candidate == "obsolete"
    assert a.decision_note == b.decision_note == "Check the map"
    assert orphan.record_key == "deleted"
    base = data.decisions_artifact_id
    pruned = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=base,
            changes=[],
            reset_keys=["deleted"],
        ),
    )
    assert pruned.status_code == 200
    base = pruned.data.decisions_artifact_id
    changed = dict(
        noted[0], field_overrides={"name": "New Alpha"}, decision_note="changed"
    )

    stale_update = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": str(base),
            "changes": [changed],
            "reset_keys": [],
        },
    )

    assert stale_update.status_code == 409
    confirmed = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=base,
            changes=[
                wire.ReviewDecisionChange(
                    record_key="a",
                    decision_status="approved",
                    based_on_hash=ITEM_HASHES["a"],
                )
            ],
            reset_keys=[],
        ),
    )
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.response.json()["decisions"][0]["needs_review"] is False


def test_submit_decisions_validates_chosen_related_row_and_source(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    columns = [
        *ITEMS_COLUMNS,
        {"id": "candidate_id", "title": "Candidate", "value_type": "text"},
    ]
    candidate = {**ITEMS_ROWS[0], "candidate_id": "c1", "longitude": 30.25}
    original_response = builtin_sdk.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest.model_validate(
            {
                "artifact_type": TABLE_DATA.key.id,
                "schema_version": TABLE_DATA.key.schema_version,
                "payload": {"columns": columns, "rows": [candidate]},
                "title": "A table",
            }
        ),
    )
    assert original_response.status_code == 201, original_response.text
    original = original_response.data.artifact_id
    _set_table_origin(builtin_sdk, project_id, original, port="candidates")
    queue = builtin_sdk.reviews.list_review_decisions(**target).data
    assert queue.candidates_artifact_id == original
    assert queue.related_candidate_keys == [("a", "c1")]
    snapshot = queue.evidence_hashes["a"].related["c1"]
    pick = {
        "record_key": "a",
        "decision_status": "picked",
        "based_on_hash": snapshot,
        "picked_candidate": "c1",
        "picked_candidate_source": "related",
    }
    for candidates in [
        [{**candidate, "seat_id": "b"}],
        [candidate, candidate],
        [{**candidate, "longitude": 31}],
    ]:
        table_response = builtin_sdk.artifacts.create_artifact(
            workspace_id=WORKSPACE_ID,
            body=wire.CreateArtifactRequest.model_validate(
                {
                    "artifact_type": TABLE_DATA.key.id,
                    "schema_version": TABLE_DATA.key.schema_version,
                    "payload": {"columns": columns, "rows": candidates},
                    "title": "A table",
                }
            ),
        )
        assert table_response.status_code == 201, table_response.text
        table = table_response.data.artifact_id
        _set_table_origin(builtin_sdk, project_id, table, port="candidates")
        rejected = builtin_sdk.raw.post(
            f"{_base(project_id)}/decisions",
            json={
                "expected_decisions_artifact_id": None,
                "changes": [pick],
                "reset_keys": [],
            },
        )
        assert rejected.status_code == 409, rejected.text

    create_table_response = builtin_sdk.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest.model_validate(
            {
                "artifact_type": TABLE_DATA.key.id,
                "schema_version": TABLE_DATA.key.schema_version,
                "payload": {"columns": columns, "rows": [candidate]},
                "title": "A table",
            }
        ),
    )
    assert create_table_response.status_code == 201, create_table_response.text
    _set_table_origin(
        builtin_sdk,
        project_id,
        create_table_response.data.artifact_id,
        port="candidates",
    )
    no_candidate_digest = {
        "record_key": "a",
        "decision_status": "picked",
        "based_on_hash": ITEM_HASHES["a"],
        "picked_candidate": "c1",
        "picked_candidate_source": "related",
    }

    missing_digest = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [no_candidate_digest],
            "reset_keys": [],
        },
    )

    assert missing_digest.status_code == 409
    accepted = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=None,
            changes=[wire.ReviewDecisionChange.model_validate(pick)],
            reset_keys=[],
        ),
    )
    assert accepted.status_code == 200, accepted.text
    assert accepted.response.json()["decisions"][0]["needs_review"] is False

    verified = builtin_sdk.reviews.list_review_decisions(**target)

    assert verified.data.counts.verified == 1


def test_submit_decisions_fails_closed_on_ambiguous_or_unreadable_tables(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk, with_items=False)

    stale_update = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [
                {
                    "record_key": "a",
                    "decision_status": "approved",
                    "based_on_hash": ITEM_HASHES["a"],
                }
            ],
            "reset_keys": [],
        },
    )

    assert stale_update.status_code == 409
    items_id_response = builtin_sdk.artifacts.create_artifact(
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
    assert items_id_response.status_code == 201, items_id_response.text
    items_id = items_id_response.data.artifact_id
    _set_table_origin(builtin_sdk, project_id, items_id, port="items")
    ambiguous = _human_decisions_artifact(
        builtin_sdk,
        [
            {
                "record_key": "a",
                "decision_status": "approved",
                "based_on_hash": ITEM_HASHES["a"],
            },
            {
                "record_key": "a",
                "decision_status": "approved",
                "based_on_hash": ITEM_HASHES["a"],
            },
        ],
    )
    malformed = _human_decisions_artifact(
        builtin_sdk,
        [
            {
                "record_key": "a",
                "decision_status": "invalid",
                "based_on_hash": ITEM_HASHES["a"],
            }
        ],
    )
    for prior in (items_id, ambiguous, malformed):
        _set_table_origin(builtin_sdk, project_id, prior)
        before_response = builtin_sdk.projects.get_project_head(
            workspace_id=WORKSPACE_ID, project_id=project_id
        )
        assert before_response.status_code == 200, before_response.text
        before = before_response.data
        refused = builtin_sdk.raw.post(
            f"{_base(project_id)}/decisions",
            json={
                "expected_decisions_artifact_id": str(prior),
                "changes": [
                    {
                        "record_key": "c",
                        "decision_status": "approved",
                        "based_on_hash": ITEM_HASHES["c"],
                    }
                ],
                "reset_keys": [],
            },
        )
        assert refused.status_code == 409, refused.text

        after_rejections_response = builtin_sdk.projects.get_project_head(
            workspace_id=WORKSPACE_ID, project_id=project_id
        )
        assert after_rejections_response.status_code == 200, (
            after_rejections_response.text
        )
        after_rejections = after_rejections_response.data

        assert after_rejections.collaboration_sequence == before.collaboration_sequence


def test_submit_decisions_cannot_replace_a_wired_input(builtin_sdk: TestSDK) -> None:
    project_id, items = _project_with_review_node(builtin_sdk)
    _add_review_node(
        builtin_sdk, project_id, node_id="upstream", items_artifact_id=items
    )
    edge = GraphEdge(
        id="manual-source",
        from_node="upstream",
        from_port="decisions",
        to_node=REVIEW_NODE,
        to_port="decisions",
    )
    _submit(
        builtin_sdk,
        project_id,
        [InGraphCommand(graph_id="main", command=AddEdgeCommand(edge=edge))],
    )
    response = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [
                {
                    "record_key": "a",
                    "decision_status": "approved",
                    "based_on_hash": ITEM_HASHES["a"],
                }
            ],
            "reset_keys": [],
        },
    )
    assert response.status_code == 409, response.text
    document_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert document_response.status_code == 200, document_response.text
    document = _graph(document_response.data)
    assert document.edges == (edge,)
    assert all(o.to_port != "decisions" for o in document.origins)


def test_submit_decisions_rechecks_head_and_target_under_lock(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    accepted = builtin_sdk.reviews.submit_review_decisions(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=None,
            changes=[
                wire.ReviewDecisionChange(
                    record_key="a",
                    decision_status="approved",
                    based_on_hash=ITEM_HASHES["a"],
                )
            ],
            reset_keys=[],
        ),
    )
    assert accepted.status_code == 200, accepted.text
    artifact_id = accepted.data.decisions_artifact_id
    head_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert head_response.status_code == 200, head_response.text
    head = head_response.data
    resources = get_resources(_app(builtin_sdk))

    async def verify() -> None:
        previous = await resources.workbench.artifact_tables.get(
            WORKSPACE_ID, artifact_id
        )
        assert previous is not None
        derived = replace(
            previous,
            id=uuid4(),
            metadata={
                **previous.metadata,
                "derived_from_artifact_id": str(artifact_id),
            },
        )

        async def unexpected_registration(uow: UnitOfWorkPort) -> ArtifactObject:
            raise AssertionError("A rejected batch must not stage the table")

        async def submit(
            table: ArtifactObject = derived,
            *,
            epoch: UUID = head.room_epoch,
            sequence: int = head.collaboration_sequence,
            node: str = REVIEW_NODE,
        ) -> None:
            await resources.collaboration.submit_review_decisions(
                actor=browser_actor_override(),
                workspace_id=WORKSPACE_ID,
                project_id=project_id,
                graph_id="main",
                node_id=node,
                observed_room_epoch=epoch,
                observed_sequence=sequence,
                artifact=table,
                register_artifact=unexpected_registration,
            )

        with pytest.raises(CollaborationHeadConflictError):
            await submit(epoch=uuid4())
        with pytest.raises(CollaborationHeadConflictError):
            await submit(sequence=head.collaboration_sequence - 1)
        with pytest.raises(CollaborationCommandRejectedError):
            await submit(node="other")
        for table in (
            previous,  # no parent
            replace(derived, workspace_id=OTHER_WORKSPACE),
            replace(derived, artifact_type="other.type"),
            replace(derived, schema_version=2),
            replace(derived, sha256=None),
            replace(
                derived,
                metadata={**derived.metadata, "authored_by_user_id": str(uuid4())},
            ),
            replace(derived, metadata={**derived.metadata, "authored_by": "agent"}),
        ):
            with pytest.raises(CollaborationCommandRejectedError):
                await submit(table)

    _portal(builtin_sdk).call(verify)

    after_rejection_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert after_rejection_response.status_code == 200, after_rejection_response.text
    after_rejection = after_rejection_response.data

    assert after_rejection.collaboration_sequence == head.collaboration_sequence


def test_submit_decisions_checks_the_whole_group_before_accepting_a_candidate(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    _submit(
        builtin_sdk,
        project_id,
        [
            InGraphCommand(
                graph_id="main",
                command=UpdateNodeConfigurationCommand(
                    node_id=REVIEW_NODE, field=field, value=value
                ),
            )
            for field, value in (
                ("mode", "candidate_groups"),
                ("candidate_source_column", "name"),
            )
        ],
    )
    rows = [ITEMS_ROWS[0], {**ITEMS_ROWS[0], "name": "Second", "longitude": 31}]
    create_table_response = builtin_sdk.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest.model_validate(
            {
                "artifact_type": TABLE_DATA.key.id,
                "schema_version": TABLE_DATA.key.schema_version,
                "payload": {"columns": ITEMS_COLUMNS, "rows": rows},
                "title": "A table",
            }
        ),
    )
    assert create_table_response.status_code == 201, create_table_response.text
    _set_table_origin(
        builtin_sdk, project_id, create_table_response.data.artifact_id, port="items"
    )
    queue = builtin_sdk.reviews.list_review_decisions(**target).data
    assert queue.group_candidate_ids == [rows[0]["name"], "Second"]
    selected = {
        "record_key": "a",
        "decision_status": "picked",
        "based_on_hash": queue.evidence_hashes["a"].item,
        "picked_candidate": "Second",
        "picked_candidate_source": "group",
    }
    modified = [{**rows[0], "latitude": 10}, rows[1]]
    create_table_response = builtin_sdk.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest.model_validate(
            {
                "artifact_type": TABLE_DATA.key.id,
                "schema_version": TABLE_DATA.key.schema_version,
                "payload": {"columns": ITEMS_COLUMNS, "rows": modified},
                "title": "A table",
            }
        ),
    )
    assert create_table_response.status_code == 201, create_table_response.text
    _set_table_origin(
        builtin_sdk, project_id, create_table_response.data.artifact_id, port="items"
    )
    mismatch = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [selected],
            "reset_keys": [],
        },
    )
    assert mismatch.status_code == 409, mismatch.text
    create_table_response = builtin_sdk.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest.model_validate(
            {
                "artifact_type": TABLE_DATA.key.id,
                "schema_version": TABLE_DATA.key.schema_version,
                "payload": {"columns": ITEMS_COLUMNS, "rows": rows},
                "title": "A table",
            }
        ),
    )
    assert create_table_response.status_code == 201, create_table_response.text
    _set_table_origin(
        builtin_sdk, project_id, create_table_response.data.artifact_id, port="items"
    )
    absent = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [dict(selected, picked_candidate="Missing")],
            "reset_keys": [],
        },
    )
    assert absent.status_code == 422, absent.text
    current = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=None,
            changes=[wire.ReviewDecisionChange.model_validate(selected)],
            reset_keys=[],
        ),
    )
    assert current.status_code == 200, current.text
    assert current.data.decisions[0].picked_candidate == "Second"


async def _table_ids(client: TestSDK) -> set[UUID]:
    database = get_resources(_app(client)).database
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        tables = await uow.artifacts.list_by_type(WORKSPACE_ID, TABLE_DATA.key)
        return {table.id for table in tables}


def test_receipt_failure_rolls_back_table_and_head_before_publication(
    builtin_sdk: TestSDK, monkeypatch: pytest.MonkeyPatch
) -> None:
    from grafy_api.features.reviews import router
    from grafy_client.errors import ServerError
    from grafy_persistence.adapters.repositories.collaboration import (
        SqlCollaborationRepository,
    )

    project_id, _ = _project_with_review_node(builtin_sdk)
    head_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert head_response.status_code == 200, head_response.text
    head = head_response.data
    before = _portal(builtin_sdk).call(_table_ids, builtin_sdk)
    published = False

    async def fail_receipt(self: SqlCollaborationRepository, receipt: object) -> None:
        raise RuntimeError("receipt failure")

    async def record_publication(*args: object, **kwargs: object) -> None:
        nonlocal published
        published = True

    monkeypatch.setattr(SqlCollaborationRepository, "add_receipt", fail_receipt)
    monkeypatch.setattr(router, "_publish_write", record_publication)
    with pytest.raises(ServerError, match="Internal server error"):
        _ = builtin_sdk.reviews.propose_review_decisions(
            workspace_id=WORKSPACE_ID,
            project_id=project_id,
            graph_id="main",
            node_id=REVIEW_NODE,
            body=wire.ProposeReviewDecisionsRequest.model_validate(
                {"proposals": [{"record_key": "a"}]}
            ),
        )

    assert not published

    remaining_tables = _portal(builtin_sdk).call(_table_ids, builtin_sdk)
    unchanged_head_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert unchanged_head_response.status_code == 200, unchanged_head_response.text
    unchanged_head = unchanged_head_response.data

    assert remaining_tables == before
    assert unchanged_head == head


def test_proposal_retries_against_the_new_items_and_policy(
    builtin_sdk: TestSDK, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    initial = (
        builtin_sdk.reviews.list_review_decisions(**target)
        .data.evidence_hashes["a"]
        .item
    )
    replacement_response = builtin_sdk.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest.model_validate(
            {
                "artifact_type": TABLE_DATA.key.id,
                "schema_version": TABLE_DATA.key.schema_version,
                "payload": {
                    "columns": ITEMS_COLUMNS,
                    "rows": [dict(ITEMS_ROWS[0], longitude=9.0)],
                },
                "title": "A table",
            }
        ),
    )
    assert replacement_response.status_code == 201, replacement_response.text
    replacement = replacement_response.data.artifact_id
    head_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert head_response.status_code == 200, head_response.text
    head = head_response.data
    origin = _graph(head).origins[0]
    collaboration = get_resources(_app(builtin_sdk)).collaboration
    submit = collaboration.submit_commands
    attempts = 0

    async def move_inputs_on_first_attempt(**kwargs: Any):
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            await submit(
                actor=browser_actor_override(),
                workspace_id=WORKSPACE_ID,
                project_id=project_id,
                command_id=uuid4(),
                observed_sequence=head.collaboration_sequence,
                observed_room_epoch=head.room_epoch,
                commands=[
                    InGraphCommand(
                        graph_id="main",
                        command=UpdateOriginCommand(
                            expected_origin=origin,
                            origin=origin.model_copy(
                                update={
                                    "value": ArtifactRef.from_key(
                                        artifact_id=replacement, key=TABLE_DATA.key
                                    )
                                }
                            ),
                        ),
                    ),
                    InGraphCommand(
                        graph_id="main",
                        command=UpdateNodeConfigurationCommand(
                            node_id=REVIEW_NODE,
                            field="ignored_item_columns",
                            value=["name"],
                        ),
                    ),
                ],
            )
        return await submit(**kwargs)

    before = _portal(builtin_sdk).call(_table_ids, builtin_sdk)
    monkeypatch.setattr(collaboration, "submit_commands", move_inputs_on_first_attempt)
    proposal = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest.model_validate(
            {"proposals": [{"record_key": "a"}]}
        ),
    )
    assert proposal.status_code == 200, proposal.text
    assert attempts == 2

    stored_tables = _portal(builtin_sdk).call(_table_ids, builtin_sdk)

    assert stored_tables - before == {proposal.data.decisions_artifact_id}
    current = builtin_sdk.reviews.list_review_decisions(**target).data
    assert current.items_artifact_id == replacement
    expected = current.evidence_hashes["a"].item
    assert expected != initial
    assert current.decisions[0].based_on_hash == expected


def test_changed_policy_requires_review_and_refuses_ignored_overrides(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    saved = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=None,
            changes=[
                wire.ReviewDecisionChange(
                    record_key="a",
                    decision_status="approved",
                    based_on_hash=ITEM_HASHES["a"],
                )
            ],
            reset_keys=[],
        ),
    )
    assert saved.status_code == 200
    base = saved.data.decisions_artifact_id
    _submit(
        builtin_sdk,
        project_id,
        [
            InGraphCommand(
                graph_id="main",
                command=UpdateNodeConfigurationCommand(
                    node_id=REVIEW_NODE,
                    field="ignored_item_columns",
                    value=["Name"],
                ),
            )
        ],
    )
    current = builtin_sdk.reviews.list_review_decisions(**target).data
    assert current.decisions[0].needs_review
    digest = current.evidence_hashes["a"].item

    stale_update = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": str(base),
            "changes": [
                {
                    "record_key": "a",
                    "decision_status": "approved",
                    "based_on_hash": ITEM_HASHES["a"],
                }
            ],
            "reset_keys": [],
        },
    )

    assert stale_update.status_code == 409
    noted = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=base,
            changes=[
                wire.ReviewDecisionChange(
                    record_key="a",
                    decision_status="approved",
                    based_on_hash=digest,
                    decision_note="Still pending",
                )
            ],
            reset_keys=[],
        ),
    )
    assert noted.status_code == 200
    assert noted.data.decisions[0].based_on_hash == ITEM_HASHES["a"]
    assert noted.data.decisions[0].needs_review
    invalid = {
        "record_key": "a",
        "decision_status": "approved",
        "based_on_hash": digest,
        "field_overrides": {"name": "New"},
    }
    rejected = builtin_sdk.raw.post(
        f"{_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": str(noted.data.decisions_artifact_id),
            "changes": [invalid],
            "reset_keys": [],
        },
    )
    assert rejected.status_code == 422


def test_proposals_use_the_selected_related_candidate_and_verify_read_hash(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    candidate_id = "related:" + "x" * 247
    columns = [
        *ITEMS_COLUMNS,
        {"id": "candidate_id", "title": "Candidate", "value_type": "text"},
    ]
    row = dict(ITEMS_ROWS[0], candidate_id=candidate_id)
    table_response = builtin_sdk.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest.model_validate(
            {
                "artifact_type": TABLE_DATA.key.id,
                "schema_version": TABLE_DATA.key.schema_version,
                "payload": {"columns": columns, "rows": [row]},
                "title": "A table",
            }
        ),
    )
    assert table_response.status_code == 201, table_response.text
    table = table_response.data.artifact_id
    _set_table_origin(builtin_sdk, project_id, table, port="candidates")
    hashes = builtin_sdk.reviews.list_review_decisions(**target).data.evidence_hashes[
        "a"
    ]
    pick = {
        "record_key": "a",
        "picked_candidate_source": "related",
        "picked_candidate": candidate_id,
    }
    rejected = builtin_sdk.raw.post(
        f"{_base(project_id)}/proposals",
        json={"proposals": [dict(pick, based_on_hash=hashes.item)]},
    )
    assert rejected.status_code == 409
    accepted = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest.model_validate({"proposals": [pick]}),
    )
    assert accepted.status_code == 200
    record = builtin_sdk.reviews.list_review_decisions(**target).data.decisions[0]
    assert record.based_on_hash == hashes.related[candidate_id]
    assert record.picked_candidate == candidate_id
    assert record.picked_candidate_source == "related"
