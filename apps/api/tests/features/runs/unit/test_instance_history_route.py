"""Output history over HTTP (spec B7): ``GET …/projects/{p}/instance-history``.

Reading it takes ``view_runs`` and ``view_artifacts``, as ``instance-result`` does.
A Project of another Workspace is not found. ``current`` marks the output
``instance-result`` shows now, never the newest entry, and the entries name who
started the Run that produced them.
"""

from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from datetime import UTC, datetime
from types import TracebackType
from typing import Self
from uuid import UUID

import pytest
from fastapi import FastAPI
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.features.runs.contracts import InstanceStateSnapshot, RunRejectedError
from grafy_api.features.runs.dependencies import run_service
from grafy_api.features.runs.router import router
from grafy_api.shared.auth_dependencies import (
    identity_service,
    identity_uow_factory,
    workspace_actor,
)
from grafy_api.shared.project_scope import project_in_workspace
from grafy_client import GrafyClient, wire
from grafy_client.errors import error_body
from grafy_core.artifacts import ArtifactRef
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
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.results import InstanceHistoryEntry, StoredResult
from grafy_core.kernel.state import InstanceState
from grafy_testkit.api.sdk import asgi_client

WORKSPACE = UUID(int=0x901)
OTHER_WORKSPACE = UUID(int=0x902)
ANNA = User(display_name="Anna Nowak", email="anna@example.com")
FORMER = User(display_name="Gone", email="gone@example.com")
PROJECT = Project(workspace_id=WORKSPACE, name="Parish letters")
RUN_ONE = UUID(int=0xB1)
RUN_TWO = UUID(int=0xB2)
OLD = "a" * 64
NEW = "b" * 64
T1 = datetime(2026, 12, 1, 10, tzinfo=UTC)
T2 = datetime(2026, 12, 1, 11, tzinfo=UTC)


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
class _Runs:
    """The two outputs of ``read``: ``NEW`` by Anna, then ``OLD`` by a former member."""

    shown: str | None = NEW
    asked: list[tuple[InstanceKey, int]] = field(
        default_factory=list[tuple[InstanceKey, int]]
    )

    async def instance_history(
        self,
        *,
        workspace_id: UUID,
        project_id: UUID,
        key: InstanceKey,
        limit: int,
    ) -> tuple[
        InstanceStateSnapshot, list[tuple[InstanceHistoryEntry, StoredResult | None]]
    ]:
        assert (workspace_id, project_id) == (WORKSPACE, PROJECT.id)
        self.asked.append((key, limit))
        if key.node_id != "read":
            raise RunRejectedError("unknown_target", "not an instance")
        snapshot = InstanceStateSnapshot(
            key=key,
            state=InstanceState.FRESH,
            fingerprint=self.shown or NEW,
            last_result_fingerprint=self.shown,
        )
        newest = InstanceHistoryEntry(
            id=UUID(int=2),
            instance=key,
            fingerprint=NEW,
            recorded_at=T2,
            run_id=RUN_TWO,
            started_by_user_id=ANNA.id,
            settings={
                "operator_id": "ocr.read",
                "operator_version": 1,
                "config": {"language": "pl"},
                "engines": [],
            },
        )
        oldest = InstanceHistoryEntry(
            id=UUID(int=1),
            instance=key,
            fingerprint=OLD,
            recorded_at=T1,
            run_id=RUN_ONE,
            started_by_user_id=FORMER.id,
            settings=None,
        )
        return snapshot, [
            (
                newest,
                StoredResult(
                    fingerprint=NEW,
                    outputs={
                        "text": ArtifactRef(
                            artifact_id=UUID(int=194),
                            artifact_type="scalar.text",
                            schema_version=1,
                        )
                    },
                    created_at=T1,
                ),
            ),
            (
                oldest,
                StoredResult(
                    fingerprint=OLD,
                    outputs={
                        "text": ArtifactRef(
                            artifact_id=UUID(int=193),
                            artifact_type="scalar.text",
                            schema_version=1,
                        )
                    },
                    created_at=T1,
                ),
            ),
        ]


@dataclass
class History:
    client: GrafyClient
    app: FastAPI
    identity: Identity
    runs: _Runs
    actor: ActorContext = field(default_factory=lambda: ActorContext(user_id=ANNA.id))

    def use_token(self, *capabilities: WorkspaceCapability) -> None:
        self.app.dependency_overrides[workspace_actor] = lambda: WorkspacePatPrincipal(
            actor=self.actor,
            workspace_id=WORKSPACE,
            capabilities=frozenset(capabilities),
            token_id=UUID(int=0x999),
        )


@pytest.fixture
async def history() -> AsyncIterator[History]:
    runs = _Runs()
    directory = _Directory(users={ANNA.id: ANNA, FORMER.id: FORMER}, members={ANNA.id})
    identity = Identity()
    app = FastAPI()
    app.include_router(router, prefix="/v1")
    app.dependency_overrides[run_service] = lambda: runs
    app.dependency_overrides[identity_service] = lambda: identity
    app.dependency_overrides[identity_uow_factory] = lambda: (
        lambda: _IdentityUnitOfWork(directory)
    )
    app.dependency_overrides[project_in_workspace] = _project_in_workspace
    register_http_error_handlers(app)
    async with asgi_client(app) as client:
        state = History(client, app, identity, runs)
        app.dependency_overrides[workspace_actor] = lambda: state.actor
        yield state


