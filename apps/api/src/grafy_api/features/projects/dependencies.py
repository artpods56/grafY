"""Project service and Workspace-capability dependencies."""

from typing import Annotated

from fastapi import Depends, Request
from grafy_core.application.collaboration import CollaborationService
from grafy_core.application.output_checks import OutputCheckService
from grafy_core.application.projects import ProjectService
from grafy_core.domain.identity import WorkspaceAccess, WorkspaceCapability

from grafy_api.shared.app_state import get_resources
from grafy_api.shared.auth_dependencies import require_workspace_capability_dependency


def project_service(request: Request) -> ProjectService:
    return get_resources(request.app).projects


def collaboration_service(request: Request) -> CollaborationService:
    return get_resources(request.app).collaboration


def output_check_service(request: Request) -> OutputCheckService:
    return get_resources(request.app).output_checks


ProjectDependency = Annotated[ProjectService, Depends(project_service)]

CollaborationDependency = Annotated[
    CollaborationService,
    Depends(collaboration_service),
]

OutputCheckDependency = Annotated[OutputCheckService, Depends(output_check_service)]

CheckpointProjectAccess = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.CHECKPOINT_PROJECT),
]

CreateProjectAccess = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.CREATE_PROJECT),
]

DeleteProjectAccess = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.DELETE_PROJECT),
]

EditProjectAccess = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.EDIT_PROJECT),
]

ViewProjectAccess = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.VIEW_PROJECT),
]

ViewRunsAccess = Annotated[
    WorkspaceAccess,
    require_workspace_capability_dependency(WorkspaceCapability.VIEW_RUNS),
]

__all__ = [
    "CheckpointProjectAccess",
    "CollaborationDependency",
    "CreateProjectAccess",
    "DeleteProjectAccess",
    "EditProjectAccess",
    "OutputCheckDependency",
    "ProjectDependency",
    "ViewProjectAccess",
    "ViewRunsAccess",
    "collaboration_service",
    "output_check_service",
    "project_service",
]
