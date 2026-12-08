from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException

from grafy_core.domain.errors import NotFoundError
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability

from grafy_api.v1.routes.auth.dependencies import (
    require_workspace_capability_dependency,
)
from grafy_api.v1.routes.node_fields.dependencies import (
    NodeFieldOptionsDependency,
)
from grafy_api.v1.routes.node_fields.models import NodeFieldOptionsResponse

router = APIRouter(
    prefix="/workspaces/{workspace_id}/projects/{project_id}",
    tags=["node fields"],
)


@router.get(
    "/graphs/{graph_id}/nodes/{node_id}/fields/{field_name}/options",
    response_model=NodeFieldOptionsResponse,
)
async def list_node_field_options(
    project_id: UUID,
    graph_id: str,
    node_id: str,
    field_name: str,
    service: NodeFieldOptionsDependency,
    access: Annotated[
        WorkspaceAccess,
        require_workspace_capability_dependency(WorkspaceCapability.EDIT_PROJECT),
    ],
    include_all: bool = False,
) -> NodeFieldOptionsResponse:
    """Choices one field of the node could hold, read from the live head.

    Listing requires permission to edit the node because it can call a provider.
    Set include_all to request the live catalog when the credential curates it.
    """

    try:
        result = await service.resolve_field_options(
            workspace_id=access.workspace_id,
            project_id=project_id,
            graph_id=graph_id,
            node_id=node_id,
            field_name=field_name,
            actor_user_id=access.actor.user_id,
            include_all=include_all,
        )
    except NotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return NodeFieldOptionsResponse.from_result(result)
