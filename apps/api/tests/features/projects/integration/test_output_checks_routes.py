"""Checked marks over HTTP (spec B6): ``GET`` and ``PUT …/projects/{p}/output-checks``.

Reading a mark takes ``view_project`` and ``view_runs``; writing one takes
``edit_project``. A Project of another Workspace is not found. Unmarking is a ``PUT``
naming no reading, never a DELETE, and the marks name who checked them.
"""

from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from datetime import timedelta
from types import TracebackType
from typing import Self
from uuid import UUID

import pytest
from fastapi import FastAPI
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.features.projects.dependencies import output_check_service
from grafy_api.features.projects.router import router
from grafy_api.shared.auth_dependencies import (
    identity_service,
    identity_uow_factory,
    workspace_actor,
)
from grafy_api.shared.project_scope import project_in_workspace
from grafy_client import GrafyClient, wire
from grafy_core.application.output_checks import OutputCheckService
from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.identity import (
    ActorContext,
    User,
    WorkspaceAccess,
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspacePatPrincipal,
    WorkspaceRole,
)
from grafy_core.domain.projects import Project
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_testkit.api.sdk import asgi_client

WORKSPACE = UUID(int=0x901)
OTHER_WORKSPACE = UUID(int=0x902)
ANNA = User(display_name="Anna Nowak", email="anna@example.com")
FORMER = User(display_name="Gone", email="gone@example.com")
PROJECT = Project(workspace_id=WORKSPACE, name="Parish letters")
READING = UUID(int=0xA1)
NEW_READING = UUID(int=0xA2)


class Identity:
    role = WorkspaceRole.EDITOR

    async def authorize(
        self,
        *,
        actor: ActorContext,
        workspace_id: UUID,
        capability: WorkspaceCapability,
    ) -> WorkspaceAccess:
        access = WorkspaceAccess(
            actor=actor,
            workspace_id=workspace_id,
            membership=WorkspaceMembership(
                workspace_id=workspace_id, user_id=actor.user_id, role=self.role
            ),
        )
        access.require(capability)
        return access


@dataclass
class _Directory:
    users: dict[UUID, User]
    members: set[UUID]

    async def list_members_with_users(
        self,
        workspace_id: UUID,
        *,
        active_only: bool = False,
        user_ids: frozenset[UUID] | None = None,
    ) -> list[tuple[User, WorkspaceMembership]]:
        memberships = await self.list_memberships(workspace_id)
        return [
            (self.users[m.user_id], m)
            for m in sorted(memberships, key=lambda member: member.user_id)
            if m.user_id in self.users
            and (not active_only or m.is_active)
            and (user_ids is None or m.user_id in user_ids)
        ]

    async def list_memberships(self, workspace_id: UUID) -> list[WorkspaceMembership]:
        return [
            WorkspaceMembership(
                workspace_id=workspace_id, user_id=user_id, role=WorkspaceRole.EDITOR
            )
            for user_id in sorted(self.members, key=str)
        ]

    async def get_user(self, user_id: UUID) -> User | None:
        return self.users.get(user_id)


@dataclass
class _IdentityUnitOfWork:
    identity: _Directory

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        return None


async def _project_in_workspace(workspace_id: UUID, project_id: UUID) -> Project:
    if workspace_id != PROJECT.workspace_id or project_id != PROJECT.id:
        raise NotFoundError("Project", str(project_id))
    return PROJECT


@dataclass
class Checks:
    client: GrafyClient
    app: FastAPI
    identity: Identity
    actor: ActorContext = field(default_factory=lambda: ActorContext(user_id=ANNA.id))

    def path(self, workspace_id: UUID = WORKSPACE) -> str:
        return f"/v1/workspaces/{workspace_id}/projects/{PROJECT.id}/output-checks"

    def use_token(self, *capabilities: WorkspaceCapability) -> None:
        self.app.dependency_overrides[workspace_actor] = lambda: WorkspacePatPrincipal(
            actor=self.actor,
            workspace_id=WORKSPACE,
            capabilities=frozenset(capabilities),
            token_id=UUID(int=0x999),
        )


@pytest.fixture
async def checks() -> AsyncIterator[Checks]:
    uow = InMemoryUnitOfWork()
    service = OutputCheckService(lambda: uow)
    directory = _Directory(users={ANNA.id: ANNA, FORMER.id: FORMER}, members={ANNA.id})
    identity = Identity()
    app = FastAPI()
    app.include_router(router, prefix="/v1")
    app.dependency_overrides[output_check_service] = lambda: service
    app.dependency_overrides[identity_service] = lambda: identity
    app.dependency_overrides[identity_uow_factory] = lambda: (
        lambda: _IdentityUnitOfWork(directory)
    )
    app.dependency_overrides[project_in_workspace] = _project_in_workspace
    register_http_error_handlers(app)
    async with asgi_client(app) as client:
        state = Checks(client, app, identity)
        app.dependency_overrides[workspace_actor] = lambda: state.actor
        yield state


