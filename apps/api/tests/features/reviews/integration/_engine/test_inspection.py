from typing import Any
from uuid import uuid4

from grafy_api.features.reviews._engine.inspection import view_version
from grafy_client import wire
from grafy_core.domain.identity import WorkspaceCapability
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import WORKSPACE_ID

from apps.api.tests.features.reviews.integration.review_support import (
    FOREIGN_TOKEN_ID,
    REVIEW_NODE,
    ReviewTarget,
    add_view,
    base,
    project_with_review_node,
    use_pat,
)


def test_proposal_captures_the_active_view_session(builtin_sdk: TestSDK) -> None:
    project_id, _ = project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    view = add_view(builtin_sdk, project_id)
    use_pat(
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
    project_id, _ = project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    add_view(builtin_sdk, project_id)
    use_pat(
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
    project_id, _ = project_with_review_node(builtin_sdk)
    add_view(builtin_sdk, project_id)
    full = frozenset(
        {
            WorkspaceCapability.VIEW_PROJECT,
            WorkspaceCapability.VIEW_ARTIFACTS,
            WorkspaceCapability.EDIT_PROJECT,
        }
    )
    use_pat(builtin_sdk, full)
    opened = builtin_sdk.view_sessions.open_view_session(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        body=wire.ViewSessionCreateRequest(graph_id="main", view_id="view-1"),
    )
    assert opened.status_code == 201, opened.text
    session_id = str(opened.data.session_id)

    # Another token of the same user cannot read that session: 404, no hint.
    use_pat(builtin_sdk, full, token_id=FOREIGN_TOKEN_ID)
    response = builtin_sdk.raw.post(
        f"{base(project_id)}/proposals",
        json={"proposals": [{"record_key": "a"}], "session_id": session_id},
    )
    assert response.status_code == 404, response.text

    # An unknown session id is a 404 too.
    response = builtin_sdk.raw.post(
        f"{base(project_id)}/proposals",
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
