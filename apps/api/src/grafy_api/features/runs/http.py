"""Project Run responses with batched starter names."""

from collections.abc import Callable, Iterable
from uuid import UUID

from fastapi import HTTPException, status
from grafy_core.domain.runs import Run
from grafy_core.ports.identity import IdentityUnitOfWorkPort

from grafy_api.shared.display_names import member_display_names

from grafy_api.features.runs.contracts import RunRejectedError
from grafy_api.features.runs.schemas import RunResponse, RunStarterResponse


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
    include_sources: bool,
) -> list[RunResponse]:
    """``runs`` as responses, each naming who started it."""

    starters = await run_starters(uow_factory, workspace_id=workspace_id, runs=runs)
    return [
        RunResponse.from_run(
            run,
            include_sources=include_sources,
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
    *,
    include_sources: bool,
) -> RunResponse:
    """One Run as a response, naming who started it."""

    (response,) = await run_responses(
        uow_factory,
        workspace_id=run.workspace_id,
        runs=[run],
        include_sources=include_sources,
    )
    return response


def rejection_detail(exc: RunRejectedError) -> dict[str, object]:
    """The stable code, the human message, and the node or field when one is named."""

    detail: dict[str, object] = {"code": exc.code, "message": str(exc)}
    if exc.node_id is not None:
        detail["node_id"] = exc.node_id
    if exc.field is not None:
        detail["field"] = exc.field
    return detail


def rejected(exc: RunRejectedError) -> HTTPException:
    """A rejected Run as 422, with the machine-readable code the service chose.

    ``code`` is the stable half, one of the slugs :class:`RunRejectedError` lists.
    The message is for a human and may be reworded, so a client branches on the code
    alone. When a rejection points at one node (and optionally one config field),
    ``node_id`` and ``field`` are included so the client can link directly to
    that step.
    """

    return HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail=rejection_detail(exc),
    )
