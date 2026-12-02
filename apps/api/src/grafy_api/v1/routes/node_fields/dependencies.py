from typing import Annotated

from fastapi import Depends, Request

from grafy_api.app_state import get_resources
from grafy_api.field_options import NodeFieldOptionsService


def node_field_options_service(request: Request) -> NodeFieldOptionsService:
    return get_resources(request.app).node_field_options


NodeFieldOptionsDependency = Annotated[
    NodeFieldOptionsService, Depends(node_field_options_service)
]

__all__ = ["NodeFieldOptionsDependency", "node_field_options_service"]
