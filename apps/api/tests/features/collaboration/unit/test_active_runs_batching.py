from unittest.mock import Mock, patch
from uuid import uuid4

from grafy_api.features.collaboration.router import (
    _active_runs,  # pyright: ignore[reportPrivateUsage]
)
from grafy_api.features.runs.contracts import RunAccess
from grafy_api.realtime.protocol import ActorPresentation, actor_display_color
from grafy_core.domain.identity import User, WorkspaceRole
from grafy_core.domain.runs import Run
from grafy_testkit.fakes.projects import (
    IdentityDirectory,
    ProjectStore,
    ProjectTestUnitOfWork,
    new_member,
)


async def test_active_runs_resolve_distinct_starters_once_in_run_order() -> None:
    directory = IdentityDirectory()
    workspace, member = new_member(directory, display_name="Ada", slug="team")
    former = directory.add_user(User(email="grace@example.test"))
    directory.grant(
        workspace_id=workspace.id, user_id=former.id, role=WorkspaceRole.EDITOR
    )
    directory.revoke(workspace_id=workspace.id, user_id=former.id)
    missing_id = uuid4()
    project_id = uuid4()
    listed = [
        Run(
            workspace_id=workspace.id,
            project_id=project_id,
            scope_graph_id="main",
            targets=(),
            started_by_user_id=user_id,
        )
        for user_id in (member.id, None, former.id, missing_id, member.id)
    ]
    runs = Mock(spec=RunAccess)
    runs.list_runs.return_value = listed
    uow = ProjectTestUnitOfWork(ProjectStore(directory))
    uow_factory = Mock(return_value=uow)

    with patch.object(
        uow.identity, "get_users", wraps=uow.identity.get_users
    ) as get_users:
        summaries = await _active_runs(runs, workspace.id, project_id, uow_factory)

    runs.list_runs.assert_awaited_once_with(
        workspace_id=workspace.id, project_id=project_id, active_only=True
    )
    uow_factory.assert_called_once_with()
    get_users.assert_awaited_once_with(frozenset({member.id, former.id, missing_id}))
    assert [summary.run_id for summary in summaries] == [run.id for run in listed]
    ada = ActorPresentation(
        actor_id=member.id, display_name="Ada", color=actor_display_color(member.id)
    )
    assert [summary.starter for summary in summaries] == [
        ada,
        None,
        ActorPresentation(
            actor_id=former.id,
            display_name="grace",
            color=actor_display_color(former.id),
        ),
        ActorPresentation(
            actor_id=missing_id,
            display_name="collaborator",
            color=actor_display_color(missing_id),
        ),
        ada,
    ]


async def test_active_runs_without_starters_skip_identity_lookup() -> None:
    workspace_id, project_id = uuid4(), uuid4()
    runs = Mock(spec=RunAccess)
    runs.list_runs.return_value = [
        Run(
            workspace_id=workspace_id,
            project_id=project_id,
            scope_graph_id=graph_id,
            targets=(),
            started_by_user_id=None,
        )
        for graph_id in ("first", "second")
    ]
    uow_factory = Mock()

    summaries = await _active_runs(runs, workspace_id, project_id, uow_factory)

    uow_factory.assert_not_called()
    assert [summary.starter for summary in summaries] == [None, None]
