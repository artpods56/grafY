from typing import Annotated, Protocol, runtime_checkable

from fastapi import Depends, Request

from grafy_api.shared.app_state import require_resources
from grafy_api.features.feedback.service import FeedbackService


@runtime_checkable
class _Services(Protocol):
    feedback: FeedbackService


def feedback_service(request: Request) -> FeedbackService:
    return require_resources(request.app, _Services).feedback


FeedbackDependency = Annotated[FeedbackService, Depends(feedback_service)]
