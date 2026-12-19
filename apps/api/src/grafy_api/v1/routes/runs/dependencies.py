"""Access the Run and preview runtimes built at startup."""

from typing import Annotated

from fastapi import Depends, Request, WebSocket


from grafy_api.shared.app_state import get_resources
from grafy_api.realtime.preview_stream import NodePreviewHub
from grafy_api.runs.service import RunService


def run_service(request: Request) -> RunService:
    return get_resources(request.app).runs


def run_service_ws(websocket: WebSocket) -> RunService:
    return get_resources(websocket.app).runs


def node_preview_hub(request: Request) -> NodePreviewHub:
    return get_resources(request.app).node_preview_hub


RunServiceDependency = Annotated[RunService, Depends(run_service)]
RunServiceWsDependency = Annotated[RunService, Depends(run_service_ws)]
NodePreviewHubDependency = Annotated[NodePreviewHub, Depends(node_preview_hub)]


__all__ = [
    "NodePreviewHubDependency",
    "RunServiceDependency",
    "RunServiceWsDependency",
    "node_preview_hub",
    "run_service",
    "run_service_ws",
]
