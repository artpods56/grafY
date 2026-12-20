"""Workspace owners can let a viewer submit decisions without authoring access."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import UUID

import pytest
from grafy_api.shared.auth_dependencies import browser_actor, listing_principal
from grafy_api.shared.settings import Settings
from grafy_client import wire
from grafy_core.domain.identity import (
    PAT_ALLOWED_CAPABILITIES,
    User,
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspaceRole,
    capabilities_for_role,
)
from grafy_persistence.database import create_database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import AppConfig
from grafy_testkit.api.app import sdk_with_overrides
from grafy_testkit.api.sdk import TestSDK
from grafy_testkit.identity import (
    TEST_USER_ID,
    WORKSPACE_ID,
    ActorSwitcher,
    create_schema,
)
from pydantic import SecretStr

VIEWER_ID = UUID(int=2)
GRANT = {"role": "viewer", "can_submit_decisions": True}
SUBMIT = WorkspaceCapability.SUBMIT_DECISIONS


async def _seed_viewer(url: str) -> None:
    await create_schema(url)
    database = create_database(url)
    try:
        async with SqlAlchemyUnitOfWork(database.sessions) as uow:
            await uow.identity.add_user(User(id=VIEWER_ID, email="viewer@example.test"))
            await uow.identity.add_membership(
                WorkspaceMembership(
                    workspace_id=WORKSPACE_ID,
                    user_id=VIEWER_ID,
                    role=WorkspaceRole.VIEWER,
                )
            )
            await uow.commit()
    finally:
        await database.dispose()


@pytest.fixture
def members(tmp_path: Path) -> Iterator[tuple[TestSDK, ActorSwitcher]]:
    url = f"sqlite+aiosqlite:///{tmp_path / 'members.sqlite3'}"
    asyncio.run(_seed_viewer(url))
    switcher = ActorSwitcher(TEST_USER_ID)
    with sdk_with_overrides(
        settings=Settings(
            app=AppConfig(workspace=tmp_path / "workspace", database_url=SecretStr(url))
        ),
        overrides={browser_actor: switcher.actor, listing_principal: switcher.actor},
    ) as api:
        yield api, switcher


def _capabilities(api: TestSDK) -> frozenset[WorkspaceCapability]:
    response = api.workspaces.list_workspaces()
    assert response.status_code == 200
    (workspace,) = response.data
    assert workspace.id == WORKSPACE_ID
    return frozenset(
        WorkspaceCapability(capability) for capability in workspace.capabilities
    )


def test_owner_can_grant_and_revoke_just_decisions(
    members: tuple[TestSDK, ActorSwitcher],
) -> None:
    api, switcher = members
    viewer_caps = capabilities_for_role(WorkspaceRole.VIEWER)
    assert SUBMIT not in viewer_caps

    owner_caps = _capabilities(api)

    assert SUBMIT in owner_caps
    switcher.as_user(VIEWER_ID)

    initial_caps = _capabilities(api)
    self_grant = api.raw.patch(
        f"/v1/workspaces/{WORKSPACE_ID}/members/{VIEWER_ID}", json=GRANT
    )

    assert initial_caps == viewer_caps
    assert self_grant.status_code == 403

    switcher.as_user(TEST_USER_ID)
    for body in (GRANT, GRANT, {"role": "viewer"}):
        response = api.workspaces.change_member_role(
            workspace_id=WORKSPACE_ID,
            user_id=VIEWER_ID,
            body=wire.WorkspaceMemberRoleRequest.model_validate(body),
        )
        assert response.status_code == 200
        member = response.data
        assert member.role == WorkspaceRole.VIEWER.value
        assert member.can_submit_decisions is True
        assert member.authorization_version == 2
    listed = api.workspaces.list_members(workspace_id=WORKSPACE_ID)
    assert listed.status_code == 200
    rows = listed.data
    assert {row.user.id for row in rows if row.can_submit_decisions} == {
        TEST_USER_ID,
        VIEWER_ID,
    }

    switcher.as_user(VIEWER_ID)

    granted_caps = _capabilities(api)
    self_promotion = api.raw.patch(
        f"/v1/workspaces/{WORKSPACE_ID}/members/{VIEWER_ID}",
        json={"role": "editor"},
    )

    assert granted_caps == viewer_caps | {SUBMIT}
    assert self_promotion.status_code == 403
    switcher.as_user(TEST_USER_ID)
    response = api.workspaces.change_member_role(
        workspace_id=WORKSPACE_ID,
        user_id=VIEWER_ID,
        body=wire.WorkspaceMemberRoleRequest.model_validate(
            {"role": "viewer", "can_submit_decisions": False}
        ),
    )
    assert response.status_code == 200
    member = response.data
    assert member.authorization_version == 3
    assert member.can_submit_decisions is False
    switcher.as_user(VIEWER_ID)

    revoked_caps = _capabilities(api)

    assert revoked_caps == viewer_caps


def test_review_access_does_not_follow_role_changes_or_removal(
    members: tuple[TestSDK, ActorSwitcher],
) -> None:
    api, _ = members

    role_change = api.workspaces.change_member_role(
        workspace_id=WORKSPACE_ID,
        user_id=VIEWER_ID,
        body=wire.WorkspaceMemberRoleRequest.model_validate(GRANT),
    )

    assert role_change.status_code == 200
    promoted = api.workspaces.change_member_role(
        workspace_id=WORKSPACE_ID,
        user_id=VIEWER_ID,
        body=wire.WorkspaceMemberRoleRequest(role="editor"),
    )
    assert promoted.status_code == 200
    assert promoted.data.can_submit_decisions is True
    demoted = api.workspaces.change_member_role(
        workspace_id=WORKSPACE_ID,
        user_id=VIEWER_ID,
        body=wire.WorkspaceMemberRoleRequest(role="viewer"),
    )
    assert demoted.status_code == 200
    assert demoted.data.can_submit_decisions is False
    assert demoted.data.authorization_version == 4

    grant = api.workspaces.change_member_role(
        workspace_id=WORKSPACE_ID,
        user_id=VIEWER_ID,
        body=wire.WorkspaceMemberRoleRequest.model_validate(GRANT),
    )
    removal = api.workspaces.remove_member(workspace_id=WORKSPACE_ID, user_id=VIEWER_ID)
    missing = api.raw.patch(
        f"/v1/workspaces/{WORKSPACE_ID}/members/{VIEWER_ID}", json=GRANT
    )

    assert grant.status_code == 200
    assert removal.status_code == 204
    assert missing.status_code == 404
    rows = api.workspaces.list_members(workspace_id=WORKSPACE_ID).data
    removed = next(row for row in rows if row.user.id == VIEWER_ID)
    assert removed.revoked_at is not None
    assert removed.can_submit_decisions is False
    assert removed.authorization_version == 6


def test_review_grant_is_strict_and_unavailable_as_a_token_scope(
    members: tuple[TestSDK, ActorSwitcher],
) -> None:
    api, _ = members

    invalid_role = api.raw.patch(
        f"/v1/workspaces/{WORKSPACE_ID}/members/{VIEWER_ID}",
        json={**GRANT, "role": "editor"},
    )
    invalid_flag = api.raw.patch(
        f"/v1/workspaces/{WORKSPACE_ID}/members/{VIEWER_ID}",
        json={**GRANT, "can_submit_decisions": "true"},
    )

    assert invalid_role.status_code == 409
    assert invalid_flag.status_code == 422
    assert SUBMIT not in PAT_ALLOWED_CAPABILITIES
    token = api.raw.post(
        f"/v1/workspaces/{WORKSPACE_ID}/personal-access-tokens",
        json={
            "label": "Review",
            "scopes": [SUBMIT.value],
            "expires_at": "2032-01-01T00:00:00Z",
        },
    )
    assert token.status_code == 422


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
