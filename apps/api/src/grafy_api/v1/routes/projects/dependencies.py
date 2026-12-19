from typing import Annotated, Protocol, runtime_checkable

from fastapi import Depends, Request

from grafy_core.application.collaboration import CollaborationService
from grafy_core.application.output_checks import OutputCheckService
from grafy_core.application.projects import ProjectService

from grafy_api.shared.app_state import get_resources, require_workbench
from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.renders.service import HeadlessRenderService
from grafy_api.reviews.service import ReviewService


@runtime_checkable
class _Services(Protocol):
    renders: HeadlessRenderService
    reviews: ReviewService


def project_service(request: Request) -> ProjectService:
    return get_resources(request.app).projects


def collaboration_service(request: Request) -> CollaborationService:
    return get_resources(request.app).collaboration


def output_check_service(request: Request) -> OutputCheckService:
    return get_resources(request.app).output_checks


def project_room_hub(request: Request) -> ProjectRoomHub:
    return get_resources(request.app).project_room_hub


def render_service(request: Request) -> HeadlessRenderService:
    return require_workbench(request.app, _Services).renders


def review_service(request: Request) -> ReviewService:
    return require_workbench(request.app, _Services).reviews


ProjectDependency = Annotated[ProjectService, Depends(project_service)]

CollaborationDependency = Annotated[
    CollaborationService,
    Depends(collaboration_service),
]

OutputCheckDependency = Annotated[OutputCheckService, Depends(output_check_service)]

ProjectRoomHubDependency = Annotated[ProjectRoomHub, Depends(project_room_hub)]

RenderServiceDependency = Annotated[HeadlessRenderService, Depends(render_service)]

ReviewServiceDependency = Annotated[ReviewService, Depends(review_service)]


__all__ = [
    "CollaborationDependency",
    "OutputCheckDependency",
    "ProjectDependency",
    "ProjectRoomHubDependency",
    "RenderServiceDependency",
    "ReviewServiceDependency",
    "collaboration_service",
    "output_check_service",
    "project_room_hub",
    "project_service",
    "render_service",
    "review_service",
]
