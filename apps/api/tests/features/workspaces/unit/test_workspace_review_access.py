"""Workspace owners can let a viewer submit decisions without authoring access."""

from uuid import UUID

from grafy_core.domain.identity import (
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspaceRole,
    capabilities_for_role,
)
from grafy_testkit.identity import WORKSPACE_ID

VIEWER_ID = UUID(int=2)
SUBMIT = WorkspaceCapability.SUBMIT_DECISIONS


def test_a_reactivated_viewer_needs_a_new_grant() -> None:
    membership = WorkspaceMembership(
        workspace_id=WORKSPACE_ID,
        user_id=VIEWER_ID,
        role=WorkspaceRole.VIEWER,
        can_submit_decisions=True,
    )
    assert membership.grants(SUBMIT)
    membership.revoke()
    assert not membership.can_submit_decisions
    assert not membership.capabilities
    membership.reactivate(role=WorkspaceRole.VIEWER)
    assert membership.capabilities == capabilities_for_role(WorkspaceRole.VIEWER)
    assert membership.authorization_version == 3
