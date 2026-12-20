"""Resolve the Review facade on the current workbench."""

from typing import Annotated, Protocol, runtime_checkable

from fastapi import Depends, Request
from grafy_core.application.collaboration import CollaborationService

from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.shared.app_state import get_resources, require_workbench

from grafy_api.features.reviews._engine.inputs import RunResults
from grafy_api.features.reviews.service import ReviewService


@runtime_checkable
class _Services(Protocol):
    reviews: ReviewService


def review_service(request: Request) -> ReviewService:
    return require_workbench(request.app, _Services).reviews


ReviewServiceDependency = Annotated[ReviewService, Depends(review_service)]


def project_room_hub(request: Request) -> ProjectRoomHub:
    return get_resources(request.app).project_room_hub


def collaboration_service(request: Request) -> CollaborationService:
    return get_resources(request.app).collaboration


def run_results(request: Request) -> RunResults:
    return get_resources(request.app).runs


CollaborationDependency = Annotated[
    CollaborationService, Depends(collaboration_service)
]
ProjectRoomHubDependency = Annotated[ProjectRoomHub, Depends(project_room_hub)]
RunServiceDependency = Annotated[RunResults, Depends(run_results)]
