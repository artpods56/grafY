from grafy_client import wire
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import WORKSPACE_ID

from apps.api.tests.features.reviews.integration.review_support import (
    REVIEW_NODE,
    ReviewTarget,
    base,
    human_decisions_artifact,
    project_with_review_node,
    set_table_origin,
)


def test_handback_then_repropose_unlocks_the_record(builtin_sdk: TestSDK) -> None:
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
    set_table_origin(builtin_sdk, project_id, human)

    forbidden_proposal = builtin_sdk.raw.post(
        f"{base(project_id)}/proposals", json={"proposals": [{"record_key": "a"}]}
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
    project_id, _ = project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )

    unknown_handback = builtin_sdk.raw.post(
        f"{base(project_id)}/decisions/handback",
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
