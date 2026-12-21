from uuid import uuid4

import pytest
from grafy_api.bootstrap.resources import get_resources
from grafy_api.shared.app_state import get_identity
from grafy_api.shared.auth_dependencies import workspace_actor
from grafy_client import wire
from grafy_client.errors import error_body
from grafy_core.artifacts import ArtifactRef
from grafy_core.contracts.table import TABLE_DATA
from grafy_core.domain.collaboration import (
    AddNodeCommand,
    InGraphCommand,
    RenameProjectCommand,
)
from grafy_core.domain.errors import CapabilityDeniedError
from grafy_core.domain.graph_documents import GraphNode, GraphPoint
from grafy_core.domain.identity import (
    User,
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspaceRole,
)
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import WORKSPACE_ID, ActorSwitcher, browser_actor_override

from apps.api.tests.features.reviews.integration.review_support import (
    ITEM_HASHES,
    ITEMS_COLUMNS,
    ITEMS_ROWS,
    OTHER_WORKSPACE,
    REVIEW_NODE,
    ReviewTarget,
    app,
    base,
    graph,
    portal,
    project_with_review_node,
    submit,
    use_browser,
    use_pat,
)


def test_capability_gating_on_read_and_write(builtin_sdk: TestSDK) -> None:
    project_id, _ = project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    read_caps = frozenset(
        {WorkspaceCapability.VIEW_PROJECT, WorkspaceCapability.VIEW_ARTIFACTS}
    )

    use_pat(builtin_sdk, read_caps)

    visible = builtin_sdk.reviews.list_review_decisions(**target)

    assert visible.status_code == 200
    refused = builtin_sdk.raw.post(
        f"{base(project_id)}/proposals", json={"proposals": [{"record_key": "a"}]}
    )
    assert refused.status_code == 403, refused.text

    forbidden_handback = builtin_sdk.raw.post(
        f"{base(project_id)}/decisions/handback", json={"record_key": "a", "note": "x"}
    )

    assert forbidden_handback.status_code == 403

    use_pat(
        builtin_sdk,
        frozenset({WorkspaceCapability.VIEW_PROJECT, WorkspaceCapability.EDIT_PROJECT}),
    )

    forbidden_read = builtin_sdk.raw.get(f"{base(project_id)}/decisions")
    forbidden_proposal = builtin_sdk.raw.post(
        f"{base(project_id)}/proposals", json={"proposals": [{"record_key": "a"}]}
    )

    assert forbidden_read.status_code == 403
    assert forbidden_proposal.status_code == 403

    # The full browser role can do both.
    use_browser(builtin_sdk)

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
    project_id, _ = project_with_review_node(builtin_sdk)
    other_project_response = builtin_sdk.projects.create_project(
        workspace_id=WORKSPACE_ID, body=wire.CreateProjectRequest(name="Field notes")
    )
    assert other_project_response.status_code == 201, other_project_response.text
    other_project = other_project_response.data.id

    # Another workspace: 404, for a PAT bound elsewhere and for the browser.
    use_pat(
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
    use_browser(builtin_sdk)
    response = builtin_sdk.raw.get(
        f"/v1/workspaces/{uuid4()}/projects/{project_id}"
        f"/graphs/main/reviews/{REVIEW_NODE}/decisions"
    )
    assert response.status_code == 404, response.text

    # Unknown project, graph and node.
    missing_project = builtin_sdk.raw.get(f"{base(uuid4())}/decisions")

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
    response = builtin_sdk.raw.get(f"{base(project_id, 'missing')}/decisions")
    assert response.status_code == 404, response.text

    # A node that is not a review step: 422.
    head_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert head_response.status_code == 200, head_response.text
    head = head_response.data
    submit(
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
    response = builtin_sdk.raw.get(f"{base(project_id, 'plain')}/decisions")
    assert response.status_code == 422, response.text
    detail = error_body(response).detail
    assert isinstance(detail, str)
    assert "table.apply_decisions" in detail
    refused = builtin_sdk.raw.post(
        f"{base(other_project)}/proposals", json={"proposals": [{"record_key": "a"}]}
    )
    assert refused.status_code == 404


def test_reviewer_can_submit_only_decisions_and_loses_access_on_revoke(
    builtin_sdk: TestSDK,
) -> None:
    project_id, _ = project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    viewer = ActorSwitcher(uuid4())
    identity = get_identity(app(builtin_sdk))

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

    portal(builtin_sdk).call(seed_viewer)
    app(builtin_sdk).dependency_overrides[workspace_actor] = viewer.actor
    before_response = builtin_sdk.projects.get_project_head(
        workspace_id=WORKSPACE_ID, project_id=project_id
    )
    assert before_response.status_code == 200, before_response.text
    before = before_response.data

    visible = builtin_sdk.reviews.list_review_decisions(**target)
    forbidden_save = builtin_sdk.raw.post(
        f"{base(project_id)}/decisions",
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
    portal(builtin_sdk).call(allow_reviews, True)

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
    original = graph(before)
    updated = graph(after)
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
            await get_resources(app(builtin_sdk)).collaboration.submit_commands(
                actor=viewer.actor(),
                workspace_id=WORKSPACE_ID,
                project_id=project_id,
                command_id=uuid4(),
                observed_room_epoch=after.room_epoch,
                observed_sequence=after.collaboration_sequence,
                commands=(rename,),
            )

    portal(builtin_sdk).call(submit_directly)
    denied = builtin_sdk.raw.post(
        f"{base(project_id)}/proposals", json={"proposals": [{"record_key": "b"}]}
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
    portal(builtin_sdk).call(allow_reviews, False)
    denied = builtin_sdk.raw.post(
        f"{base(project_id)}/decisions",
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
    project_id, _ = project_with_review_node(builtin_sdk)
    other_url = base(project_id).replace(str(WORKSPACE_ID), str(OTHER_WORKSPACE))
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
    use_pat(builtin_sdk, frozenset(WorkspaceCapability))
    denied = builtin_sdk.raw.post(
        f"{base(project_id)}/decisions",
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
    use_browser(builtin_sdk)

    remaining = builtin_sdk.reviews.list_review_decisions(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )

    assert remaining.data.decisions == []
