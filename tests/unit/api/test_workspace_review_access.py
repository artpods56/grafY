"""Workspace owners can let a viewer submit decisions without authoring access."""

import asyncio
from collections.abc import Iterator
from pathlib import Path
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr, TypeAdapter

from grafy_api.shared.settings import Settings
from grafy_api.v1.routes.auth.dependencies import browser_actor, listing_principal
from grafy_api.v1.routes.workspaces.models import (
    WorkspaceMemberResponse,
    WorkspaceResponse,
)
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
from grafy_testkit.identity import (
    TEST_USER_ID,
    WORKSPACE_ID,
    ActorSwitcher,
    create_schema,
    workspace_api_path,
)
from grafy_testkit.api.app import client_with_overrides

VIEWER_ID = UUID(int=2)
MEMBER = workspace_api_path(f"members/{VIEWER_ID}")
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
def members(tmp_path: Path) -> Iterator[tuple[TestClient, ActorSwitcher]]:
    url = f"sqlite+aiosqlite:///{tmp_path / 'members.sqlite3'}"
    asyncio.run(_seed_viewer(url))
    switcher = ActorSwitcher(TEST_USER_ID)
    with client_with_overrides(
        settings=Settings(
            app=AppConfig(workspace=tmp_path / "workspace", database_url=SecretStr(url))
        ),
        overrides={browser_actor: switcher.actor, listing_principal: switcher.actor},
    ) as client:
        yield client, switcher


def _capabilities(client: TestClient) -> frozenset[WorkspaceCapability]:
    response = client.get("/v1/workspaces")
    assert response.status_code == 200
    (workspace,) = TypeAdapter(list[WorkspaceResponse]).validate_json(response.content)
    assert workspace.id == WORKSPACE_ID
    return frozenset(workspace.capabilities)


def test_owner_can_grant_and_revoke_just_decisions(
    members: tuple[TestClient, ActorSwitcher],
) -> None:
    client, switcher = members
    viewer_caps = capabilities_for_role(WorkspaceRole.VIEWER)
    assert SUBMIT not in viewer_caps
    assert SUBMIT in _capabilities(client)
    switcher.as_user(VIEWER_ID)
    assert _capabilities(client) == viewer_caps
    assert client.patch(MEMBER, json=GRANT).status_code == 403

    switcher.as_user(TEST_USER_ID)
    for body in (GRANT, GRANT, {"role": "viewer"}):
        response = client.patch(MEMBER, json=body)
        assert response.status_code == 200
        member = WorkspaceMemberResponse.model_validate_json(response.content)
        assert member.role is WorkspaceRole.VIEWER
        assert member.can_submit_decisions is True
        assert member.authorization_version == 2
    listed = client.get(workspace_api_path("members"))
    assert listed.status_code == 200
    rows = TypeAdapter(list[WorkspaceMemberResponse]).validate_json(listed.content)
    assert {row.user.id for row in rows if row.can_submit_decisions} == {
        TEST_USER_ID,
        VIEWER_ID,
    }

    switcher.as_user(VIEWER_ID)
    assert _capabilities(client) == viewer_caps | {SUBMIT}
    assert client.patch(MEMBER, json={"role": "editor"}).status_code == 403
    switcher.as_user(TEST_USER_ID)
    response = client.patch(
        MEMBER, json={"role": "viewer", "can_submit_decisions": False}
    )
    assert response.status_code == 200
    member = WorkspaceMemberResponse.model_validate_json(response.content)
    assert member.authorization_version == 3
    assert member.can_submit_decisions is False
    switcher.as_user(VIEWER_ID)
    assert _capabilities(client) == viewer_caps


def test_review_access_does_not_follow_role_changes_or_removal(
    members: tuple[TestClient, ActorSwitcher],
) -> None:
    client, _ = members
    assert client.patch(MEMBER, json=GRANT).status_code == 200
    promoted = client.patch(MEMBER, json={"role": "editor"})
    assert promoted.status_code == 200
    assert promoted.json()["can_submit_decisions"] is True
    demoted = client.patch(MEMBER, json={"role": "viewer"})
    assert demoted.status_code == 200
    assert demoted.json()["can_submit_decisions"] is False
    assert demoted.json()["authorization_version"] == 4
    assert client.patch(MEMBER, json=GRANT).status_code == 200
    assert client.delete(MEMBER).status_code == 204
    assert client.patch(MEMBER, json=GRANT).status_code == 404
    rows = TypeAdapter(list[WorkspaceMemberResponse]).validate_json(
        client.get(workspace_api_path("members")).content
    )
    removed = next(row for row in rows if row.user.id == VIEWER_ID)
    assert removed.revoked_at is not None
    assert removed.can_submit_decisions is False
    assert removed.authorization_version == 6


def test_review_grant_is_strict_and_unavailable_as_a_token_scope(
    members: tuple[TestClient, ActorSwitcher],
) -> None:
    client, _ = members
    assert client.patch(MEMBER, json={**GRANT, "role": "editor"}).status_code == 409
    assert (
        client.patch(MEMBER, json={**GRANT, "can_submit_decisions": "true"}).status_code
        == 422
    )
    assert SUBMIT not in PAT_ALLOWED_CAPABILITIES
    token = client.post(
        workspace_api_path("personal-access-tokens"),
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