async def test_a_mark_is_read_back_naming_who_checked_it(checks: Checks) -> None:
    written = await checks.client.endpoints.projects.put_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        body=wire.PutOutputChecksRequest(
            graph_id="main",
            node_id="read",
            port="text",
            items=[
                wire.OutputCheckWriteItem(item_key="scan-2", seen_artifact_id=READING)
            ],
        ),
    )

    assert written.status_code == 204, written.text
    listing = await checks.client.endpoints.projects.list_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        graph_id="main",
        node_id="read",
        port="text",
    )

    assert listing.status_code == 200, listing.text
    [mark] = listing.data.checks
    assert mark.item_key == "scan-2"
    assert mark.seen_artifact_id == READING
    assert mark.source_sequence_id is None
    assert mark.checked_by is not None
    assert mark.checked_by.id == ANNA.id
    assert mark.checked_by.display_name == "Anna Nowak"
    assert mark.checked_at.utcoffset() == timedelta(0)


async def test_a_former_member_keeps_their_id_and_no_name(checks: Checks) -> None:
    checks.actor = ActorContext(user_id=FORMER.id)
    await checks.client.endpoints.projects.put_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        body=wire.PutOutputChecksRequest(
            graph_id="main",
            node_id="read",
            port="text",
            items=[
                wire.OutputCheckWriteItem(item_key="whole", seen_artifact_id=READING)
            ],
        ),
    )

    listing = await checks.client.endpoints.projects.list_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        graph_id="main",
        node_id="read",
        port="text",
    )

    assert listing.status_code == 200, listing.text
    [mark] = listing.data.checks

    assert mark.checked_by is not None
    assert mark.checked_by.id == FORMER.id
    assert mark.checked_by.display_name is None


async def test_a_put_naming_no_reading_is_the_way_back(checks: Checks) -> None:
    await checks.client.endpoints.projects.put_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        body=wire.PutOutputChecksRequest(
            graph_id="main",
            node_id="read",
            port="text",
            items=[
                wire.OutputCheckWriteItem(item_key="scan-1", seen_artifact_id=READING),
                wire.OutputCheckWriteItem(item_key="scan-2", seen_artifact_id=READING),
            ],
        ),
    )

    removed = await checks.client.endpoints.projects.put_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        body=wire.PutOutputChecksRequest(
            graph_id="main",
            node_id="read",
            port="text",
            items=[wire.OutputCheckWriteItem(item_key="scan-1", seen_artifact_id=None)],
        ),
    )

    assert removed.status_code == 204, removed.text

    listing = await checks.client.endpoints.projects.list_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        graph_id="main",
        node_id="read",
        port="text",
    )

    assert listing.status_code == 200, listing.text
    remaining = listing.data.checks

    assert [mark.item_key for mark in remaining] == ["scan-2"]


async def test_checking_a_new_reading_replaces_the_mark(checks: Checks) -> None:
    await checks.client.endpoints.projects.put_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        body=wire.PutOutputChecksRequest(
            graph_id="main",
            node_id="read",
            port="text",
            items=[
                wire.OutputCheckWriteItem(item_key="scan-1", seen_artifact_id=READING)
            ],
        ),
    )
    await checks.client.endpoints.projects.put_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        body=wire.PutOutputChecksRequest(
            graph_id="main",
            node_id="read",
            port="text",
            items=[
                wire.OutputCheckWriteItem(
                    item_key="scan-1", seen_artifact_id=NEW_READING
                )
            ],
        ),
    )

    listing = await checks.client.endpoints.projects.list_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        graph_id="main",
        node_id="read",
        port="text",
    )

    assert listing.status_code == 200, listing.text
    [mark] = listing.data.checks

    assert mark.seen_artifact_id == NEW_READING


async def test_a_position_mark_reports_the_list_it_was_made_on(
    checks: Checks,
) -> None:
    await checks.client.endpoints.projects.put_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        body=wire.PutOutputChecksRequest(
            graph_id="main",
            node_id="read",
            port="text",
            items=[
                wire.OutputCheckWriteItem(
                    item_key="index:3",
                    source_sequence_id="list-before-reorder",
                    seen_artifact_id=READING,
                )
            ],
        ),
    )

    listing = await checks.client.endpoints.projects.list_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        graph_id="main",
        node_id="read",
        port="text",
    )

    assert listing.status_code == 200, listing.text
    [mark] = listing.data.checks

    # A client compares this with the output's own source_sequence_id now: a list
    # read again or reordered has another, and the mark is not shown on it.
    assert mark.item_key == "index:3"
    assert mark.source_sequence_id == "list-before-reorder"


