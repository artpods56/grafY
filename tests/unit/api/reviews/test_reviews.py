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

import asyncio
from collections.abc import Iterator, Sequence
from pathlib import Path
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import SecretStr

from grafy_api.app_state import get_resources
from grafy_api.project_contracts import (
    CreateProjectRequest,
    SubmitProjectCommandRequest,
)
from grafy_api.v1.routes.auth.dependencies import workspace_actor
from grafy_api.reviews.models import ProposalEvidence
from grafy_api.reviews.service import compute_row_snapshot_hash, view_version
from grafy_api.services.composition import build_workbench_components
from grafy_api.settings import Settings
from grafy_core.artifacts import ArtifactRef
from grafy_core.domain.collaboration import (
    AddNodeCommand,
    AddOriginCommand,
    InGraphCommand,
    ProjectCommand,
    ReplacePresentationCommand,
    UpdateOriginCommand,
)
from grafy_core.domain.graph_documents import (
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
from grafy_core.node_context import NodeExecutionContext
from grafy_core.table_contracts import TABLE_DATA, Table
from grafy_persistence.database import create_database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import AppConfig
from grafy_workbench.table.decisions import (
    ApplyTableDecisionsConfig,
    ApplyTableDecisionsInput,
    ApplyTableDecisionsNode,
)

from tests.support.clients import GrafyApi
from tests.support.identity import (
    TEST_USER_ID,
    WORKSPACE_ID,
    browser_actor_override,
    create_schema,
)
from tests.support.system_plugins import build_selected_system_plugin_deployment
from tests.support.workbench import workbench_dependency_overrides
from tests.testkit import client_with_overrides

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

# The ten fixed columns the web client writes; the API adds evidence and
# inspection_context on top when an agent proposes.
HUMAN_DECISION_COLUMNS: list[dict[str, str]] = [
    {"id": "record_key", "title": "Record key", "value_type": "text"},
    {"id": "decision_status", "title": "Decision status", "value_type": "text"},
    {"id": "picked_candidate", "title": "Picked candidate", "value_type": "text"},
    {"id": "decision_lon", "title": "Decision longitude", "value_type": "number"},
    {"id": "decision_lat", "title": "Decision latitude", "value_type": "number"},
    {"id": "decision_note", "title": "Decision note", "value_type": "text"},
    {"id": "field_overrides", "title": "Field overrides", "value_type": "json"},
    {"id": "based_on_hash", "title": "Based on hash", "value_type": "text"},
    {"id": "decided_by", "title": "Decided by", "value_type": "text"},
    {"id": "decided_at", "title": "Decided at", "value_type": "text"},
]


@pytest.fixture
def client(tmp_path: Path) -> Iterator[TestClient]:
    database_url = f"sqlite+aiosqlite:///{tmp_path / 'api.sqlite3'}"
    asyncio.run(create_schema(database_url))
    deployment = build_selected_system_plugin_deployment()
    components = build_workbench_components(
        plugin_registry=deployment.registry,
        workspace=tmp_path / "workbench",
        unit_of_work=SqlAlchemyUnitOfWork(create_database(database_url).sessions),
    )
    with client_with_overrides(
        settings=Settings(
            app=AppConfig(
                workspace=tmp_path / "workbench",
                database_url=SecretStr(database_url),
            )
        ),
        overrides=workbench_dependency_overrides(components),
    ) as test_client:
        yield test_client


# --- helpers -----------------------------------------------------------------


def _app(client: TestClient) -> FastAPI:
    return cast("FastAPI", client.app)


def _portal(client: TestClient):
    portal = client.portal
    assert portal is not None
    return portal


def _projects(client: TestClient):
    return GrafyApi(client).workspace(WORKSPACE_ID).projects


def _base(project_id: UUID, node_id: str = REVIEW_NODE) -> str:
    return (
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{project_id}"
        f"/graphs/main/reviews/{node_id}"
    )


def _create_project(client: TestClient) -> UUID:
    return _projects(client).create_ok(CreateProjectRequest(name="Field notes")).id


def _submit(
    client: TestClient, project_id: UUID, commands: Sequence[ProjectCommand]
) -> None:
    head = _projects(client).get_head_ok(project_id)
    _projects(client).submit_commands_ok(
        project_id,
        SubmitProjectCommandRequest(
            command_id=uuid4(),
            room_epoch=head.room_epoch,
            observed_sequence=head.collaboration_sequence,
            commands=tuple(commands),
        ),
    )


def _create_table(
    client: TestClient, columns: list[dict[str, str]], rows: list[dict[str, Any]]
) -> UUID:
    response = client.post(
        f"/v1/workspaces/{WORKSPACE_ID}/artifacts",
        json={
            "artifact_type": TABLE_DATA.key.id,
            "schema_version": TABLE_DATA.key.schema_version,
            "payload": {"columns": columns, "rows": rows},
            "title": "A table",
        },
    )
    assert response.status_code == 201, response.text
    return UUID(response.json()["artifact_id"])


def _ref(artifact_id: UUID) -> ArtifactRef:
    return ArtifactRef.from_key(artifact_id=artifact_id, key=TABLE_DATA.key)


def _add_review_node(
    client: TestClient,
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
                        value=_ref(items_artifact_id),
                        source_card_ids=None,
                    )
                ),
            )
        )
    _submit(client, project_id, commands)


