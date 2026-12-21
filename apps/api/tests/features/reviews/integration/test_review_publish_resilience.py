"""Review proposals survive failures in each independent post-commit notification."""

from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI
from grafy_api.features.reviews import router
from grafy_api.realtime import publish
from grafy_api.shared.app_state import get_resources
from grafy_client import wire
from grafy_core.domain.identity import WorkspaceCapability
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import WORKSPACE_ID

from apps.api.tests.features.reviews.unit.test_reviews import (
    REVIEW_NODE,
    ReviewTarget,
    _project_with_review_node,  # pyright: ignore[reportPrivateUsage]
    _use_pat,  # pyright: ignore[reportPrivateUsage]
)


@pytest.mark.parametrize(
    ("failure", "event"),
    [
        ("command_lookup", "review_command_publish_failed"),
        ("broadcast", "review_command_publish_failed"),
        ("presence_lookup", "review_agent_presence_failed"),
    ],
)
def test_proposal_survives_publication_failure(
    builtin_sdk: TestSDK,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    failure: str,
    event: str,
) -> None:
    project_id, _ = _project_with_review_node(builtin_sdk)
    target = ReviewTarget(
        workspace_id=WORKSPACE_ID,
        project_id=project_id,
        graph_id="main",
        node_id=REVIEW_NODE,
    )
    _use_pat(
        builtin_sdk,
        frozenset(
            {
                WorkspaceCapability.VIEW_PROJECT,
                WorkspaceCapability.VIEW_ARTIFACTS,
                WorkspaceCapability.EDIT_PROJECT,
            }
        ),
    )
    assert isinstance(builtin_sdk.browser.app, FastAPI)
    resources = get_resources(builtin_sdk.browser.app)
    hub = resources.project_room_hub
    broadcast = AsyncMock(wraps=hub.publish_accepted)
    presence = AsyncMock(wraps=hub.apply_agent_activity)
    rederive = AsyncMock(wraps=resources.runs.project_changed)
    monkeypatch.setattr(hub, "publish_accepted", broadcast)
    monkeypatch.setattr(hub, "apply_agent_activity", presence)
    monkeypatch.setattr(resources.runs, "project_changed", rederive)
    error = RuntimeError(failure)
    if failure == "broadcast":
        broadcast.side_effect = error
    else:
        lookup = publish if failure == "command_lookup" else router
        monkeypatch.setattr(
            lookup, "actor_presentation_for", AsyncMock(side_effect=error)
        )

    response = builtin_sdk.reviews.propose_review_decisions(
        **target,
        body=wire.ProposeReviewDecisionsRequest(
            proposals=[wire.ReviewProposalItem(record_key="a")]
        ),
    )
    saved = builtin_sdk.reviews.list_review_decisions(**target)

    assert response.status_code == 200
    assert response.data.proposed_keys == ["a"]
    assert saved.data.decisions_artifact_id == response.data.decisions_artifact_id
    assert [row.record_key for row in saved.data.decisions] == ["a"]
    assert (
        f"{event} workspace_id={WORKSPACE_ID} project_id={project_id} node_id={REVIEW_NODE}"
        in caplog.messages
    )
    rederive.assert_awaited_once_with(workspace_id=WORKSPACE_ID, project_id=project_id)
    if failure == "presence_lookup":
        broadcast.assert_awaited_once()
    else:
        presence.assert_awaited_once()
