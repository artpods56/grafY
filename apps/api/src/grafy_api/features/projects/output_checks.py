"""Output-check HTTP handlers."""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Query, status
from fastapi.responses import Response
from grafy_core.application.output_checks import OutputCheckWrite
from grafy_core.ports.output_checks import OutputPortRef

from grafy_api.shared.auth_dependencies import IdentityUnitOfWorkFactoryDependency
from grafy_api.shared.display_names import member_display_names
from grafy_api.shared.project_scope import ProjectScopeDependency

from grafy_api.features.projects.check_schemas import (
    OutputCheckAuthorResponse,
    OutputCheckListResponse,
    OutputCheckResponse,
    PutOutputChecksRequest,
)
from grafy_api.features.projects.dependencies import (
    EditProjectAccess,
    OutputCheckDependency,
    ViewProjectAccess,
    ViewRunsAccess,
)

# The parent in router.py supplies the original prefix and tags.
router = APIRouter()


@router.get("/{project_id}/output-checks", response_model=OutputCheckListResponse)
async def list_output_checks(
    project_id: UUID,
    project: ProjectScopeDependency,
    service: OutputCheckDependency,
    uow_factory: IdentityUnitOfWorkFactoryDependency,
    project_access: ViewProjectAccess,
    runs_access: ViewRunsAccess,
    graph_id: Annotated[str, Query(min_length=1, max_length=255)],
    node_id: Annotated[str, Query(min_length=1, max_length=255)],
    port: Annotated[str, Query(min_length=1, max_length=255)],
) -> OutputCheckListResponse:
    """The Checked marks on one output port, each naming who checked it.

    A mark is about a step's output, so reading it takes ``view_runs`` beside
    ``view_project``; both go through ``require_workspace_capability`` so a narrower
    Personal Access Token is held to its scope.
    """

    del project_id, project_access, runs_access
    checks = await service.list_checks(
        OutputPortRef(
            workspace_id=project.workspace_id,
            project_id=project.id,
            graph_id=graph_id,
            node_id=node_id,
            port=port,
        )
    )
    names = await member_display_names(
        uow_factory,
        workspace_id=project.workspace_id,
        user_ids=(
            check.checked_by_user_id
            for check in checks
            if check.checked_by_user_id is not None
        ),
    )
    return OutputCheckListResponse(
        checks=[
            OutputCheckResponse(
                item_key=check.item_key,
                source_sequence_id=check.source_sequence_id,
                seen_artifact_id=check.seen_artifact_id,
                checked_by=(
                    None
                    if check.checked_by_user_id is None
                    else OutputCheckAuthorResponse(
                        id=check.checked_by_user_id,
                        display_name=names[check.checked_by_user_id],
                    )
                ),
                checked_at=check.checked_at,
            )
            for check in checks
        ]
    )


@router.put(
    "/{project_id}/output-checks",
    status_code=status.HTTP_204_NO_CONTENT,
    response_class=Response,
)
async def put_output_checks(
    project_id: UUID,
    body: PutOutputChecksRequest,
    project: ProjectScopeDependency,
    service: OutputCheckDependency,
    access: EditProjectAccess,
) -> Response:
    """Mark items of one output as checked; ``seen_artifact_id: null`` unmarks one.

    Unmarking travels in the same body rather than on a DELETE: a body on DELETE is
    unevenly carried by proxies and client generators.
    """

    del project_id
    await service.put_checks(
        OutputPortRef(
            workspace_id=project.workspace_id,
            project_id=project.id,
            graph_id=body.graph_id,
            node_id=body.node_id,
            port=body.port,
        ),
        [
            OutputCheckWrite(
                item_key=item.item_key,
                seen_artifact_id=item.seen_artifact_id,
                source_sequence_id=item.source_sequence_id,
            )
            for item in body.items
        ],
        actor_user_id=access.actor.user_id,
    )
    return Response(status_code=status.HTTP_204_NO_CONTENT)