def _set_table_origin(
    client: TestClient,
    project_id: UUID,
    artifact_id: UUID,
    node_id: str = REVIEW_NODE,
    *,
    port: str = "decisions",
) -> None:
    head = _projects(client).get_head_ok(project_id)
    graph = head.document.get_graph("main")
    existing = next(
        (
            origin
            for origin in graph.document.origins
            if origin.to_node == node_id and origin.to_port == port
        ),
        None,
    )
    ref = _ref(artifact_id)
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


def _human_decisions_artifact(client: TestClient, rows: list[dict[str, Any]]) -> UUID:
    normalized = [
        {column["id"]: None for column in HUMAN_DECISION_COLUMNS} | row for row in rows
    ]
    return _create_table(client, HUMAN_DECISION_COLUMNS, normalized)


def _add_view(client: TestClient, project_id: UUID) -> GraphPresentationView:
    head = _projects(client).get_head_ok(project_id)
    graph = head.document.get_graph("main")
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
        {**graph.document.presentation.model_dump(), "views": [view.model_dump()]}
    )
    _submit(
        client,
        project_id,
        [InGraphCommand(graph_id="main", command=ReplacePresentationCommand(presentation=presentation))],
    )
    return view


def _get_decisions(
    client: TestClient,
    project_id: UUID,
    *,
    status: str | None = None,
    record_key: str | None = None,
):
    params: dict[str, str] = {}
    if status is not None:
        params["status"] = status
    if record_key is not None:
        params["record_key"] = record_key
    return client.get(f"{_base(project_id)}/decisions", params=params or None)


def _propose(client: TestClient, project_id: UUID, payload: dict[str, object]):
    return client.post(f"{_base(project_id)}/proposals", json=payload)


def _handback(client: TestClient, project_id: UUID, record_key: str, note: str):
    return client.post(
        f"{_base(project_id)}/decisions/handback",
        json={"record_key": record_key, "note": note},
    )


