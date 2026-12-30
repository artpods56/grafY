from uuid import UUID

import pytest
from grafy_api.features.reviews._engine import inputs
from grafy_client.errors import error_body
from grafy_core.artifacts import ArtifactObject
from grafy_core.contracts.table import Table
from grafy_core.domain.collaboration import AddEdgeCommand, RemoveEdgesCommand
from grafy_core.domain.graph_documents import CanvasEdge
from grafy_core.ports.storage import FileStoragePort
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import WORKSPACE_ID

from apps.api.tests.features.reviews.integration.review_support import (
    ITEM_HASHES,
    REVIEW_NODE,
    add_review_node,
    base,
    human_decisions_artifact,
    project_with_review_node,
    set_table_origin,
    submit,
)


@pytest.fixture
def waiting_project(builtin_sdk: TestSDK) -> UUID:
    project_id, items = project_with_review_node(builtin_sdk)
    add_review_node(builtin_sdk, project_id, node_id="source", items_artifact_id=items)
    edge = CanvasEdge(
        id="matches",
        from_node="source",
        from_port="resolved",
        to_node=REVIEW_NODE,
        to_port="candidates",
    )
    submit(builtin_sdk, project_id, [AddEdgeCommand(edge=edge)])
    return project_id


def test_queue_resumes_without_candidates_after_unwiring(
    builtin_sdk: TestSDK, waiting_project: UUID
) -> None:
    project_id = waiting_project

    result = builtin_sdk.reviews.list_review_decisions(
        workspace_id=WORKSPACE_ID, project_id=project_id, node_id=REVIEW_NODE
    )

    assert result.status_code == 200
    assert result.data.waiting_for == "candidates"
    assert result.data.items_artifact_id is not None
    assert result.data.candidates_artifact_id is None
    assert result.data.evidence_hashes == {}
    assert result.data.item_keys == []

    submit(builtin_sdk, project_id, [RemoveEdgesCommand(edge_ids=("matches",))])
    resumed = builtin_sdk.reviews.list_review_decisions(
        workspace_id=WORKSPACE_ID, project_id=project_id, node_id=REVIEW_NODE
    )

    assert resumed.data.waiting_for is None
    assert resumed.data.counts.pending == 3
    assert resumed.data.evidence_hashes["a"].item == ITEM_HASHES["a"]


@pytest.mark.parametrize(
    ("route", "body"),
    [
        (
            "decisions",
            {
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
        ),
        ("proposals", {"proposals": [{"record_key": "a"}]}),
        ("decisions/handback", {"record_key": "a", "note": "Check the match"}),
    ],
)
def test_missing_candidates_block_new_decisions(
    builtin_sdk: TestSDK, waiting_project: UUID, route: str, body: dict[str, object]
) -> None:
    project_id = waiting_project

    result = builtin_sdk.raw.post(f"{base(project_id)}/{route}", json=body)
    queue = builtin_sdk.reviews.list_review_decisions(
        workspace_id=WORKSPACE_ID, project_id=project_id, node_id=REVIEW_NODE
    )

    assert result.status_code == 409
    assert error_body(result).detail == "Waiting for the candidates input"
    assert queue.data.decisions_artifact_id is None


def test_missing_candidate_file_remains_a_conflict(
    builtin_sdk: TestSDK, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk)
    candidates_id = human_decisions_artifact(builtin_sdk, [])
    set_table_origin(builtin_sdk, project_id, candidates_id, port="candidates")
    load = inputs.load_table_artifact

    async def missing_file(artifact: ArtifactObject, storage: FileStoragePort) -> Table:
        if artifact.id == candidates_id:
            raise FileNotFoundError("missing manifest")
        return await load(artifact, storage)

    monkeypatch.setattr(inputs, "load_table_artifact", missing_file)

    response = builtin_sdk.raw.get(f"{base(project_id)}/decisions")

    assert response.status_code == 409
    assert error_body(response).detail == "Cannot read the current candidates table"


def test_items_edge_without_a_result_also_reports_what_is_missing(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk, with_items=False)
    add_review_node(builtin_sdk, project_id, node_id="source")
    edge = CanvasEdge(
        id="records",
        from_node="source",
        from_port="resolved",
        to_node=REVIEW_NODE,
        to_port="items",
    )
    submit(builtin_sdk, project_id, [AddEdgeCommand(edge=edge)])

    result = builtin_sdk.reviews.list_review_decisions(
        workspace_id=WORKSPACE_ID, project_id=project_id, node_id=REVIEW_NODE
    )

    assert result.data.waiting_for == "items"
    assert result.data.evidence_hashes == {}
