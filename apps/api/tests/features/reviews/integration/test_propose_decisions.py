from uuid import UUID

import pytest
from grafy_client import wire
from grafy_client.errors import error_body
from grafy_core.contracts.table import TABLE_DATA, TableValue
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import WORKSPACE_ID

from apps.api.tests.features.reviews.integration.review_support import (
    EVIDENCE,
    ITEMS_COLUMNS,
    ITEMS_ROWS,
    REVIEW_NODE,
    ReviewTarget,
    add_review_node,
    base,
    human_decisions_artifact,
    project_with_review_node,
    set_table_origin,
)


def test_batch_proposals_round_trip_evidence_and_hashes(builtin_sdk: TestSDK) -> None:
    project_id, items_artifact_id = project_with_review_node(builtin_sdk)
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
                        "evidence": EVIDENCE,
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
        **EVIDENCE,
        "sources": [absent | source for source in EVIDENCE["sources"]],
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
    add_review_node(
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
    project_id, _ = project_with_review_node(builtin_sdk)

    response = builtin_sdk.raw.post(
        f"{base(project_id)}/proposals",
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
    project_id, _ = project_with_review_node(builtin_sdk)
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


@pytest.mark.parametrize(
    "human_status", ["approved", "picked", "manual_pin", "edited", "rejected"]
)
def test_proposing_over_a_human_decision_is_a_409_and_changes_nothing(
    builtin_sdk: TestSDK, human_status: str
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    human = human_decisions_artifact(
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
    set_table_origin(builtin_sdk, project_id, human)
    before = builtin_sdk.reviews.list_review_decisions(**target).response.json()

    response = builtin_sdk.raw.post(
        f"{base(project_id)}/proposals",
        json={"proposals": [{"record_key": "a", "note": "agent disagrees"}]},
    )

    assert response.status_code == 409, response.text
    detail = error_body(response).detail
    assert isinstance(detail, str)
    assert "already has a human decision" in detail
    assert "hand it back" in detail
    after = builtin_sdk.reviews.list_review_decisions(**target).response.json()
    assert after == before


def test_proposals_use_the_selected_related_candidate_and_verify_read_hash(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk)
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
    set_table_origin(builtin_sdk, project_id, table, port="candidates")
    hashes = builtin_sdk.reviews.list_review_decisions(**target).data.evidence_hashes[
        "a"
    ]
    pick = {
        "record_key": "a",
        "picked_candidate_source": "related",
        "picked_candidate": candidate_id,
    }
    rejected = builtin_sdk.raw.post(
        f"{base(project_id)}/proposals",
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


@pytest.mark.parametrize(
    ("correction", "message"),
    [
        ({"lon": 30.0}, "latitude is missing"),
        ({"lat": 54.0}, "longitude is missing"),
        ({"field_overrides": {"unknown": "x"}}, "Only editable item columns"),
        ({"field_overrides": {"seat_id": "b"}}, "Only editable item columns"),
        ({"field_overrides": {"name": 5}}, "does not match the column type"),
        ({"field_overrides": {"longitude": 30.5}}, "does not match the column type"),
        ({"field_overrides": {"latitude": 91}}, "correction is out of range"),
        (
            {"lon": 30.0, "lat": 54.0, "field_overrides": {"latitude": 55}},
            "not both",
        ),
        ({"lon": 30.5, "lat": 54.0}, "'longitude' holds integers"),
        ({"lon": 30.0, "lat": 54.5}, "'latitude' holds integers"),
        ({"field_overrides": {"latitude": 10**400}}, "correction is out of range"),
    ],
    ids=[
        "lon_only",
        "lat_only",
        "unknown_column",
        "protected_column",
        "wrong_type",
        "fractional_cell",
        "cell_out_of_range",
        "point_and_cell",
        "fractional_lon",
        "fractional_lat",
        "huge_cell",
    ],
)
def test_an_unacceptable_proposal_is_a_422_and_stores_nothing(
    builtin_sdk: TestSDK, correction: dict[str, object], message: str
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk, with_items=False)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    table_response = builtin_sdk.artifacts.create_artifact(
        workspace_id=WORKSPACE_ID,
        body=wire.CreateArtifactRequest.model_validate(
            {
                "artifact_type": TABLE_DATA.key.id,
                "schema_version": TABLE_DATA.key.schema_version,
                "payload": {
                    "columns": [
                        {"id": "seat_id", "title": "Seat", "value_type": "text"},
                        {"id": "name", "title": "Name", "value_type": "text"},
                        {"id": "longitude", "title": "Lon", "value_type": "integer"},
                        {"id": "latitude", "title": "Lat", "value_type": "integer"},
                    ],
                    "rows": [
                        {"seat_id": key, "name": key, "longitude": 1, "latitude": 2}
                        for key in ("a", "b")
                    ],
                },
                "title": "A table",
            }
        ),
    )
    assert table_response.status_code == 201, table_response.text
    set_table_origin(
        builtin_sdk, project_id, table_response.data.artifact_id, port="items"
    )
    before = builtin_sdk.reviews.list_review_decisions(**target).response.json()

    response = builtin_sdk.raw.post(
        f"{base(project_id)}/proposals",
        json={"proposals": [{"record_key": "a"}, {"record_key": "b", **correction}]},
    )

    assert response.status_code == 422, response.text
    detail = error_body(response).detail
    assert isinstance(detail, str)
    assert message in detail
    after = builtin_sdk.reviews.list_review_decisions(**target).response.json()
    assert after == before


def _wire_table(
    client: TestSDK,
    project_id: UUID,
    *,
    port: str,
    column_types: dict[str, str],
    rows: list[dict[str, TableValue]],
) -> None:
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
                    "rows": rows,
                },
                "title": "A table",
            }
        ),
    )
    assert response.status_code == 201, response.text
    set_table_origin(client, project_id, response.data.artifact_id, port=port)


@pytest.mark.parametrize(
    ("column_type", "cell_type", "cell", "column"),
    [
        ("integer", "number", 5.4, "longitude"),
        ("integer", "text", "5.4", "latitude"),
        ("number", "text", "abc", "longitude"),
    ],
    ids=["fraction", "fraction_text", "word"],
)
def test_proposing_an_unfit_related_coordinate_is_a_422_and_stores_nothing(
    builtin_sdk: TestSDK,
    column_type: str,
    cell_type: str,
    cell: TableValue,
    column: str,
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk, with_items=False)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    _wire_table(
        builtin_sdk,
        project_id,
        port="items",
        column_types={
            "seat_id": "text",
            "longitude": column_type,
            "latitude": column_type,
        },
        rows=[{"seat_id": key, "longitude": 1, "latitude": 2} for key in ("a", "b")],
    )
    _wire_table(
        builtin_sdk,
        project_id,
        port="candidates",
        column_types={
            "seat_id": "text",
            "candidate_id": "text",
            "longitude": cell_type if column == "longitude" else "integer",
            "latitude": cell_type if column == "latitude" else "integer",
        },
        rows=[
            {
                "seat_id": "a",
                "candidate_id": "c1",
                "longitude": 30,
                "latitude": 54,
                column: cell,
            }
        ],
    )
    before = builtin_sdk.reviews.list_review_decisions(**target).response.json()

    response = builtin_sdk.raw.post(
        f"{base(project_id)}/proposals",
        json={
            "proposals": [
                {"record_key": "b"},
                {
                    "record_key": "a",
                    "picked_candidate": "c1",
                    "picked_candidate_source": "related",
                },
            ]
        },
    )

    assert response.status_code == 422, response.text
    detail = error_body(response).detail
    assert isinstance(detail, str)
    assert f"{column_type} column '{column}'" in detail
    assert "record 'a'" in detail
    after = builtin_sdk.reviews.list_review_decisions(**target).response.json()
    assert after == before


@pytest.mark.parametrize(
    "correction",
    [{"lon": 30.0, "lat": 54.0}, {"field_overrides": {"longitude": 30}}],
    ids=["point", "cell_edit"],
)
def test_a_correction_replaces_an_unfit_related_coordinate_in_a_proposal(
    builtin_sdk: TestSDK, correction: dict[str, object]
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    _wire_table(
        builtin_sdk,
        project_id,
        port="candidates",
        column_types={
            "seat_id": "text",
            "candidate_id": "text",
            "longitude": "text",
            "latitude": "number",
        },
        rows=[
            {"seat_id": "a", "candidate_id": "c1", "longitude": "abc", "latitude": 54}
        ],
    )
    pick = {
        "record_key": "a",
        "picked_candidate": "c1",
        "picked_candidate_source": "related",
        **correction,
    }

    response = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest.model_validate({"proposals": [pick]}),
    )

    assert response.status_code == 200, response.text
    assert response.data.proposed_keys == ["a"]