def _use_pat(
    client: TestClient,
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


def _use_browser(client: TestClient) -> None:
    _app(client).dependency_overrides[workspace_actor] = browser_actor_override


def _load_table(client: TestClient, artifact_id: UUID) -> Table:
    async def load() -> Table:
        tables = get_resources(_app(client)).workbench.artifact_tables
        artifact = await tables.get(WORKSPACE_ID, artifact_id)
        assert artifact is not None
        page = await tables.load_table_page(artifact, offset=0, limit=10_000)
        return Table(columns=page.columns, rows=page.rows)

    return _portal(client).call(load)


def _run_node(client: TestClient, items: Table, decisions: Table | None):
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


def _setup_project(client: TestClient, *, with_items: bool = True) -> tuple[UUID, UUID | None]:
    project_id = _create_project(client)
    items_artifact_id = (
        _create_table(client, ITEMS_COLUMNS, ITEMS_ROWS) if with_items else None
    )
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


def test_list_decisions_on_a_fresh_node_is_an_empty_queue(client: TestClient) -> None:
    project_id, _ = _setup_project(client)

    response = _get_decisions(client, project_id)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["project_id"] == str(project_id)
    assert body["graph_id"] == "main"
    assert body["node_id"] == REVIEW_NODE
    assert body["decisions_artifact_id"] is None
    assert body["counts"] == {
        "pending": 3,
        "proposed": 0,
        "handback": 0,
        "verified": 0,
        "rejected": 0,
        "total": 3,
    }
    assert body["decisions"] == []


def test_list_decisions_falls_back_to_the_decisions_rows_without_items(
    client: TestClient,
) -> None:
    project_id, _ = _setup_project(client, with_items=False)
    proposals = _propose(
        client,
        project_id,
        {"proposals": [{"record_key": "x"}, {"record_key": "y"}]},
    )
    assert proposals.status_code == 200, proposals.text

    body = _get_decisions(client, project_id).json()

    assert body["counts"]["total"] == 2
    assert body["counts"]["proposed"] == 2
    assert body["counts"]["pending"] == 0
    assert [record["record_key"] for record in body["decisions"]] == ["x", "y"]


# --- proposals -----------------------------------------------------------------


def test_batch_proposals_round_trip_evidence_and_hashes(client: TestClient) -> None:
    project_id, items_artifact_id = _setup_project(client)

    proposals = _propose(
        client,
        project_id,
        {
            "proposals": [
                {
                    "record_key": "a",
                    "lon": 11.0,
                    "lat": 12.0,
                    "note": "matches the ledger",
                    "picked_candidate": "geonames",
                    "field_overrides": {"name": "Alpha (ledger)"},
                    "evidence": _EVIDENCE,
                },
                {"record_key": "b"},
            ]
        },
    )

    assert proposals.status_code == 200, proposals.text
    body = proposals.json()
    assert body["proposed_keys"] == ["a", "b"]
    assert len(body["content_hash"]) == 64
    assert body["counts"] == {
        "pending": 1,
        "proposed": 2,
        "handback": 0,
        "verified": 0,
        "rejected": 0,
        "total": 3,
    }

    listed = _get_decisions(client, project_id).json()
    assert listed["decisions_artifact_id"] == body["decisions_artifact_id"]
    by_key = {record["record_key"]: record for record in listed["decisions"]}
    assert set(by_key) == {"a", "b"}
    record_a = by_key["a"]
    assert record_a["decision_status"] == "proposed"
    assert record_a["decision_lon"] == 11.0
    assert record_a["decision_lat"] == 12.0
    assert record_a["decision_note"] == "matches the ledger"
    assert record_a["picked_candidate"] == "geonames"
    assert record_a["field_overrides"] == {"name": "Alpha (ledger)"}
    assert record_a["evidence"] == ProposalEvidence.model_validate(
        _EVIDENCE
    ).model_dump(mode="json")
    assert record_a["decided_by"] == "Owner"
    assert record_a["decided_at"]
    # based_on_hash was computed from the wired items table, exactly like the web.
    items_table = _load_table(client, items_artifact_id)  # type: ignore[arg-type]
    row_a = next(row for row in items_table.rows if row["seat_id"] == "a")
    assert record_a["based_on_hash"] == compute_row_snapshot_hash([row_a])
    assert by_key["b"]["based_on_hash"] == compute_row_snapshot_hash(
        [row for row in items_table.rows if row["seat_id"] == "b"]
    )

    # Filters: the counts always describe the full queue, decisions are filtered.
    filtered = _get_decisions(client, project_id, status="proposed").json()
    assert [record["record_key"] for record in filtered["decisions"]] == ["a", "b"]
    assert filtered["counts"]["proposed"] == 2
    assert _get_decisions(client, project_id, status="verified").json()["decisions"] == []
    one = _get_decisions(client, project_id, record_key="a").json()
    assert [record["record_key"] for record in one["decisions"]] == ["a"]


def test_proposals_accept_a_batch_of_fifty(client: TestClient) -> None:
    project_id, _ = _setup_project(client)

    proposals = _propose(
        client,
        project_id,
        {"proposals": [{"record_key": f"r-{index:02d}"} for index in range(50)]},
    )

    assert proposals.status_code == 200, proposals.text
    assert len(proposals.json()["proposed_keys"]) == 50
    listed = _get_decisions(client, project_id).json()
    assert len(listed["decisions"]) == 50
    # The queue itself is the wired items table: the 50 new keys are recorded
    # but the three item keys stay pending.
    assert listed["counts"]["total"] == 3
    assert listed["counts"]["pending"] == 3
    assert listed["counts"]["proposed"] == 0


def test_duplicate_record_keys_in_one_batch_are_refused(client: TestClient) -> None:
    project_id, _ = _setup_project(client)

    response = _propose(
        client,
        project_id,
        {"proposals": [{"record_key": "a"}, {"record_key": "a"}]},
    )

    assert response.status_code == 422, response.text
    assert _get_decisions(client, project_id).json()["decisions"] == []


def test_reproposing_over_a_proposed_or_handback_row_is_allowed(
    client: TestClient,
) -> None:
    project_id, _ = _setup_project(client)
    first = _propose(
        client,
        project_id,
        {
            "proposals": [
                {
                    "record_key": "a",
                    "evidence": {"summary": "first pass", "confidence": 0.5},
                }
            ]
        },
    )
    assert first.status_code == 200, first.text

    handed = _handback(client, project_id, "a", "look again")
    assert handed.status_code == 200, handed.text
    assert handed.json()["decision"]["decision_status"] == "handback"
    assert handed.json()["decision"]["decision_note"] == "look again"
    # The handback preserved the proposal's evidence.
    assert handed.json()["decision"]["evidence"]["summary"] == "first pass"

    listed = _get_decisions(client, project_id, status="handback").json()
    assert [record["record_key"] for record in listed["decisions"]] == ["a"]
    assert listed["counts"]["handback"] == 1
    assert listed["counts"]["proposed"] == 0

    # The agent re-proposes cleanly on top of the handback.
    again = _propose(
        client,
        project_id,
        {
            "proposals": [
                {
                    "record_key": "a",
                    "evidence": {"summary": "second pass", "confidence": 0.8},
                }
            ]
        },
    )
    assert again.status_code == 200, again.text
    record = _get_decisions(client, project_id, record_key="a").json()["decisions"][0]
    assert record["decision_status"] == "proposed"
    assert record["evidence"]["summary"] == "second pass"
    assert record["evidence"]["confidence"] == 0.8


# --- the human authority guard -------------------------------------------------


@pytest.mark.parametrize(
    "human_status", ["approved", "picked", "manual_pin", "edited", "rejected"]
)
def test_proposing_over_a_human_decision_is_a_409_and_changes_nothing(
    client: TestClient, human_status: str
) -> None:
    project_id, _ = _setup_project(client)
    human = _human_decisions_artifact(
        client,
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
    _set_table_origin(client, project_id, human)
    before = _get_decisions(client, project_id).json()

    response = _propose(
        client,
        project_id,
        {"proposals": [{"record_key": "a", "note": "agent disagrees"}]},
    )

    assert response.status_code == 409, response.text
    assert "already has a human decision" in response.json()["detail"]
    assert "hand it back" in response.json()["detail"]
    after = _get_decisions(client, project_id).json()
    assert after == before


def test_handback_then_repropose_unlocks_the_record(client: TestClient) -> None:
    project_id, _ = _setup_project(client)
    human = _human_decisions_artifact(
        client,
        [
            {
                "record_key": "a",
                "decision_status": "approved",
                "picked_candidate": "geonames",
                "decision_lon": 11.0,
                "decision_lat": 12.0,
                "field_overrides": {"name": "Human name"},
                "based_on_hash": "abc",
                "decided_by": "Owner",
                "decided_at": "2024-01-01T00:00:00+00:00",
            }
        ],
    )
    _set_table_origin(client, project_id, human)
    assert _propose(client, project_id, {"proposals": [{"record_key": "a"}]}).status_code == 409

    # The human hands the record back; everything but status/note/decider is kept.
    handed = _handback(client, project_id, "a", "not sure, re-check")
    assert handed.status_code == 200, handed.text
    decision = handed.json()["decision"]
    assert decision["decision_status"] == "handback"
    assert decision["decision_note"] == "not sure, re-check"
    assert decision["picked_candidate"] == "geonames"
    assert decision["decision_lon"] == 11.0
    assert decision["decision_lat"] == 12.0
    assert decision["field_overrides"] == {"name": "Human name"}
    assert decision["based_on_hash"] == "abc"
    assert decision["decided_by"] == "Owner"

    # Now a proposal over the same key is accepted again.
    reproposed = _propose(
        client, project_id, {"proposals": [{"record_key": "a", "note": "agent again"}]}
    )
    assert reproposed.status_code == 200, reproposed.text
    record = _get_decisions(client, project_id, record_key="a").json()["decisions"][0]
    assert record["decision_status"] == "proposed"
    assert record["decision_note"] == "agent again"


def test_handback_creates_a_row_for_an_unknown_key(client: TestClient) -> None:
    project_id, _ = _setup_project(client)

    response = _handback(client, project_id, "zz", "handed back without a proposal")

    assert response.status_code == 200, response.text
    decision = response.json()["decision"]
    assert decision["record_key"] == "zz"
    assert decision["decision_status"] == "handback"
    listed = _get_decisions(client, project_id, status="handback").json()
    assert [record["record_key"] for record in listed["decisions"]] == ["zz"]


# --- the node proves the boundary ----------------------------------------------


def test_apply_decisions_node_never_applies_proposed_or_handback_rows(
    client: TestClient,
) -> None:
    project_id, items_artifact_id = _setup_project(client)
    _propose(
        client,
        project_id,
        {
            "proposals": [
                {
                    "record_key": "a",
                    "lon": 91.0,
                    "lat": 92.0,
                    "picked_candidate": "geonames",
                    "field_overrides": {"name": "agent edit"},
                    "evidence": _EVIDENCE,
                }
            ]
        },
    )
    # A human decision on c, wired straight in like the web client does.
    human = _human_decisions_artifact(
        client,
        [
            {
                "record_key": "c",
                "decision_status": "approved",
                "based_on_hash": compute_row_snapshot_hash([ITEMS_ROWS[2]]),
                "decision_lon": 51.0,
                "decision_lat": 52.0,
                "field_overrides": {"name": "Human name"},
                "decided_by": "Owner",
                "decided_at": "2024-01-01T00:00:00+00:00",
            }
        ],
    )
    _set_table_origin(client, project_id, human)
    # The human origin replaced the proposals artifact, so re-propose and
    # re-hand back: the wired table then carries proposed + handback + approved.
    _propose(
        client,
        project_id,
        {"proposals": [{"record_key": "a", "note": "still proposed"}]},
    )
    assert _handback(client, project_id, "b", "re-check").status_code == 200
    artifact_id = UUID(_get_decisions(client, project_id).json()["decisions_artifact_id"])

    items = _load_table(client, items_artifact_id)  # type: ignore[arg-type]
    decisions = _load_table(client, artifact_id)
    output = _run_node(client, items, decisions)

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


def test_promoted_rows_apply_once_a_human_verifies_them(client: TestClient) -> None:
    project_id, items_artifact_id = _setup_project(client)
    _propose(client, project_id, {"proposals": [{"record_key": "a", "lon": 91.0}]})
    _handback(client, project_id, "a", "re-check")

    # The human verifies the record; the agent's proposal is replaced by hers.
    human = _human_decisions_artifact(
        client,
        [
            {
                "record_key": "a",
                "decision_status": "edited",
                "based_on_hash": compute_row_snapshot_hash([ITEMS_ROWS[0]]),
                "decision_lon": 21.0,
                "decision_lat": 22.0,
                "field_overrides": {"name": "Verified name"},
                "decided_by": "Owner",
                "decided_at": "2024-06-01T00:00:00+00:00",
            }
        ],
    )
    _set_table_origin(client, project_id, human)
    artifact_id = UUID(_get_decisions(client, project_id).json()["decisions_artifact_id"])

    output = _run_node(client, _load_table(client, items_artifact_id), _load_table(client, artifact_id))  # type: ignore[arg-type]

    resolved = {row["seat_id"]: row for row in output.resolved.rows}
    gold = {row["seat_id"]: row for row in output.decisions.rows}
    assert set(gold) == {"a"}
    assert resolved["a"]["name"] == "Verified name"
    assert resolved["a"]["longitude"] == 21.0
    assert resolved["a"]["decision_status"] == "edited"


# --- inspection context capture -------------------------------------------------


def test_proposal_captures_the_active_view_session(client: TestClient) -> None:
    project_id, _ = _setup_project(client)
    view = _add_view(client, project_id)
    _use_pat(
        client,
        frozenset(
            {
                WorkspaceCapability.VIEW_PROJECT,
                WorkspaceCapability.VIEW_ARTIFACTS,
                WorkspaceCapability.EDIT_PROJECT,
            }
        ),
    )
    opened = client.post(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{project_id}/view-sessions",
        json={"graph_id": "main", "view_id": "view-1"},
    )
    assert opened.status_code == 201, opened.text
    session_id = opened.json()["session_id"]

    response = _propose(
        client,
        project_id,
        {
            "proposals": [{"record_key": "a"}],
            "session_id": session_id,
        },
    )

    assert response.status_code == 200, response.text
    record = _get_decisions(client, project_id, record_key="a").json()["decisions"][0]
    context = record["inspection_context"]
    assert context["graph_id"] == "main"
    assert context["view_id"] == "view-1"
    assert context["view_version"] == view_version(view)
    assert context["view_title"] == "Places"
    assert context["captured_at"]
    assert [pane["pane_id"] for pane in context["panes"]] == ["p"]


def test_explicit_inspection_context_wins_over_session_capture(
    client: TestClient,
) -> None:
    project_id, _ = _setup_project(client)
    _add_view(client, project_id)
    _use_pat(
        client,
        frozenset(
            {
                WorkspaceCapability.VIEW_PROJECT,
                WorkspaceCapability.VIEW_ARTIFACTS,
                WorkspaceCapability.EDIT_PROJECT,
            }
        ),
    )
    opened = client.post(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{project_id}/view-sessions",
        json={"graph_id": "main", "view_id": "view-1"},
    )
    assert opened.status_code == 201, opened.text
    explicit: dict[str, Any] = {
        "graph_id": "main",
        "view_id": "view-other",
        "view_version": "0123456789abcdef",
        "panes": [],
    }

    response = _propose(
        client,
        project_id,
        {
            "proposals": [{"record_key": "a", "inspection_context": explicit}],
            "session_id": opened.json()["session_id"],
        },
    )

    assert response.status_code == 200, response.text
    record = _get_decisions(client, project_id, record_key="a").json()["decisions"][0]
    assert record["inspection_context"]["view_id"] == "view-other"
    assert record["inspection_context"]["view_version"] == "0123456789abcdef"


def test_a_foreign_pat_session_is_not_found(client: TestClient) -> None:
    project_id, _ = _setup_project(client)
    _add_view(client, project_id)
    full = frozenset(
        {
            WorkspaceCapability.VIEW_PROJECT,
            WorkspaceCapability.VIEW_ARTIFACTS,
            WorkspaceCapability.EDIT_PROJECT,
        }
    )
    _use_pat(client, full)
    opened = client.post(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{project_id}/view-sessions",
        json={"graph_id": "main", "view_id": "view-1"},
    )
    assert opened.status_code == 201, opened.text
    session_id = opened.json()["session_id"]

    # Another token of the same user cannot read that session: 404, no hint.
    _use_pat(client, full, token_id=FOREIGN_TOKEN_ID)
    response = _propose(
        client,
        project_id,
        {"proposals": [{"record_key": "a"}], "session_id": session_id},
    )
    assert response.status_code == 404, response.text

    # An unknown session id is a 404 too.
    response = _propose(
        client,
        project_id,
        {"proposals": [{"record_key": "a"}], "session_id": str(uuid4())},
    )
    assert response.status_code == 404, response.text
    assert _get_decisions(client, project_id).json()["decisions"] == []


# --- capabilities and isolation --------------------------------------------------


def test_capability_gating_on_read_and_write(client: TestClient) -> None:
    project_id, _ = _setup_project(client)
    read_caps = frozenset(
        {WorkspaceCapability.VIEW_PROJECT, WorkspaceCapability.VIEW_ARTIFACTS}
    )

    _use_pat(client, read_caps)
    assert _get_decisions(client, project_id).status_code == 200
    refused = _propose(client, project_id, {"proposals": [{"record_key": "a"}]})
    assert refused.status_code == 403, refused.text
    assert _handback(client, project_id, "a", "x").status_code == 403

    _use_pat(client, frozenset({WorkspaceCapability.VIEW_PROJECT, WorkspaceCapability.EDIT_PROJECT}))
    assert _get_decisions(client, project_id).status_code == 403
    assert _propose(client, project_id, {"proposals": [{"record_key": "a"}]}).status_code == 403

    # The full browser role can do both.
    _use_browser(client)
    assert _get_decisions(client, project_id).status_code == 200
    assert _propose(client, project_id, {"proposals": [{"record_key": "a"}]}).status_code == 200


def test_workspace_project_graph_and_node_isolation(client: TestClient) -> None:
    project_id, _ = _setup_project(client)
    other_project = _create_project(client)

    # Another workspace: 404, for a PAT bound elsewhere and for the browser.
    _use_pat(
        client,
        frozenset({WorkspaceCapability.VIEW_PROJECT, WorkspaceCapability.VIEW_ARTIFACTS}),
        workspace_id=OTHER_WORKSPACE,
    )
    response = client.get(
        f"/v1/workspaces/{OTHER_WORKSPACE}/projects/{project_id}"
        f"/graphs/main/reviews/{REVIEW_NODE}/decisions"
    )
    assert response.status_code == 404, response.text
    _use_browser(client)
    response = client.get(
        f"/v1/workspaces/{uuid4()}/projects/{project_id}"
        f"/graphs/main/reviews/{REVIEW_NODE}/decisions"
    )
    assert response.status_code == 404, response.text

    # Unknown project, graph and node.
    assert _get_decisions(client, uuid4()).status_code == 404
    response = client.get(
        f"/v1/workspaces/{WORKSPACE_ID}/projects/{project_id}/graphs/nope/reviews/{REVIEW_NODE}/decisions"
    )
    assert response.status_code == 404, response.text
    assert _get_decisions(client, project_id).status_code == 200  # sanity
    response = client.get(f"{_base(project_id, 'missing')}/decisions")
    assert response.status_code == 404, response.text

    # A node that is not a review step: 422.
    head = _projects(client).get_head_ok(project_id)
    _submit(
        client,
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
    response = client.get(f"{_base(project_id, 'plain')}/decisions")
    assert response.status_code == 422, response.text
    assert "table.apply_decisions" in response.json()["detail"]
    refused = _propose(client, other_project, {"proposals": [{"record_key": "a"}]})
    assert refused.status_code == 404


def test_stale_decisions_are_visible_but_no_longer_verified(client: TestClient) -> None:
    items_rows = [
        *ITEMS_ROWS,
        {"seat_id": "d", "name": "Delta", "longitude": 7.0, "latitude": 8.0},
        {"seat_id": "e", "name": "Epsilon", "longitude": 9.0, "latitude": 10.0},
        {"seat_id": "f", "name": "Foxtrot", "longitude": 11.0, "latitude": 12.0},
        {"seat_id": "g", "name": "Unsaved", "longitude": 13.0, "latitude": 14.0},
    ]
    project_id = _create_project(client)
    items_artifact_id = _create_table(client, ITEMS_COLUMNS, items_rows)
    _add_review_node(client, project_id, items_artifact_id=items_artifact_id)
    rows_by_key = {row["seat_id"]: row for row in items_rows}

    def stale_hash(key: str) -> str:
        return compute_row_snapshot_hash([{**rows_by_key[key], "name": "Changed"}])

    artifact = _human_decisions_artifact(
        client,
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
                "based_on_hash": compute_row_snapshot_hash([rows_by_key["b"]]),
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
    _set_table_origin(client, project_id, artifact)

    listed = _get_decisions(client, project_id).json()

    assert listed["counts"] == {
        "pending": 6,
        "proposed": 0,
        "handback": 0,
        "verified": 1,
        "rejected": 0,
        "total": 7,
    }
    records = {record["record_key"]: record for record in listed["decisions"]}
    assert set(records) == {"a", "b", "c", "d", "e", "f", "gone"}
    assert records["a"]["decision_status"] == "approved"
    assert records["a"]["needs_review"]
    assert records["a"]["based_on_hash"] == stale_hash("a")
    assert records["a"]["decision_note"] == "Preserve this"
    assert records["a"]["field_overrides"] == {"name": "Keep this too"}
    assert records["a"]["decided_by"] == "Owner"
    assert records["a"]["decided_at"] == "2024-06-01T00:00:00+00:00"
    assert not records["b"]["needs_review"]
    for key, status in {
        "c": "rejected",
        "d": "picked",
        "e": "manual_pin",
        "f": "edited",
    }.items():
        assert records[key]["decision_status"] == status
        assert records[key]["needs_review"]
    assert records["gone"]["needs_review"]
    assert records["gone"]["decision_status"] == "approved"
    assert records["gone"]["decision_note"] == "Sheet 336"

    expected_filters: dict[str, set[str]] = {
        "pending": {"a", "c", "d", "e", "f"},
        "verified": {"b"},
        "approved": {"b"},
        "edited": set(),
        "picked": set(),
        "manual_pin": set(),
        "rejected": set(),
    }
    for status, expected_keys in expected_filters.items():
        response = _get_decisions(client, project_id, status=status)
        assert response.status_code == 200, response.text
        filtered = response.json()
        assert {
            record["record_key"] for record in filtered["decisions"]
        } == expected_keys
        assert filtered["counts"] == listed["counts"]

    assert _get_decisions(client, project_id, record_key="g").json()["decisions"] == []
    assert _get_decisions(client, project_id, record_key="gone").json()[
        "decisions"
    ] == [records["gone"]]
    assert listed["decisions_artifact_id"] == str(artifact)


def test_review_checks_the_picked_candidate_on_reads_and_proposal_writes(
    client: TestClient,
) -> None:
    project_id, _ = _setup_project(client)
    candidate = {**ITEMS_ROWS[0], "candidate_id": "c1", "longitude": 30.25}
    columns = [
        *ITEMS_COLUMNS,
        {"id": "candidate_id", "title": "Candidate", "value_type": "text"},
    ]
    snapshot = "related:" + compute_row_snapshot_hash([ITEMS_ROWS[0], candidate])
    saved = _human_decisions_artifact(
        client,
        [
            {
                "record_key": "a",
                "picked_candidate": "related:c1",
                "decision_status": "picked",
                "based_on_hash": snapshot,
                "decision_note": "Sheet 336",
            }
        ],
    )
    _set_table_origin(client, project_id, saved)
    original = _create_table(client, columns, [candidate])
    _set_table_origin(client, project_id, original, port="candidates")
    current = _get_decisions(client, project_id, status="verified").json()
    assert current["counts"]["verified"] == 1
    assert not current["decisions"][0]["needs_review"]

    replaced = _create_table(client, columns, [{**candidate, "longitude": 32.75}])
    _set_table_origin(client, project_id, replaced, port="candidates")
    stale = _get_decisions(client, project_id, status="pending").json()
    assert stale["counts"]["verified"] == 0
    assert stale["decisions_artifact_id"] == str(saved)
    assert stale["decisions"][0]["needs_review"]
    assert (
        _propose(client, project_id, {"proposals": [{"record_key": "a"}]}).status_code
        == 409
    )
    accepted = _propose(client, project_id, {"proposals": [{"record_key": "b"}]})
    assert accepted.status_code == 200
    assert accepted.json()["counts"]["verified"] == 0
    reread = _get_decisions(client, project_id, record_key="a").json()
    assert reread["decisions"] == stale["decisions"]
    assert reread["decisions"][0]["based_on_hash"] == snapshot

    _set_table_origin(client, project_id, original, port="candidates")
    restored = _get_decisions(client, project_id, status="verified").json()
    assert restored["decisions"] == current["decisions"]
