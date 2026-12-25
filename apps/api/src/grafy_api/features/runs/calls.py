"""One-off Graph and node tool calls."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, status
from grafy_core.artifacts import ArtifactRefSequence
from grafy_core.domain.graph_documents import CanvasOrigin
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability

from grafy_api.features.artifacts.errors import InvalidArtifactPayloadError
from grafy_api.features.runs.contracts import RunRejectedError, ToolCallFailedError
from grafy_api.features.runs.dependencies import (
    RunServiceDependency,
)
from grafy_api.features.runs.schemas import (
    CallGraphToolRequest,
    CallNodeToolArgument,
    CallNodeToolRequest,
    CallNodeToolResponse,
)
from grafy_api.shared.auth_dependencies import (
    require_workspace_capability_dependency,
)
from grafy_api.shared.project_scope import ProjectScopeDependency

from grafy_api.features.runs.dependencies import (
    ArgumentArtifacts,
    ArgumentAuthoring,
    ArtifactAuthoringDependency,
    ArtifactContentDependency,
)
from grafy_api.features.runs.http import rejected, rejection_detail

router = APIRouter()


def _missing_call_target(exc: RunRejectedError) -> HTTPException:
    """A tool call that names no graph or no node, as 404 with the same detail."""

    return HTTPException(
        status_code=status.HTTP_404_NOT_FOUND,
        detail=rejection_detail(exc),
    )


def _tool_failed(exc: ToolCallFailedError) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        detail={"code": "tool_call_failed", "message": str(exc)},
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
    artifacts: ArgumentArtifacts,
    authoring: ArgumentAuthoring,
) -> tuple[CanvasOrigin, ...]:
    ids = tuple(dict.fromkeys(_artifact_ids(arguments)))
    if ids:
        found = await artifacts.get_many(workspace_id, ids)
        if any(artifact_id not in found for artifact_id in ids):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Artifact not found",
            )
    origins: list[CanvasOrigin] = []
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
                raise rejected(
                    RunRejectedError(
                        "invalid_argument", str(exc), field=argument.to_port
                    )
                ) from exc
        origins.append(
            CanvasOrigin(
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
    """Compute a Graph's exposed outputs without a Run or a placed call node.

    The Graph runs as a call would run it: a value held as an example and a wire
    from outside are not read, so an argument left out is a missing input. Only an
    engine borrowed from the canvas comes along. A Graph that cannot be called is
    refused as ``uninvocable_graph``.
    """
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
            outputs=payload.outputs,
        )
    except RunRejectedError as exc:
        if exc.code == "unknown_graph":
            raise _missing_call_target(exc) from exc
        raise rejected(exc) from exc
    except ToolCallFailedError as exc:
        raise _tool_failed(exc) from exc
    return CallNodeToolResponse(
        fingerprint=result.fingerprint,
        outputs=dict(result.outputs),
        output_fingerprints=result.output_fingerprints,
    )


@router.post("/projects/{project_id}/nodes/{node_id}/call")
async def call_node_tool(
    project_id: UUID,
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
            call_path=payload.call_path,
            node_id=node_id,
            arguments=arguments,
            config_overrides=payload.config_overrides,
            outputs=payload.outputs,
        )
    except RunRejectedError as exc:
        if exc.code == "unknown_target":
            raise _missing_call_target(exc) from exc
        raise rejected(exc) from exc
    except ToolCallFailedError as exc:
        raise _tool_failed(exc) from exc
    return CallNodeToolResponse(
        fingerprint=result.fingerprint,
        outputs=dict(result.outputs),
        output_fingerprints=result.output_fingerprints,
    )
