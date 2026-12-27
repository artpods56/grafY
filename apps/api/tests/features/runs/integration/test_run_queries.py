"""The Runs list over HTTP: who started each Run, one Graph's Runs, and paging.

The Runs panel names who started each Run without the members list, which only
an owner may read, so the names come with the Runs. A former member keeps their
id and no name. ``graph_id`` keeps one Graph's Runs and ``before`` pages back
from the last Run a client holds.
"""

from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace, TracebackType
from typing import Self
from uuid import UUID

import pytest
from fastapi import FastAPI
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.features.runs.dependencies import run_service
from grafy_api.features.runs.router import router
from grafy_api.shared.auth_dependencies import (
    identity_service,
    identity_uow_factory,
    workspace_actor,
)
from grafy_api.shared.project_scope import project_in_workspace
from grafy_client import ApiResponse, GrafyClient, wire
from grafy_core.domain.identity import (
    ActorContext,
    User,
    WorkspaceAccess,
    WorkspaceCapability,
    WorkspaceMembership,
    WorkspaceRole,
)
from grafy_core.domain.runs import Run, RunStatus, RunStep
from grafy_testkit.api.run_harness import (
    PROJECT_ID,
    WORKSPACE_ID,
    RunServiceHarness,
    harness,
    main_graph,
)
from grafy_testkit.api.sdk import asgi_client

MEMBER = UUID(int=0xA1)
FORMER = UUID(int=0xA2)
VIEWER = UUID(int=0xA3)
NOON = datetime(2026, 12, 1, 12, tzinfo=UTC)


class Identity:
    """Authorizes a viewer: anyone who may view Runs may read who started them."""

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
                workspace_id=workspace_id,
                user_id=actor.user_id,
                role=WorkspaceRole.VIEWER,
            ),
        )
        access.require(capability)
        return access


@dataclass
class People:
    users: dict[UUID, User] = field(default_factory=dict[UUID, User])
    memberships: list[WorkspaceMembership] = field(
        default_factory=list[WorkspaceMembership]
    )
    reads: int = 0

    async def get_user(self, user_id: UUID) -> User | None:
        return self.users.get(user_id)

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
        self.reads += 1
        return [m for m in self.memberships if m.workspace_id == workspace_id]


@dataclass
class PeopleUnitOfWork:
    identity: People

    async def __aenter__(self) -> Self:
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        traceback: TracebackType | None,
    ) -> None:
        del exc_type, exc, traceback


def _people() -> People:
    people = People()
    people.users[MEMBER] = User(
        id=MEMBER, email="ada@example.test", display_name="Ada Lovelace"
    )
    people.users[FORMER] = User(
        id=FORMER, email="old@example.test", display_name="Gone Away"
    )
    people.memberships = [
        WorkspaceMembership(
            workspace_id=WORKSPACE_ID, user_id=MEMBER, role=WorkspaceRole.EDITOR
        ),
        WorkspaceMembership(
            workspace_id=WORKSPACE_ID,
            user_id=FORMER,
            role=WorkspaceRole.EDITOR,
            revoked_at=NOON,
        ),
    ]
    return people


type RouteSetup = tuple[GrafyClient, RunServiceHarness, People]


@pytest.fixture
async def setup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[RouteSetup]:
    service = harness(tmp_path, monkeypatch, project=main_graph())
    people = _people()
    app = FastAPI()
    app.include_router(router, prefix="/v1")
    app.dependency_overrides[run_service] = lambda: service.service
    app.dependency_overrides[project_in_workspace] = lambda: SimpleNamespace(
        workspace_id=WORKSPACE_ID, id=PROJECT_ID
    )
    app.dependency_overrides[identity_service] = Identity
    app.dependency_overrides[workspace_actor] = lambda: ActorContext(user_id=VIEWER)
    app.dependency_overrides[identity_uow_factory] = lambda: (
        lambda: PeopleUnitOfWork(people)
    )
    register_http_error_handlers(app)
    async with asgi_client(app) as client:
        yield client, service, people
    await service.close()


def _seed(
    service: RunServiceHarness,
    *,
    ident: int,
    at: datetime,
    started_by: UUID | None,
    graph_id: str = "main",
) -> str:
    row = Run(
        id=UUID(int=ident),
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        scope_graph_id=graph_id,
        status=RunStatus.SUCCEEDED,
        targets=(),
        created_at=at,
        started_by_user_id=started_by,
    )
    service.rows.insert(row)
    return str(row.id)


