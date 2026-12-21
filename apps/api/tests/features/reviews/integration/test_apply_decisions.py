from grafy_client import wire
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import WORKSPACE_ID

from apps.api.tests.features.reviews.integration.review_support import (
    EVIDENCE,
    ITEM_HASHES,
    REVIEW_NODE,
    ReviewTarget,
    load_table,
    project_with_review_node,
    run_node,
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
