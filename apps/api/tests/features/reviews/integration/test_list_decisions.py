from grafy_client import wire
from grafy_core.contracts.table import TABLE_DATA
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import WORKSPACE_ID

from apps.api.tests.features.reviews.integration.review_support import (
    ITEMS_COLUMNS,
    ITEMS_ROWS,
    REVIEW_NODE,
    ReviewTarget,
    add_review_node,
    base,
    human_decisions_artifact,
    item_hash,
    project_with_review_node,
    set_table_origin,
)


def test_list_decisions_on_a_fresh_node_is_an_empty_queue(builtin_sdk: TestSDK) -> None:
    project_id, _ = project_with_review_node(builtin_sdk)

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
    project_id, _ = project_with_review_node(builtin_sdk, with_items=False)
    proposals = builtin_sdk.raw.post(
        f"{base(project_id)}/proposals",
        json={"proposals": [{"record_key": "x"}, {"record_key": "y"}]},
    )
    assert proposals.status_code == 409, proposals.text
    artifact = human_decisions_artifact(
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
    set_table_origin(builtin_sdk, project_id, artifact)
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
    add_review_node(builtin_sdk, project_id, items_artifact_id=items_artifact_id)
    rows_by_key = {row["seat_id"]: row for row in items_rows}

    def stale_hash(key: str) -> str:
        return item_hash([{**rows_by_key[key], "name": "Changed"}])

    artifact = human_decisions_artifact(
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
                "based_on_hash": item_hash([rows_by_key["b"]]),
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
    set_table_origin(builtin_sdk, project_id, artifact)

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
    project_id, _ = project_with_review_node(builtin_sdk)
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
    set_table_origin(builtin_sdk, project_id, original, port="candidates")
    queue = builtin_sdk.reviews.list_review_decisions(**target).data
    assert queue.candidates_artifact_id == original
    assert queue.related_candidate_keys == [("a", "c1")]
    snapshot = queue.evidence_hashes["a"].related["c1"]
    saved = human_decisions_artifact(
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
    set_table_origin(builtin_sdk, project_id, saved)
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
    set_table_origin(builtin_sdk, project_id, replaced, port="candidates")
    stale = builtin_sdk.reviews.list_review_decisions(**target, status="pending").data
    assert stale.counts.verified == 0
    assert stale.decisions_artifact_id == saved
    assert stale.decisions[0].needs_review

    refused_proposal = builtin_sdk.raw.post(
        f"{base(project_id)}/proposals", json={"proposals": [{"record_key": "a"}]}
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

    set_table_origin(builtin_sdk, project_id, original, port="candidates")
    restored = builtin_sdk.reviews.list_review_decisions(
        **target, status="verified"
    ).data
    assert restored.decisions == current.data.decisions
