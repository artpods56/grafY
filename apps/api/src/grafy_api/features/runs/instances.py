"""Instance state, result history and preview streams."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query
from fastapi.responses import StreamingResponse
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.results import INSTANCE_HISTORY_LIMIT

from grafy_api.features.runs.contracts import RunRejectedError
from grafy_api.features.runs.dependencies import (
    NodePreviewHubDependency,
    RunServiceDependency,
)
from grafy_api.features.runs.schemas import (
    InstanceHistoryEntryResponse,
    InstanceHistoryResponse,
    InstanceResultResponse,
    InstanceResultsRequest,
    InstanceStateListResponse,
    InstanceStateResponse,
    RunStarterResponse,
)
from grafy_api.shared.auth_dependencies import (
    IdentityUnitOfWorkFactoryDependency,
    require_workspace_capability_dependency,
)
from grafy_api.shared.display_names import member_display_names
from grafy_api.shared.project_scope import ProjectScopeDependency

from grafy_api.features.runs.http import rejected

router = APIRouter()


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
        raise rejected(exc) from exc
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
        raise rejected(exc) from exc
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
        raise rejected(exc) from exc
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
        raise rejected(exc) from exc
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
