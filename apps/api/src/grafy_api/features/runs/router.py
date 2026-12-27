"""Run HTTP routes: the demand side of a Project (ADR 0020).

Every route reads the Project in its Workspace before using the Run service.

* ``POST /projects/{project_id}/runs`` starts a Run of steps, of one Graph or of
  the whole canvas, and names the steps it left out.
* ``GET  /projects/{project_id}/runs`` lists Runs, ``?active=true`` for the ones
  still running, which is also what the room carries in ``room.ready``;
  ``?graph_id=`` keeps those started for one Graph and ``?before=`` pages back from a Run.
* ``GET  /projects/{project_id}/runs/{run_id}`` reads one Run.
* ``POST /projects/{project_id}/runs/{run_id}/cancel`` withdraws one Run's demand.
* ``GET  /projects/{project_id}/instances`` reads derived state.
* ``GET  /projects/{project_id}/instance-result`` reads what one instance last
  produced, which may be older than the document — that is what keeps a stale node
  showing something.
* ``GET  /projects/{project_id}/instance-history`` reads the outputs one instance
  had, newest first, each with the Run, person and settings that produced it.
* ``POST /projects/{project_id}/graphs/{graph_id}/call`` computes the Graph's exposed outputs.
* ``POST /projects/{project_id}/nodes/{node_id}/call`` computes
  one node as a tool: arguments and scalar config overrides, no Run, no pointer move.

There is no "the active execution" here: any number of Runs are active in one
Project at once, and a Run neither holds the document nor locks anyone else out.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Query, status
from grafy_core.domain.identity import (
    ActorContext,
    WorkspaceAccess,
    WorkspaceCapability,
    WorkspacePatPrincipal,
)

from grafy_api.features.runs.contracts import RunRejectedError
from grafy_api.features.runs.dependencies import (
    RunServiceDependency,
)
from grafy_api.features.runs.http import run_response, run_responses
from grafy_api.features.runs.schemas import (
    RunDetailResponse,
    RunListResponse,
    RunResponse,
    StartedRunResponse,
    StartRunRequest,
)
from grafy_api.shared.auth_dependencies import (
    IdentityUnitOfWorkFactoryDependency,
    require_workspace_capability_dependency,
    workspace_actor,
)
from grafy_api.shared.project_scope import ProjectScopeDependency

from grafy_api.features.runs import calls, instances
from grafy_api.features.runs.http import rejected

router = APIRouter(prefix="/workspaces/{workspace_id}", tags=["runs"])
RunPrincipal = Annotated[ActorContext | WorkspacePatPrincipal, Depends(workspace_actor)]


def _can_view_sources(access: WorkspaceAccess, principal: RunPrincipal) -> bool:
    """Run access alone does not grant access to Library names."""
    capability = WorkspaceCapability.VIEW_ARTIFACTS
    if capability not in access.capabilities:
        return False
    return isinstance(principal, ActorContext) or capability in principal.capabilities


@router.post("/projects/{project_id}/runs", status_code=status.HTTP_201_CREATED)
async def start_run(
    project_id: UUID,
    payload: StartRunRequest,
    project: ProjectScopeDependency,
    runs: RunServiceDependency,
    identity: IdentityUnitOfWorkFactoryDependency,
    principal: RunPrincipal,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.START_RUN),
    ],
) -> StartedRunResponse:
    """Ask for steps to become fresh, and start satisfying the demand."""

    try:
        started = await runs.start(
            workspace_id=project.workspace_id,
            project_id=project.id,
            scope_graph_id=payload.graph_id,
            targets=tuple(target.to_target() for target in payload.targets),
            started_by_user_id=access.actor.user_id,
        )
    except RunRejectedError as exc:
        raise rejected(exc) from exc
    return StartedRunResponse.from_started(
        await run_response(
            identity, started.run, include_sources=_can_view_sources(access, principal)
        ),
        started.skipped_node_ids,
    )


@router.get("/projects/{project_id}/runs")
async def list_runs(
    project_id: UUID,
    project: ProjectScopeDependency,
    runs: RunServiceDependency,
    identity: IdentityUnitOfWorkFactoryDependency,
    principal: RunPrincipal,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_RUNS),
    ],
    active: Annotated[
        bool, Query(description="Only the Runs still active in this Project.")
    ] = False,
    graph_id: Annotated[
        str | None,
        Query(min_length=1, description="Only the Runs started for this Graph."),
    ] = None,
    before: Annotated[
        UUID | None,
        Query(
            description=(
                "The last Run of the page already read: the Runs after it, newest "
                "first. A Run this Project does not hold is 404."
            )
        ),
    ] = None,
) -> RunListResponse:
    listed = await runs.list_runs(
        workspace_id=project.workspace_id,
        project_id=project.id,
        active_only=active,
        scope_graph_id=graph_id,
        before=before,
    )
    return RunListResponse(
        runs=await run_responses(
            identity,
            workspace_id=project.workspace_id,
            runs=listed,
            include_sources=_can_view_sources(access, principal),
        )
    )


@router.get("/projects/{project_id}/runs/{run_id}")
async def get_run(
    project_id: UUID,
    run_id: UUID,
    project: ProjectScopeDependency,
    runs: RunServiceDependency,
    identity: IdentityUnitOfWorkFactoryDependency,
    principal: RunPrincipal,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_RUNS),
    ],
) -> RunDetailResponse:
    run = await runs.get_run(
        workspace_id=project.workspace_id,
        project_id=project.id,
        run_id=run_id,
    )
    response = await run_response(
        identity, run, include_sources=_can_view_sources(access, principal)
    )
    return RunDetailResponse(**response.model_dump(), steps=run.steps)


@router.post("/projects/{project_id}/runs/{run_id}/cancel")
async def cancel_run(
    project_id: UUID,
    run_id: UUID,
    project: ProjectScopeDependency,
    runs: RunServiceDependency,
    identity: IdentityUnitOfWorkFactoryDependency,
    principal: RunPrincipal,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.CANCEL_RUN),
    ],
) -> RunResponse:
    """Withdraw one Run's demand; a computation another Run still needs goes on."""

    run = await runs.cancel(
        workspace_id=project.workspace_id,
        project_id=project.id,
        run_id=run_id,
    )
    return await run_response(
        identity, run, include_sources=_can_view_sources(access, principal)
    )


router.include_router(instances.router)
router.include_router(calls.router)
