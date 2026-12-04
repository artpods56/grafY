"""Who started each Run, named on the server.

A Runs list says who started each Run, and anyone who may view Runs may read
that: listing the Workspace's members is the owner's alone, so the names are
resolved here instead of by the client. A starter who is still a member of the
Workspace is named the way the Project room names them; a former member keeps
their id and no name, and a client calls them a former member.
"""

from collections.abc import Callable, Iterable
from uuid import UUID

from grafy_core.domain.runs import Run
from grafy_core.ports.identity import IdentityUnitOfWorkPort

from grafy_api.realtime.protocol import bounded_display_name
from grafy_api.v1.routes.runs.models import RunResponse, RunStarterResponse


async def run_starters(
    uow_factory: Callable[[], IdentityUnitOfWorkPort],
    *,
    workspace_id: UUID,
    runs: Iterable[Run],
) -> dict[UUID, RunStarterResponse]:
    """The starter of each of ``runs``, by user id, in one identity read."""

    starter_ids = {
        run.started_by_user_id for run in runs if run.started_by_user_id is not None
    }
    if not starter_ids:
        return {}
    starters: dict[UUID, RunStarterResponse] = {}
    async with uow_factory() as uow:
        members = {
            membership.user_id
            for membership in await uow.identity.list_memberships(workspace_id)
            if membership.is_active
        }
        for user_id in sorted(starter_ids, key=str):
            display_name = None
            if user_id in members:
                user = await uow.identity.get_user(user_id)
                if user is not None:
                    display_name = bounded_display_name(
                        user.display_name, user.email or ""
                    )
            starters[user_id] = RunStarterResponse(
                id=user_id, display_name=display_name
            )
    return starters


async def run_responses(
    uow_factory: Callable[[], IdentityUnitOfWorkPort],
    *,
    workspace_id: UUID,
    runs: list[Run],
) -> list[RunResponse]:
    """``runs`` as responses, each naming who started it."""

    starters = await run_starters(uow_factory, workspace_id=workspace_id, runs=runs)
    return [
        RunResponse.from_run(
            run,
            started_by=(
                None
                if run.started_by_user_id is None
                else starters[run.started_by_user_id]
            ),
        )
        for run in runs
    ]


async def run_response(
    uow_factory: Callable[[], IdentityUnitOfWorkPort],
    run: Run,
) -> RunResponse:
    """One Run as a response, naming who started it."""

    (response,) = await run_responses(
        uow_factory, workspace_id=run.workspace_id, runs=[run]
    )
    return response


__all__ = ["run_response", "run_responses", "run_starters"]
