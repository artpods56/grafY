"""Run HTTP routes: the demand side of a Project (ADR 0020).

Every route reads the Project in its Workspace before using the Run service.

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
* ``POST /projects/{project_id}/graphs/{graph_id}/call`` invokes the public interface.
* ``POST /projects/{project_id}/graphs/{graph_id}/nodes/{node_id}/call`` computes
  one node as a tool: arguments and scalar config overrides, no Run, no pointer move.

There is no "the active execution" here: any number of Runs are active in one
Project at once, and a Run neither holds the document nor locks anyone else out.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, status
from fastapi.responses import StreamingResponse

from grafy_core.artifacts import ArtifactRefSequence
from grafy_core.domain.graph_documents import GraphOrigin
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.results import INSTANCE_HISTORY_LIMIT

from grafy_api.features.artifacts.authoring import (
    ArtifactAuthoringService,
    InvalidArtifactPayloadError,
)
from grafy_api.features.artifacts.content import ArtifactContentService
from grafy_api.shared.display_names import member_display_names

from grafy_api.runs.ports import RunRejectedError, ToolCallFailedError
from grafy_api.features.artifacts.dependencies import (
    ArtifactAuthoringDependency,
    ArtifactContentDependency,
)
from grafy_api.shared.auth_dependencies import (
    IdentityUnitOfWorkFactoryDependency,
    require_workspace_capability_dependency,
)
from grafy_api.v1.routes.runs.dependencies import (
    NodePreviewHubDependency,
    RunServiceDependency,
)
from grafy_api.shared.project_scope import ProjectScopeDependency
from grafy_api.v1.routes.runs.models import (
    CallGraphToolRequest,
    CallNodeToolArgument,
    CallNodeToolRequest,
    CallNodeToolResponse,
    InstanceHistoryEntryResponse,
    InstanceHistoryResponse,
    InstanceResultResponse,
    InstanceResultsRequest,
    InstanceStateListResponse,
    InstanceStateResponse,
    RunListResponse,
    RunResponse,
    RunStarterResponse,
    StartRunRequest,
)
from grafy_api.v1.routes.runs.starters import run_response, run_responses

router = APIRouter(prefix="/workspaces/{workspace_id}", tags=["runs"])


def _rejection_detail(exc: RunRejectedError) -> dict[str, object]:
    """The stable code, the human message, and the node or field when one is named."""

    detail: dict[str, object] = {"code": exc.code, "message": str(exc)}
    if exc.node_id is not None:
        detail["node_id"] = exc.node_id
    if exc.field is not None:
        detail["field"] = exc.field
    return detail


def _rejected(exc: RunRejectedError) -> HTTPException:
    """A rejected Run as 422, with the machine-readable code the service chose.

    ``code`` is the stable half: ``unknown_graph``, ``unknown_target``,
    ``unknown_operator``, ``invalid_document``, ``invalid_config_override``. The
    message is for a human and may be reworded, so a client branches on the code
    alone. When a rejection points at one node (and optionally one config field),
    ``node_id`` and ``field`` are included so the client can link directly to
    that step.
    """

    return HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail=_rejection_detail(exc),
    )


def _missing_call_target(exc: RunRejectedError) -> HTTPException:
    """A tool call that names no graph or no node, as 404 with the same detail."""

    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail=_rejection_detail(exc),
    )


def _tool_failed(exc: ToolCallFailedError) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail={"code": "tool_call_failed", "message": str(exc)},
    )


_MISSING_CALL_TARGET = frozenset({"unknown_graph", "unknown_target"})


@router.post("/projects/{project_id}/runs", status_code=status.HTTP_201_CREATED)
async def start_run(
    project_id: UUID,
    payload: StartRunRequest,
    project: ProjectScopeDependency,
    runs: RunServiceDependency,
    identity: IdentityUnitOfWorkFactoryDependency,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.START_RUN),
    ],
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
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_RUNS),
    ],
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
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_RUNS),
    ],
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
    return await run_response(identity, run)


@router.get("/projects/{project_id}/graphs/{graph_id}/instances")
async def list_graph_instances(
    project_id: UUID,
    graph_id: str,
    project: ProjectScopeDependency,
    runs: RunServiceDependency,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_RUNS),
    ],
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


@router.post("/projects/{project_id}/instance-results")
async def get_instance_results(
    project_id: UUID,
    project: ProjectScopeDependency,
    runs: RunServiceDependency,
    runs_access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_RUNS),
    ],
    artifacts_access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_ARTIFACTS),
    ],
    body: InstanceResultsRequest,
) -> list[InstanceResultResponse]:
    """Read root instance results in request order, including stale outputs."""
    del runs_access, artifacts_access
    keys = [
        InstanceKey(
            project_id=str(project.id),
            graph_id=body.graph_id,
            call_path=(),
            node_id=node_id,
        )
        for node_id in body.node_ids
    ]
    try:
        items = await runs.instance_results(
            workspace_id=project.workspace_id, project_id=project.id, keys=keys
        )
    except RunRejectedError as exc:
        raise _rejected(exc) from exc
    return [InstanceResultResponse.from_result(*item) for item in items]


@router.get("/projects/{project_id}/instance-result")
async def get_instance_result(
    project_id: UUID,
    project: ProjectScopeDependency,
    runs: RunServiceDependency,
    runs_access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_RUNS),
    ],
    artifacts_access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_ARTIFACTS),
    ],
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
    runs_access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_RUNS),
    ],
    artifacts_access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_ARTIFACTS),
    ],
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
    runs_access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_RUNS),
    ],
    artifacts_access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_ARTIFACTS),
    ],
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


def _artifact_ids(arguments: tuple[CallNodeToolArgument, ...]) -> tuple[UUID, ...]:
    """Every artifact id an argument carries, including each item of a sequence."""

    ids: list[UUID] = []
    for argument in arguments:
        value = argument.value
        if isinstance(value, ArtifactRefSequence):
            ids.extend(item.artifact_id for item in value.item_refs)
        elif value is not None:
            ids.append(value.artifact_id)
    return tuple(ids)


async def _origins(
    workspace_id: UUID,
    target_id: str,
    arguments: tuple[CallNodeToolArgument, ...],
    artifacts: ArtifactContentService,
    authoring: ArtifactAuthoringService,
) -> tuple[GraphOrigin, ...]:
    for artifact_id in _artifact_ids(arguments):
        if await artifacts.get(workspace_id, artifact_id) is None:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Artifact not found",
            )
    origins: list[GraphOrigin] = []
    for index, argument in enumerate(arguments):
        value = argument.value
        if value is None:
            inline = argument.inline
            assert inline is not None
            try:
                value = await authoring.tool_argument(
                    workspace_id,
                    artifact_type=inline.artifact_type,
                    schema_version=inline.schema_version,
                    payload=dict(inline.payload),
                )
            except InvalidArtifactPayloadError as exc:
                raise _rejected(
                    RunRejectedError(
                        "invalid_argument", str(exc), field=argument.to_port
                    )
                ) from exc
        origins.append(
            GraphOrigin(
                id=f"tool-arg-{index}",
                to_node=target_id,
                to_port=argument.to_port,
                to_plug=argument.to_plug,
                value=value,
                conversion_path=argument.conversion_path,
            )
        )
    return tuple(origins)


@router.post("/projects/{project_id}/graphs/{graph_id}/call")
async def call_graph_tool(
    project_id: UUID,
    graph_id: str,
    payload: CallGraphToolRequest,
    project: ProjectScopeDependency,
    runs: RunServiceDependency,
    artifacts: ArtifactContentDependency,
    authoring: ArtifactAuthoringDependency,
    view_access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_PROJECT),
    ],
    run_access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.START_RUN),
    ],
) -> CallNodeToolResponse:
    """Compute a Graph's public outputs without a Run or a placed call node."""
    del project_id, view_access, run_access
    arguments = await _origins(
        project.workspace_id, graph_id, payload.arguments, artifacts, authoring
    )
    try:
        result = await runs.call_graph(
            workspace_id=project.workspace_id,
            project_id=project.id,
            graph_id=graph_id,
            arguments=arguments,
        )
    except RunRejectedError as exc:
        if exc.code == "unknown_graph":
            raise _missing_call_target(exc) from exc
        raise _rejected(exc) from exc
    except ToolCallFailedError as exc:
        raise _tool_failed(exc) from exc
    return CallNodeToolResponse(
        fingerprint=result.fingerprint,
        outputs=dict(result.outputs),
        output_fingerprints=result.output_fingerprints,
    )


