from typing import Annotated

from fastapi import Depends, Request

from grafy_core.application.collaboration import CollaborationService
from grafy_core.application.output_checks import OutputCheckService
from grafy_core.application.projects import ProjectService

from grafy_api.app_state import get_resources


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


__all__ = [
    "CollaborationDependency",
    "OutputCheckDependency",
    "ProjectDependency",
    "collaboration_service",
    "output_check_service",
    "project_service",
]
