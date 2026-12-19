"""Project tenancy for request dependencies across HTTP features."""

from typing import Annotated
from uuid import UUID
from fastapi import Depends, Request
from grafy_core.domain.projects import Project
from grafy_api.shared.app_state import get_resources


async def project_in_workspace(
    workspace_id: UUID,
    project_id: UUID,
    request: Request,
) -> Project:
    """Tenancy before anything else: a Project of another Workspace is not here.

    ``ProjectService.get`` answers ``NotFoundError`` outside its own Workspace, which
    the HTTP error map renders as 404 — the same answer as for a Project that was
    never opened, so no route can tell a caller what another Workspace holds.
    """

    return await get_resources(request.app).projects.get(
        workspace_id=workspace_id,
        project_id=project_id,
    )


ProjectScopeDependency = Annotated[Project, Depends(project_in_workspace)]