@router.post("/projects/{project_id}/graphs/{graph_id}/nodes/{node_id}/call")
async def call_node_tool(
    project_id: UUID,
    graph_id: str,
    node_id: str,
    payload: CallNodeToolRequest,
    project: ProjectScopeDependency,
    runs: RunServiceDependency,
    artifacts: ArtifactContentDependency,
    authoring: ArtifactAuthoringDependency,
    view_access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.VIEW_PROJECT),
    ],
    run_access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.START_RUN),
    ],
) -> CallNodeToolResponse:
    """Compute one node with arguments and scalar config, and record no instance.

    Both ``view_project`` and ``start_run`` are required. Every artifact the
    arguments name is read in this Workspace first: a missing id and an id that
    belongs to another Workspace are the same 404.
    """

    del project_id, view_access, run_access
    arguments = await _origins(
        project.workspace_id, node_id, payload.arguments, artifacts, authoring
    )
    try:
        result = await runs.call_tool(
            workspace_id=project.workspace_id,
            project_id=project.id,
            graph_id=graph_id,
            call_path=payload.call_path,
            node_id=node_id,
            arguments=arguments,
            config_overrides=payload.config_overrides,
        )
    except RunRejectedError as exc:
        if exc.code in _MISSING_CALL_TARGET:
            raise _missing_call_target(exc) from exc
        raise _rejected(exc) from exc
    except ToolCallFailedError as exc:
        raise _tool_failed(exc) from exc
    return CallNodeToolResponse(
        fingerprint=result.fingerprint,
        outputs=dict(result.outputs),
        output_fingerprints=result.output_fingerprints,
    )


__all__ = ["router"]