RUNS = f"/v1/workspaces/{WORKSPACE_ID}/projects/{PROJECT_ID}/runs"


def _starter(
    run: wire.RunResponse | wire.RunDetailResponse,
) -> dict[str, str | None] | None:
    starter = run.started_by
    if starter is None:
        return None
    return {"id": str(starter.id), "display_name": starter.display_name}


async def test_each_run_names_its_starter_and_a_former_member_has_no_name(
    setup: RouteSetup,
) -> None:
    client, service, people = setup
    by_member = _seed(service, ident=3, at=NOON, started_by=MEMBER)
    by_former = _seed(service, ident=2, at=NOON - timedelta(hours=1), started_by=FORMER)
    by_nobody = _seed(service, ident=1, at=NOON - timedelta(hours=2), started_by=None)
    again = _seed(service, ident=4, at=NOON - timedelta(hours=3), started_by=MEMBER)

    response = await client.endpoints.runs.list_runs(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID
    )

    assert response.status_code == 200
    starters = {str(run.id): _starter(run) for run in response.data.runs}
    assert starters == {
        by_member: {"id": str(MEMBER), "display_name": "Ada Lovelace"},
        by_former: {"id": str(FORMER), "display_name": None},
        by_nobody: None,
        again: {"id": str(MEMBER), "display_name": "Ada Lovelace"},
    }
    # The whole page is named in one identity read, not one per Run.
    assert people.reads == 1

    one = await client.endpoints.runs.get_run(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        run_id=UUID(by_former),
    )
    assert one.status_code == 200
    assert _starter(one.data) == {"id": str(FORMER), "display_name": None}


async def test_the_runs_list_keeps_one_graph_and_pages_back(
    setup: RouteSetup,
) -> None:
    client, service, _people_ = setup
    newest = _seed(service, ident=9, at=NOON, started_by=MEMBER)
    side = _seed(
        service,
        ident=8,
        at=NOON - timedelta(minutes=30),
        started_by=MEMBER,
        graph_id="side",
    )
    older = _seed(service, ident=7, at=NOON - timedelta(hours=1), started_by=MEMBER)
    oldest = _seed(service, ident=6, at=NOON - timedelta(hours=2), started_by=MEMBER)

    def ids(response: ApiResponse[wire.RunListResponse]) -> list[str]:
        assert response.status_code == 200, response.text
        return [str(run.id) for run in response.data.runs]

    all_runs = await client.endpoints.runs.list_runs(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
    )
    main_runs = await client.endpoints.runs.list_runs(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id="main",
    )
    older_main = await client.endpoints.runs.list_runs(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        graph_id="main",
        before=newest,
    )
    older_runs = await client.endpoints.runs.list_runs(
        workspace_id=WORKSPACE_ID,
        project_id=PROJECT_ID,
        before=side,
    )

    assert ids(all_runs) == [newest, side, older, oldest]
    assert ids(main_runs) == [newest, older, oldest]
    assert ids(older_main) == [older, oldest]
    assert ids(older_runs) == [older, oldest]


async def test_paging_from_a_run_this_project_does_not_hold_is_404(
    setup: RouteSetup,
) -> None:
    client, _service, _people_ = setup

    response = await client.raw.get(RUNS, params={"before": str(UUID(int=0xDEAD))})

    assert response.status_code == 404


async def test_active_run_estimates_only_the_same_instance(setup: RouteSetup) -> None:
    client, service, _ = setup
    prior = Run(
        WORKSPACE_ID,
        PROJECT_ID,
        (),
        MEMBER,
        created_at=NOON,
        status=RunStatus.SUCCEEDED,
        finished_at=NOON + timedelta(seconds=5),
        steps=(
            RunStep(
                0,
                "read",
                ("a",),
                "ocr",
                (),
                "succeeded",
                NOON,
                NOON + timedelta(seconds=3),
            ),
        ),
    )
    active = Run(
        WORKSPACE_ID,
        PROJECT_ID,
        (),
        MEMBER,
        created_at=NOON + timedelta(minutes=1),
        steps=(
            RunStep(0, "read", ("a",), "ocr", ()),
            RunStep(1, "read", ("b",), "ocr", (0,)),
        ),
    )
    service.rows.insert(prior)
    service.rows.insert(active)

    result = await client.endpoints.runs.get_run(
        workspace_id=WORKSPACE_ID, project_id=PROJECT_ID, run_id=active.id
    )

    first, second = result.data.steps
    assert first.expected_ms == 3000
    assert second.expected_ms is None
    assert second.needs == [0]
    assert first.started_at is None
