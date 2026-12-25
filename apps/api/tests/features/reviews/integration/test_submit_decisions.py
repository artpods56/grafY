from uuid import UUID

import pytest
from grafy_client import wire
from grafy_client.errors import error_body
from grafy_core.contracts.table import TABLE_DATA, TableValue
from grafy_core.domain.collaboration import (
    AddEdgeCommand,
    InGraphCommand,
    UpdateNodeConfigurationCommand,
)
from grafy_core.domain.graph_documents import GraphEdge
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import WORKSPACE_ID

from apps.api.tests.features.reviews.integration.review_support import (
    EVIDENCE,
    ITEM_HASHES,
    ITEMS_COLUMNS,
    ITEMS_ROWS,
    REVIEW_NODE,
    ReviewTarget,
    add_review_node,
    graph,
    human_decisions_artifact,
    load_table,
    project_with_review_node,
    run_node,
    set_table_origin,
    submit,
)
from apps.api.tests.features.reviews.integration.review_support import (
    base as review_base,
)


def test_submit_decisions_preserves_evidence_and_unedited_rows_and_resets_only_requested_keys(
    builtin_sdk: TestSDK,
) -> None:
    project_id, items_id = project_with_review_node(builtin_sdk)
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
                        "evidence": EVIDENCE,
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
    old = load_table(builtin_sdk, prior_id)
    assert old.rows[0]["decision_status"] == "proposed"
    new = load_table(builtin_sdk, data.decisions_artifact_id)
    applied = run_node(builtin_sdk, load_table(builtin_sdk, items_id), new)
    assert [row["name"] for row in applied.decisions.rows] == ["Alpha village", "Gamma"]
    assert applied.decisions.rows[1]["longitude"] == 30.25

    # Two clients read the same old table. A stale reset cannot delete a new decision.
    conflict = builtin_sdk.raw.post(
        f"{review_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": str(prior_id),
            "changes": [],
            "reset_keys": ["a"],
        },
    )
    assert conflict.status_code == 409, conflict.text

    conflict = builtin_sdk.raw.post(
        f"{review_base(project_id)}/decisions",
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
    project_id, _ = project_with_review_node(builtin_sdk)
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
        {**approved, "evidence": EVIDENCE},
        {**approved, "inspection_context": {"view_id": "places", "graph_id": "main"}},
        {**approved, "needs_review": False},
    ]
    for change in invalid:
        bad = builtin_sdk.raw.post(
            f"{review_base(project_id)}/decisions",
            json={
                "expected_decisions_artifact_id": None,
                "changes": [change],
                "reset_keys": [],
            },
        )
        assert bad.status_code == 422, (change, bad.text)

    empty_batch = builtin_sdk.raw.post(
        f"{review_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [],
            "reset_keys": [],
        },
    )
    duplicate_keys = builtin_sdk.raw.post(
        f"{review_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [approved, approved],
            "reset_keys": [],
        },
    )
    conflicting_reset = builtin_sdk.raw.post(
        f"{review_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [approved],
            "reset_keys": ["a"],
        },
    )
    missing_reset = builtin_sdk.raw.post(
        f"{review_base(project_id)}/decisions",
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
        f"{review_base(project_id)}/decisions",
        json={"changes": [approved], "reset_keys": []},
    )
    assert missing_base.status_code == 422
    for digest in ("", "stale", "related:" + "0" * 64):
        invalid_digest = builtin_sdk.raw.post(
            f"{review_base(project_id)}/decisions",
            json={
                "expected_decisions_artifact_id": None,
                "changes": [{**approved, "based_on_hash": digest}],
                "reset_keys": [],
            },
        )

        assert invalid_digest.status_code == 422
    for digest in ("0" * 64, ITEM_HASHES["b"]):
        stale = builtin_sdk.raw.post(
            f"{review_base(project_id)}/decisions",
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
    project_id, _ = project_with_review_node(builtin_sdk)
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
    prior = human_decisions_artifact(builtin_sdk, previous)
    set_table_origin(builtin_sdk, project_id, prior)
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
        f"{review_base(project_id)}/decisions",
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
    project_id, _ = project_with_review_node(builtin_sdk)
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
    set_table_origin(builtin_sdk, project_id, original, port="candidates")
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
        set_table_origin(builtin_sdk, project_id, table, port="candidates")
        rejected = builtin_sdk.raw.post(
            f"{review_base(project_id)}/decisions",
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
    set_table_origin(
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
        f"{review_base(project_id)}/decisions",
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
    project_id, _ = project_with_review_node(builtin_sdk, with_items=False)

    stale_update = builtin_sdk.raw.post(
        f"{review_base(project_id)}/decisions",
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
    set_table_origin(builtin_sdk, project_id, items_id, port="items")
    ambiguous = human_decisions_artifact(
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
    malformed = human_decisions_artifact(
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
        set_table_origin(builtin_sdk, project_id, prior)
        before_response = builtin_sdk.projects.get_project_head(
            workspace_id=WORKSPACE_ID, project_id=project_id
        )
        assert before_response.status_code == 200, before_response.text
        before = before_response.data
        refused = builtin_sdk.raw.post(
            f"{review_base(project_id)}/decisions",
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
    project_id, items = project_with_review_node(builtin_sdk)
    add_review_node(
        builtin_sdk, project_id, node_id="upstream", items_artifact_id=items
    )
    edge = GraphEdge(
        id="manual-source",
        from_node="upstream",
        from_port="decisions",
        to_node=REVIEW_NODE,
        to_port="decisions",
    )
    submit(
        builtin_sdk,
        project_id,
        [InGraphCommand(graph_id="main", command=AddEdgeCommand(edge=edge))],
    )
    response = builtin_sdk.raw.post(
        f"{review_base(project_id)}/decisions",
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
    document = graph(document_response.data)
    assert document.edges == (edge,)
    assert all(o.to_port != "decisions" for o in document.origins)


def test_submit_decisions_checks_the_whole_group_before_accepting_a_candidate(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    submit(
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
    set_table_origin(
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
    set_table_origin(
        builtin_sdk, project_id, create_table_response.data.artifact_id, port="items"
    )
    mismatch = builtin_sdk.raw.post(
        f"{review_base(project_id)}/decisions",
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
    set_table_origin(
        builtin_sdk, project_id, create_table_response.data.artifact_id, port="items"
    )
    absent = builtin_sdk.raw.post(
        f"{review_base(project_id)}/decisions",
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


def test_changed_policy_requires_review_and_refuses_ignored_overrides(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk)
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
    submit(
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
        f"{review_base(project_id)}/decisions",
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
        f"{review_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": str(noted.data.decisions_artifact_id),
            "changes": [invalid],
            "reset_keys": [],
        },
    )
    assert rejected.status_code == 422


@pytest.mark.parametrize(
    "overrides",
    [{"longitude": 30.0}, {"latitude": None}],
    ids=["longitude", "cleared_latitude"],
)
def test_submit_decisions_refuses_a_point_with_a_coordinate_correction(
    builtin_sdk: TestSDK, overrides: dict[str, float | None]
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )

    response = builtin_sdk.raw.post(
        f"{review_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [
                {
                    "record_key": "a",
                    "decision_status": "edited",
                    "based_on_hash": ITEM_HASHES["a"],
                    "decision_lon": 30.0,
                    "decision_lat": 54.0,
                    "field_overrides": overrides,
                }
            ],
            "reset_keys": [],
        },
    )

    assert response.status_code == 422, response.text
    detail = error_body(response).detail
    assert isinstance(detail, str)
    assert "not both" in detail
    remaining = builtin_sdk.reviews.list_review_decisions(**target)
    assert remaining.data.decisions == []


@pytest.mark.parametrize("column", ["longitude", "latitude"])
def test_submit_decisions_refuses_a_fractional_point_for_an_integer_column(
    builtin_sdk: TestSDK, column: str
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
                        {"id": "longitude", "title": "Lon", "value_type": "integer"},
                        {"id": "latitude", "title": "Lat", "value_type": "integer"},
                    ],
                    "rows": [{"seat_id": "a", "longitude": 1, "latitude": 2}],
                },
                "title": "A table",
            }
        ),
    )
    assert table_response.status_code == 201, table_response.text
    set_table_origin(
        builtin_sdk, project_id, table_response.data.artifact_id, port="items"
    )
    queue = builtin_sdk.reviews.list_review_decisions(**target).data
    point = {"longitude": 30.0, "latitude": 54.0, column: 30.5}

    response = builtin_sdk.raw.post(
        f"{review_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [
                {
                    "record_key": "a",
                    "decision_status": "manual_pin",
                    "based_on_hash": queue.evidence_hashes["a"].item,
                    "decision_lon": point["longitude"],
                    "decision_lat": point["latitude"],
                }
            ],
            "reset_keys": [],
        },
    )

    assert response.status_code == 422, response.text
    detail = error_body(response).detail
    assert isinstance(detail, str)
    assert f"'{column}' holds integers" in detail
    remaining = builtin_sdk.reviews.list_review_decisions(**target)
    assert remaining.data.decisions == []


def test_submit_decisions_saves_a_note_on_an_old_record_with_both_coordinate_forms(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    old = {
        "record_key": "a",
        "decision_status": "edited",
        "based_on_hash": ITEM_HASHES["a"],
        "decision_lon": 30.0,
        "decision_lat": 54.0,
        "field_overrides": {"longitude": 99.0},
    }
    prior = human_decisions_artifact(builtin_sdk, [old])
    set_table_origin(builtin_sdk, project_id, prior)

    saved = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=prior,
            changes=[
                wire.ReviewDecisionChange.model_validate(
                    {**old, "decision_note": "Check the map"}
                )
            ],
            reset_keys=[],
        ),
    )

    assert saved.status_code == 200, saved.text
    [record] = saved.data.decisions
    assert record.decision_note == "Check the map"
    assert (record.decision_lon, record.decision_lat) == (30.0, 54.0)
    assert record.field_overrides == {"longitude": 99}


@pytest.mark.parametrize("column", ["longitude", "latitude"])
def test_submit_decisions_refuses_a_huge_integer_coordinate_cell(
    builtin_sdk: TestSDK, column: str
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )

    response = builtin_sdk.raw.post(
        f"{review_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [
                {
                    "record_key": "a",
                    "decision_status": "edited",
                    "based_on_hash": ITEM_HASHES["a"],
                    "field_overrides": {column: 10**400},
                }
            ],
            "reset_keys": [],
        },
    )

    assert response.status_code == 422, response.text
    detail = error_body(response).detail
    assert isinstance(detail, str)
    assert "correction is out of range" in detail
    remaining = builtin_sdk.reviews.list_review_decisions(**target)
    assert remaining.data.decisions == []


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
@pytest.mark.parametrize("status", ["approved", "picked", "edited", "rejected"])
def test_submitting_an_unfit_related_coordinate_is_a_422_and_stores_nothing(
    builtin_sdk: TestSDK,
    status: str,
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
        rows=[{"seat_id": "a", "longitude": 1, "latitude": 2}],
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
    queue = builtin_sdk.reviews.list_review_decisions(**target).data

    response = builtin_sdk.raw.post(
        f"{review_base(project_id)}/decisions",
        json={
            "expected_decisions_artifact_id": None,
            "changes": [
                {
                    "record_key": "a",
                    "decision_status": status,
                    "based_on_hash": queue.evidence_hashes["a"].related["c1"],
                    "picked_candidate": "c1",
                    "picked_candidate_source": "related",
                }
            ],
            "reset_keys": [],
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
    ("status", "correction"),
    [
        ("picked", {"decision_lon": 30.0, "decision_lat": 54.0}),
        ("picked", {"field_overrides": {"longitude": 30}}),
        ("handback", {"decision_note": "The candidate has no usable longitude"}),
    ],
    ids=["point", "cell_edit", "handback"],
)
def test_submit_decisions_saves_a_pick_that_never_writes_its_unfit_coordinate(
    builtin_sdk: TestSDK, status: str, correction: dict[str, object]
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
    queue = builtin_sdk.reviews.list_review_decisions(**target).data
    change = wire.ReviewDecisionChange.model_validate(
        {
            "record_key": "a",
            "decision_status": status,
            "based_on_hash": queue.evidence_hashes["a"].related["c1"],
            "picked_candidate": "c1",
            "picked_candidate_source": "related",
            **correction,
        }
    )

    response = builtin_sdk.reviews.submit_review_decisions(
        **target,
        body=wire.SubmitReviewDecisionsRequest(
            expected_decisions_artifact_id=None, changes=[change], reset_keys=[]
        ),
    )

    assert response.status_code == 200, response.text
    [record] = response.data.decisions
    assert record.decision_status == status
