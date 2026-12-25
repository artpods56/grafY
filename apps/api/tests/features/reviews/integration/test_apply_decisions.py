from uuid import UUID

from grafy_client import wire
from grafy_core.contracts.table import TABLE_DATA, Table, TableValue
from grafy_core.nodes.context import NodeExecutionContext
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import WORKSPACE_ID
from grafy_workbench.table.decisions import (
    ApplyTableDecisionsConfig,
    ApplyTableDecisionsInput,
    ApplyTableDecisionsNode,
    ApplyTableDecisionsOutput,
)

from apps.api.tests.features.reviews.integration.review_support import (
    EVIDENCE,
    ITEM_HASHES,
    REVIEW_NODE,
    ReviewTarget,
    load_table,
    portal,
    project_with_review_node,
    run_node,
    set_table_origin,
)


def test_apply_decisions_node_never_applies_proposed_or_handback_rows(
    builtin_sdk: TestSDK,
) -> None:
    project_id, items_artifact_id = project_with_review_node(builtin_sdk)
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
                        "evidence": EVIDENCE,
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

    items = load_table(builtin_sdk, items_artifact_id)
    decisions = load_table(builtin_sdk, artifact_id)
    output = run_node(builtin_sdk, items, decisions)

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
    project_id, items_artifact_id = project_with_review_node(builtin_sdk)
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
            {"proposals": [{"record_key": "a", "lon": 91.0, "lat": 82.0}]}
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

    output = run_node(
        builtin_sdk,
        load_table(builtin_sdk, items_artifact_id),
        load_table(builtin_sdk, artifact_id),
    )

    resolved = {row["seat_id"]: row for row in output.resolved.rows}
    gold = {row["seat_id"]: row for row in output.decisions.rows}
    assert set(gold) == {"a"}
    assert resolved["a"]["name"] == "Verified name"
    assert resolved["a"]["longitude"] == 21.0
    assert resolved["a"]["decision_status"] == "edited"


def _wire_table(
    client: TestSDK,
    project_id: UUID,
    *,
    port: str,
    column_types: dict[str, str],
    row: dict[str, TableValue],
) -> UUID:
    response = client.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest.model_validate(
            {
                "artifact_type": TABLE_DATA.key.id,
                "schema_version": TABLE_DATA.key.schema_version,
                "payload": {
                    "columns": [
                        {"id": column, "title": column, "value_type": value_type}
                        for column, value_type in column_types.items()
                    ],
                    "rows": [row],
                },
                "title": "A table",
            }
        ),
    )
    assert response.status_code == 201, response.text
    set_table_origin(client, project_id, response.data.artifact_id, port=port)
    return response.data.artifact_id


def _run_with_candidates(
    client: TestSDK, items: Table, candidates: Table, decisions: Table
) -> ApplyTableDecisionsOutput:
    async def run() -> ApplyTableDecisionsOutput:
        return await ApplyTableDecisionsNode().run(
            NodeExecutionContext(workspace_id=WORKSPACE_ID),
            ApplyTableDecisionsConfig(
                key_column="seat_id", lon_column="longitude", lat_column="latitude"
            ),
            ApplyTableDecisionsInput(
                items=items, candidates=candidates, decisions=decisions
            ),
        )

    return portal(client).call(run)


def test_cell_edit_after_a_related_pick_applies_the_typed_cells(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk, with_items=False)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    columns = {
        "seat_id": "text",
        "name": "text",
        "longitude": "decimal",
        "latitude": "decimal",
    }
    items_id = _wire_table(
        builtin_sdk,
        project_id,
        port="items",
        column_types=columns,
        row={"seat_id": "a", "name": "Alpha", "longitude": "1", "latitude": "2"},
    )
    candidates_id = _wire_table(
        builtin_sdk,
        project_id,
        port="candidates",
        column_types={**columns, "candidate_id": "text"},
        row={
            "seat_id": "a",
            "name": "Found",
            "longitude": "31",
            "latitude": "55",
            "candidate_id": "c1",
        },
    )
    queue = builtin_sdk.reviews.list_review_decisions(**target).data

    saved = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=None,
            changes=[
                wire.ReviewDecisionChange(
                    record_key="a",
                    decision_status="picked",
                    based_on_hash=queue.evidence_hashes["a"].related["c1"],
                    picked_candidate="c1",
                    picked_candidate_source="related",
                    decision_lon=None,
                    decision_lat=None,
                    field_overrides={"longitude": "30.50", "latitude": "54.25"},
                )
            ],
            reset_keys=[],
        ),
    )
    assert saved.status_code == 200, saved.text
    output = _run_with_candidates(
        builtin_sdk,
        load_table(builtin_sdk, items_id),
        load_table(builtin_sdk, candidates_id),
        load_table(builtin_sdk, saved.data.decisions_artifact_id),
    )

    [row] = output.decisions.rows
    assert row["name"] == "Found"
    assert (row["longitude"], row["latitude"]) == ("30.50", "54.25")