@pytest.mark.parametrize(
    "items",
    [
        [],
        [{"item_key": "index:3", "seen_artifact_id": str(READING)}],
        [
            {"item_key": "scan-1", "seen_artifact_id": str(READING)},
            {"item_key": "scan-1", "seen_artifact_id": None},
        ],
        [{"item_key": "x" * 81, "seen_artifact_id": str(READING)}],
        [
            {"item_key": f"scan-{index}", "seen_artifact_id": str(READING)}
            for index in range(501)
        ],
    ],
)
async def test_a_malformed_put_is_refused_and_writes_nothing(
    checks: Checks, items: list[dict[str, object]]
) -> None:
    response = await checks.client.raw.put(
        checks.path(WORKSPACE),
        json={"graph_id": "main", "node_id": "read", "port": "text", "items": items},
    )

    assert response.status_code == 422

    listing = await checks.client.endpoints.projects.list_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        graph_id="main",
        node_id="read",
        port="text",
    )

    assert listing.status_code == 200, listing.text
    remaining = listing.data.checks

    assert remaining == []


async def test_a_project_of_another_workspace_is_not_found(checks: Checks) -> None:
    written = await checks.client.raw.put(
        checks.path(OTHER_WORKSPACE),
        json={
            "graph_id": "main",
            "node_id": "read",
            "port": "text",
            "items": [{"item_key": "whole", "seen_artifact_id": str(READING)}],
        },
    )
    read = await checks.client.raw.get(
        checks.path(OTHER_WORKSPACE),
        params={"graph_id": "main", "node_id": "read", "port": "text"},
    )

    assert written.status_code == 404
    assert read.status_code == 404

    listing = await checks.client.endpoints.projects.list_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        graph_id="main",
        node_id="read",
        port="text",
    )

    assert listing.status_code == 200, listing.text
    remaining = listing.data.checks

    assert remaining == []


async def test_a_viewer_reads_marks_and_cannot_write_them(checks: Checks) -> None:
    await checks.client.endpoints.projects.put_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        body=wire.PutOutputChecksRequest(
            graph_id="main",
            node_id="read",
            port="text",
            items=[
                wire.OutputCheckWriteItem(item_key="whole", seen_artifact_id=READING)
            ],
        ),
    )
    checks.identity.role = WorkspaceRole.VIEWER

    refused = await checks.client.raw.put(
        checks.path(WORKSPACE),
        json={
            "graph_id": "main",
            "node_id": "read",
            "port": "text",
            "items": [{"item_key": "whole", "seen_artifact_id": None}],
        },
    )

    assert refused.status_code == 403

    listing = await checks.client.endpoints.projects.list_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        graph_id="main",
        node_id="read",
        port="text",
    )

    assert listing.status_code == 200, listing.text
    remaining = listing.data.checks

    assert [mark.item_key for mark in remaining] == ["whole"]


async def test_a_token_reads_and_writes_only_within_its_scope(checks: Checks) -> None:
    await checks.client.endpoints.projects.put_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        body=wire.PutOutputChecksRequest(
            graph_id="main",
            node_id="read",
            port="text",
            items=[
                wire.OutputCheckWriteItem(item_key="whole", seen_artifact_id=READING)
            ],
        ),
    )

    checks.use_token(WorkspaceCapability.VIEW_PROJECT)

    forbidden = await checks.client.raw.get(
        checks.path(WORKSPACE),
        params={"graph_id": "main", "node_id": "read", "port": "text"},
    )

    assert forbidden.status_code == 403

    checks.use_token(WorkspaceCapability.VIEW_PROJECT, WorkspaceCapability.VIEW_RUNS)

    allowed = await checks.client.endpoints.projects.list_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        graph_id="main",
        node_id="read",
        port="text",
    )

    assert allowed.status_code == 200
    refused = await checks.client.raw.put(
        checks.path(WORKSPACE),
        json={
            "graph_id": "main",
            "node_id": "read",
            "port": "text",
            "items": [{"item_key": "whole", "seen_artifact_id": None}],
        },
    )
    assert refused.status_code == 403

    checks.use_token(WorkspaceCapability.EDIT_PROJECT)
    allowed = await checks.client.endpoints.projects.put_output_checks(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        body=wire.PutOutputChecksRequest(
            graph_id="main",
            node_id="read",
            port="text",
            items=[wire.OutputCheckWriteItem(item_key="whole", seen_artifact_id=None)],
        ),
    )
    assert allowed.status_code == 204, allowed.text