async def test_entries_come_newest_first_with_who_ran_them_and_their_output(
    history: History,
) -> None:
    response = await history.client.endpoints.runs.get_instance_history(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        graph_id="main",
        node_id="read",
    )

    assert response.status_code == 200, response.text
    newest, oldest = response.data.entries
    assert newest.fingerprint == NEW
    assert newest.run_id == RUN_TWO
    assert newest.started_by is not None
    assert newest.started_by.id == ANNA.id
    assert newest.started_by.display_name == "Anna Nowak"
    assert newest.settings is not None
    assert newest.settings["config"] == {"language": "pl"}
    assert newest.outputs is not None
    output = newest.outputs["text"]
    assert isinstance(output, wire.ArtifactRef)
    assert output.artifact_id == UUID(int=0xC2)
    assert newest.current is True
    # A former member keeps their id and no name.
    assert oldest.started_by is not None
    assert oldest.started_by.id == FORMER.id
    assert oldest.started_by.display_name is None
    assert oldest.settings is None
    assert oldest.current is False
    assert history.runs.asked == [
        (
            InstanceKey(
                project_id=str(PROJECT.id),
                graph_id="main",
                call_path=(),
                node_id="read",
            ),
            20,
        )
    ]


async def test_current_follows_the_output_shown_not_the_newest_entry(
    history: History,
) -> None:
    # An Undo pointed the step back at its older output without a Run.
    history.runs.shown = OLD

    response = await history.client.endpoints.runs.get_instance_history(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        graph_id="main",
        node_id="read",
    )

    newest, oldest = response.data.entries

    assert (newest.current, oldest.current) == (False, True)


async def test_a_callee_instance_and_a_limit_reach_the_service(
    history: History,
) -> None:
    response = await history.client.endpoints.runs.get_instance_history(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        graph_id="main",
        node_id="read",
        call_path=["call-1", "call-2"],
        limit=5,
    )

    assert response.status_code == 200, response.text
    assert history.runs.asked == [
        (
            InstanceKey(
                project_id=str(PROJECT.id),
                graph_id="main",
                call_path=("call-1", "call-2"),
                node_id="read",
            ),
            5,
        )
    ]


@pytest.mark.parametrize("limit", [0, 21])
async def test_a_limit_outside_one_to_twenty_is_refused(
    history: History, limit: int
) -> None:
    response = await history.client.raw.get(
        f"/v1/workspaces/{WORKSPACE}/projects/{PROJECT.id}/instance-history",
        params={"graph_id": "main", "node_id": "read", "limit": limit},
    )

    assert response.status_code == 422
    assert history.runs.asked == []


async def test_an_unknown_instance_is_refused_with_its_code(history: History) -> None:
    response = await history.client.raw.get(
        f"/v1/workspaces/{WORKSPACE}/projects/{PROJECT.id}/instance-history",
        params={"graph_id": "main", "node_id": "nowhere"},
    )

    assert response.status_code == 422
    body = error_body(response)
    assert body.model_extra is not None
    assert body.model_extra["rejection_code"] == "unknown_target"


async def test_a_project_of_another_workspace_is_not_found(history: History) -> None:
    response = await history.client.raw.get(
        f"/v1/workspaces/{OTHER_WORKSPACE}/projects/{PROJECT.id}/instance-history",
        params={"graph_id": "main", "node_id": "read"},
    )

    assert response.status_code == 404
    assert history.runs.asked == []


async def test_a_viewer_reads_the_history(history: History) -> None:
    history.identity.role = WorkspaceRole.VIEWER

    allowed = await history.client.endpoints.runs.get_instance_history(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        graph_id="main",
        node_id="read",
    )

    assert allowed.status_code == 200


async def test_a_token_needs_both_view_runs_and_view_artifacts(
    history: History,
) -> None:
    history.use_token(WorkspaceCapability.VIEW_PROJECT, WorkspaceCapability.VIEW_RUNS)

    forbidden = await history.client.raw.get(
        f"/v1/workspaces/{WORKSPACE}/projects/{PROJECT.id}/instance-history",
        params={"graph_id": "main", "node_id": "read"},
    )

    assert forbidden.status_code == 403

    history.use_token(
        WorkspaceCapability.VIEW_PROJECT, WorkspaceCapability.VIEW_ARTIFACTS
    )

    forbidden = await history.client.raw.get(
        f"/v1/workspaces/{WORKSPACE}/projects/{PROJECT.id}/instance-history",
        params={"graph_id": "main", "node_id": "read"},
    )

    assert forbidden.status_code == 403

    history.use_token(
        WorkspaceCapability.VIEW_PROJECT,
        WorkspaceCapability.VIEW_RUNS,
        WorkspaceCapability.VIEW_ARTIFACTS,
    )

    allowed = await history.client.endpoints.runs.get_instance_history(
        workspace_id=WORKSPACE,
        project_id=PROJECT.id,
        graph_id="main",
        node_id="read",
    )

    assert allowed.status_code == 200