def test_map_drag_applies_integer_and_decimal_coordinates(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk, with_items=False)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    items_id = _wire_table(
        builtin_sdk,
        project_id,
        port="items",
        column_types={
            "seat_id": "text",
            "longitude": "integer",
            "latitude": "decimal",
        },
        row={"seat_id": "a", "longitude": 1, "latitude": "2.00"},
    )
    queue = builtin_sdk.reviews.list_review_decisions(**target).data

    saved = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=None,
            changes=[
                wire.ReviewDecisionChange(
                    record_key="a",
                    decision_status="manual_pin",
                    based_on_hash=queue.evidence_hashes["a"].item,
                    decision_lon=30.0,
                    decision_lat=54.25,
                )
            ],
            reset_keys=[],
        ),
    )
    assert saved.status_code == 200, saved.text
    output = run_node(
        builtin_sdk,
        load_table(builtin_sdk, items_id),
        load_table(builtin_sdk, saved.data.decisions_artifact_id),
    )

    [row] = output.decisions.rows
    assert (row["longitude"], row["latitude"]) == (30, "54.25")
    assert type(row["longitude"]) is int
    assert type(row["latitude"]) is str


def test_partial_related_candidate_leaves_the_missing_coordinate_empty(
    builtin_sdk: TestSDK,
) -> None:
    project_id, items_id = project_with_review_node(builtin_sdk)
    assert items_id is not None
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    candidates_id = _wire_table(
        builtin_sdk,
        project_id,
        port="candidates",
        column_types={
            "seat_id": "text",
            "longitude": "number",
            "candidate_id": "text",
        },
        row={"seat_id": "a", "longitude": 30.25, "candidate_id": "c1"},
    )
    queue = builtin_sdk.reviews.list_review_decisions(**target).data

    saved = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=None,
            changes=[
                wire.ReviewDecisionChange(
                    record_key="a",
                    decision_status="picked",
                    based_on_hash=queue.evidence_hashes["a"].related["c1"],
                    picked_candidate="c1",
                    picked_candidate_source="related",
                    decision_lon=None,
                    decision_lat=None,
                )
            ],
            reset_keys=[],
        ),
    )
    assert saved.status_code == 200, saved.text
    output = _run_with_candidates(
        builtin_sdk,
        load_table(builtin_sdk, items_id),
        load_table(builtin_sdk, candidates_id),
        load_table(builtin_sdk, saved.data.decisions_artifact_id),
    )

    [row] = output.decisions.rows
    assert row["longitude"] == 30.25
    assert row["latitude"] is None


def test_approved_related_pick_applies_text_coordinates_as_numbers(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk, with_items=False)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    items_id = _wire_table(
        builtin_sdk,
        project_id,
        port="items",
        column_types={"seat_id": "text", "longitude": "number", "latitude": "integer"},
        row={"seat_id": "a", "longitude": 1.0, "latitude": 2},
    )
    candidates_id = _wire_table(
        builtin_sdk,
        project_id,
        port="candidates",
        column_types={
            "seat_id": "text",
            "longitude": "decimal",
            "latitude": "text",
            "candidate_id": "text",
        },
        row={"seat_id": "a", "longitude": "5.1", "latitude": "5", "candidate_id": "c1"},
    )
    proposal = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest.model_validate(
            {
                "proposals": [
                    {
                        "record_key": "a",
                        "picked_candidate": "c1",
                        "picked_candidate_source": "related",
                    }
                ]
            }
        ),
    )
    assert proposal.status_code == 200, proposal.text
    queue = builtin_sdk.reviews.list_review_decisions(**target).data
    approved = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=proposal.data.decisions_artifact_id,
            changes=[
                wire.ReviewDecisionChange(
                    record_key="a",
                    decision_status="approved",
                    based_on_hash=queue.evidence_hashes["a"].related["c1"],
                    picked_candidate="c1",
                    picked_candidate_source="related",
                )
            ],
            reset_keys=[],
        ),
    )
    assert approved.status_code == 200, approved.text

    output = _run_with_candidates(
        builtin_sdk,
        load_table(builtin_sdk, items_id),
        load_table(builtin_sdk, candidates_id),
        load_table(builtin_sdk, approved.data.decisions_artifact_id),
    )

    [row] = output.decisions.rows
    assert (row["longitude"], row["latitude"]) == (5.1, 5)
    assert type(row["longitude"]) is float
    assert type(row["latitude"]) is int
