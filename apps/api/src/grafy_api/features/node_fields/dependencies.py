from typing import Annotated, Protocol, runtime_checkable

from fastapi import Depends, Request

from grafy_api.shared.app_state import require_resources

from grafy_api.features.node_fields.service import NodeFieldOptionsService


@runtime_checkable
class _Services(Protocol):
    node_field_options: NodeFieldOptionsService


def node_field_options_service(request: Request) -> NodeFieldOptionsService:
    return require_resources(request.app, _Services).node_field_options


NodeFieldOptionsDependency = Annotated[
    NodeFieldOptionsService, Depends(node_field_options_service)
]

__all__ = ["NodeFieldOptionsDependency", "node_field_options_service"]
