"""HTTP translations owned by the node secrets feature."""

from fastapi import FastAPI

from grafy_api.node_secrets import NodeSecretDeclarationError
from grafy_api.shared.http_errors import register_http_error_handler
from grafy_core.ports.node_secrets import NodeSecretUnavailableError


def register_node_secrets_errors(app: FastAPI) -> None:
    register_http_error_handler(app, NodeSecretDeclarationError, status_code=404)
    register_http_error_handler(app, NodeSecretUnavailableError, status_code=422)


__all__ = ["register_node_secrets_errors"]
