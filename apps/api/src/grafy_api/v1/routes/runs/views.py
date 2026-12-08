"""Run HTTP routes: the demand side of a Project (ADR 0020).

Seven routes, all under one Project, and all of them read the Project before the Run
service: a Run is a demand over a document, so a request that names no Project of
this Workspace has nothing to demand.

* ``POST /projects/{project_id}/runs`` starts a Run for a Graph and its targets.
* ``GET  /projects/{project_id}/runs`` lists Runs, ``?active=true`` for the ones
  still running, which is also what the room carries in ``room.ready``;
  ``?graph_id=`` keeps one Graph's and ``?before=`` pages back from a Run.
* ``GET  /projects/{project_id}/runs/{run_id}`` reads one Run.
* ``POST /projects/{project_id}/runs/{run_id}/cancel`` withdraws one Run's demand.
* ``GET  /projects/{project_id}/graphs/{graph_id}/instances`` reads derived state.
* ``GET  /projects/{project_id}/instance-result`` reads what one instance last
  produced, which may be older than the document — that is what keeps a stale node
  showing something.
* ``GET  /projects/{project_id}/instance-history`` reads the outputs one instance
  had, newest first, each with the Run, person and settings that produced it.

There is no "the active execution" here: any number of Runs are active in one
Project at once, and a Run neither holds the document nor locks anyone else out.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, status
from fastapi.responses import StreamingResponse

from grafy_core.domain.identity import WorkspaceCapability
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.results import INSTANCE_HISTORY_LIMIT

from grafy_api.member_names import member_display_names

from grafy_api.runs.ports import RunRejectedError
from grafy_api.v1.routes.auth.dependencies import (
    IdentityUnitOfWorkFactoryDependency,
    require_workspace_capability,
)
from grafy_api.v1.routes.runs.dependencies import (
    NodePreviewHubDependency,
    ProjectScopeDependency,
    RunServiceDependency,
)
from grafy_api.v1.routes.runs.models import (
    InstanceHistoryEntryResponse,
    InstanceHistoryResponse,
    InstanceResultResponse,
    InstanceStateListResponse,
    InstanceStateResponse,
    RunListResponse,
    RunResponse,
    RunStarterResponse,
    StartRunRequest,
)
from grafy_api.v1.routes.runs.starters import run_response, run_responses

router = APIRouter(prefix="/workspaces/{workspace_id}", tags=["runs"])


def _rejected(exc: RunRejectedError) -> HTTPException:
    """A rejected Run as 422, with the machine-readable code the service chose.

    ``code`` is the stable half: ``unknown_graph``, ``unknown_target``,
    ``unknown_operator``, ``invalid_document``. The message is for a human and may
    be reworded, so a client branches on the code alone. When a rejection points
    at one node (and optionally one config field), ``node_id`` and ``field`` are
    included so the client can link directly to that step.
    """

    detail: dict[str, object] = {"code": exc.code, "message": str(exc)}
    if exc.node_id is not None:
        detail["node_id"] = exc.node_id
    if exc.field is not None:
        detail["field"] = exc.field
    return HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        detail=detail,
    )


@router.post("/projects/{project_id}/runs", status_code=status.HTTP_201_CREATED)
async def start_run(
    project_id: UUID,
    payload: StartRunRequest,
    project: ProjectScopeDependency,
    runs: RunServiceDependency,
    identity: IdentityUnitOfWorkFactoryDependency,
    access: require_workspace_capability(WorkspaceCapability.START_RUN),
) -> RunResponse:
    """Ask for a Graph's targets to become fresh, and start satisfying the demand."""

    try:
        run = await runs.start(
            workspace_id=project.workspace_id,
            project_id=project.id,
            graph_id=payload.graph_id,
            targets=tuple(target.to_target() for target in payload.targets),
            started_by_user_id=access.actor.user_id,
        )
    except RunRejectedError as exc:
        raise _rejected(exc) from exc
    return await run_response(identity, run)


