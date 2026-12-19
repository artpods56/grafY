"""Who started each Run, named on the server (see ``grafy_api.shared.display_names``)."""

from collections.abc import Callable, Iterable
from uuid import UUID

from grafy_core.domain.runs import Run
from grafy_core.ports.identity import IdentityUnitOfWorkPort

from grafy_api.shared.display_names import member_display_names
from grafy_api.v1.routes.runs.models import RunResponse, RunStarterResponse


async def run_starters(
    uow_factory: Callable[[], IdentityUnitOfWorkPort],
    *,
    workspace_id: UUID,
    runs: Iterable[Run],
) -> dict[UUID, RunStarterResponse]:
    """The starter of each of ``runs``, by user id, in one identity read."""

    names = await member_display_names(
        uow_factory,
        workspace_id=workspace_id,
        user_ids=(
            run.started_by_user_id for run in runs if run.started_by_user_id is not None
        ),
    )
    return {
        user_id: RunStarterResponse(id=user_id, display_name=display_name)
        for user_id, display_name in names.items()
    }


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
