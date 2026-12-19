from typing import Annotated, Protocol, runtime_checkable

from fastapi import Depends, Request

from grafy_api.shared.app_state import get_resources, require_resources
from grafy_api.node_secrets import NodeSecretService
from grafy_api.runs.service import RunService


@runtime_checkable
class _Services(Protocol):
    node_secrets: NodeSecretService


def node_secret_service(request: Request) -> NodeSecretService:
    return require_resources(request.app, _Services).node_secrets


def run_service(request: Request) -> RunService:
    return get_resources(request.app).runs


NodeSecretDependency = Annotated[NodeSecretService, Depends(node_secret_service)]

RunDependency = Annotated[RunService, Depends(run_service)]


__all__ = [
    "NodeSecretDependency",
    "RunDependency",
    "node_secret_service",
    "run_service",
]