@router.get("/projects/{project_id}/runs")
async def list_runs(
    project_id: UUID,
    project: ProjectScopeDependency,
    runs: RunServiceDependency,
    identity: IdentityUnitOfWorkFactoryDependency,
    access: require_workspace_capability(WorkspaceCapability.VIEW_RUNS),
    active: Annotated[
        bool, Query(description="Only the Runs still active in this Project.")
    ] = False,
    graph_id: Annotated[
        str | None,
        Query(min_length=1, description="Only the Runs of this Graph."),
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
        graph_id=graph_id,
        before=before,
    )
    return RunListResponse(
        runs=await run_responses(
            identity, workspace_id=project.workspace_id, runs=listed
        )
    )


@router.get("/projects/{project_id}/runs/{run_id}")
async def get_run(
    project_id: UUID,
    run_id: UUID,
    project: ProjectScopeDependency,
    runs: RunServiceDependency,
    identity: IdentityUnitOfWorkFactoryDependency,
    access: require_workspace_capability(WorkspaceCapability.VIEW_RUNS),
) -> RunResponse:
    run = await runs.get_run(
        workspace_id=project.workspace_id,
        project_id=project.id,
        run_id=run_id,
    )
    return await run_response(identity, run)


@router.post("/projects/{project_id}/runs/{run_id}/cancel")
async def cancel_run(
    project_id: UUID,
    run_id: UUID,
    project: ProjectScopeDependency,
    runs: RunServiceDependency,
    identity: IdentityUnitOfWorkFactoryDependency,
    access: require_workspace_capability(WorkspaceCapability.CANCEL_RUN),
) -> RunResponse:
    """Withdraw one Run's demand; a computation another Run still needs goes on."""

    run = await runs.cancel(
        workspace_id=project.workspace_id,
        project_id=project.id,
        run_id=run_id,
    )
    return await run_response(identity, run)


@router.get("/projects/{project_id}/graphs/{graph_id}/instances")
async def list_graph_instances(
    project_id: UUID,
    graph_id: str,
    project: ProjectScopeDependency,
    runs: RunServiceDependency,
    access: require_workspace_capability(WorkspaceCapability.VIEW_RUNS),
) -> InstanceStateListResponse:
    """Derived state for every instance of one Graph: fresh, queued, running,
    failed or stale. Nothing here is stored; it is read off the document, the
    result store and what this API owner has in flight."""

    try:
        snapshots = await runs.instance_states(
            workspace_id=project.workspace_id,
            project_id=project.id,
            graph_id=graph_id,
        )
    except RunRejectedError as exc:
        raise _rejected(exc) from exc
    return InstanceStateListResponse(
        instances=[
            InstanceStateResponse.from_snapshot(snapshot) for snapshot in snapshots
        ]
    )


@router.get("/projects/{project_id}/instance-result")
async def get_instance_result(
    project_id: UUID,
    project: ProjectScopeDependency,
    runs: RunServiceDependency,
    runs_access: require_workspace_capability(WorkspaceCapability.VIEW_RUNS),
    artifacts_access: require_workspace_capability(WorkspaceCapability.VIEW_ARTIFACTS),
    graph_id: Annotated[str, Query(min_length=1)],
    node_id: Annotated[str, Query(min_length=1)],
    call_path: Annotated[
        tuple[str, ...],
        Query(
            description=(
                "The call path of the callee, one repeated parameter per call node, "
                "in call order. Empty for an instance of the root Graph."
            )
        ),
    ] = (),
) -> InstanceResultResponse:
    """One instance's state and the last result it produced, possibly stale.

    Outputs are artifact references and inline values, so this route demands
    ``view_artifacts`` as well as ``view_runs``: the first says you may see that an
    instance ran, the second that you may read what it handed back. Both go through
    ``require_workspace_capability`` rather than one check plus ``access.require``,
    because a Personal Access Token's scope is only consulted on that path — a
    narrower token must not reach outputs its scope leaves out.
    """

    del runs_access, artifacts_access
    key = InstanceKey(
        project_id=str(project.id),
        graph_id=graph_id,
        call_path=tuple(call_path),
        node_id=node_id,
    )
    try:
        snapshot, result = await runs.instance_result(
            workspace_id=project.workspace_id,
            project_id=project.id,
            key=key,
        )
    except RunRejectedError as exc:
        raise _rejected(exc) from exc
    return InstanceResultResponse.from_result(snapshot, result)


@router.get("/projects/{project_id}/instance-history")
async def get_instance_history(
    project_id: UUID,
    project: ProjectScopeDependency,
    runs: RunServiceDependency,
    identity: IdentityUnitOfWorkFactoryDependency,
    runs_access: require_workspace_capability(WorkspaceCapability.VIEW_RUNS),
    artifacts_access: require_workspace_capability(WorkspaceCapability.VIEW_ARTIFACTS),
    graph_id: Annotated[str, Query(min_length=1)],
    node_id: Annotated[str, Query(min_length=1)],
    call_path: Annotated[
        tuple[str, ...],
        Query(
            description=(
                "The call path of the callee, one repeated parameter per call node, "
                "in call order. Empty for an instance of the root Graph."
            )
        ),
    ] = (),
    limit: Annotated[int, Query(ge=1, le=INSTANCE_HISTORY_LIMIT)] = (
        INSTANCE_HISTORY_LIMIT
    ),
) -> InstanceHistoryResponse:
    """The outputs one instance had, newest first, and which one it shows now.

    An entry is recorded when a computation moves the instance to an output it
    has not had among its last 20; pointing back at an earlier output (an Undo,
    a value set back) records nothing, and that earlier entry becomes ``current``.
    ``current`` is the output ``instance-result`` shows, never "the newest row".
    The outputs are artifact references and inline values, so this route takes
    ``view_artifacts`` as well as ``view_runs``, as ``instance-result`` does.
    """

    del runs_access, artifacts_access
    key = InstanceKey(
        project_id=str(project.id),
        graph_id=graph_id,
        call_path=tuple(call_path),
        node_id=node_id,
    )
    try:
        snapshot, entries = await runs.instance_history(
            workspace_id=project.workspace_id,
            project_id=project.id,
            key=key,
            limit=limit,
        )
    except RunRejectedError as exc:
        raise _rejected(exc) from exc
    names = await member_display_names(
        identity,
        workspace_id=project.workspace_id,
        user_ids=(
            entry.started_by_user_id
            for entry, _ in entries
            if entry.started_by_user_id is not None
        ),
    )
    return InstanceHistoryResponse(
        entries=[
            InstanceHistoryEntryResponse.from_entry(
                entry,
                result,
                started_by=(
                    None
                    if entry.started_by_user_id is None
                    else RunStarterResponse(
                        id=entry.started_by_user_id,
                        display_name=names[entry.started_by_user_id],
                    )
                ),
                current_fingerprint=snapshot.last_result_fingerprint,
            )
            for entry, result in entries
        ]
    )


@router.get("/projects/{project_id}/graphs/{graph_id}/nodes/{node_id}/preview-stream")
async def stream_node_preview(
    project_id: UUID,
    graph_id: str,
    node_id: str,
    project: ProjectScopeDependency,
    previews: NodePreviewHubDependency,
    runs_access: require_workspace_capability(WorkspaceCapability.VIEW_RUNS),
    artifacts_access: require_workspace_capability(WorkspaceCapability.VIEW_ARTIFACTS),
) -> StreamingResponse:
    """Opt-in Server-Sent Events stream of ephemeral live preview frames for one node.

    Replays the bounded in-memory ring buffer for the node's latest computation
    and streams new frames as the node or its connected service providers emit
    them. Requires both ``view_runs`` and ``view_artifacts`` because frames may
    show cropped image regions or prompt text derived from workspace artifacts.
    """

    del project_id, runs_access, artifacts_access
    return StreamingResponse(
        previews.subscribe(
            workspace_id=project.workspace_id,
            project_id=project.id,
            graph_id=graph_id,
            node_id=node_id,
        ),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


__all__ = ["router"]
