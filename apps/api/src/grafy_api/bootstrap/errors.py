"""Composition of global and feature-owned HTTP error handlers."""

from fastapi import FastAPI

from grafy_api.features.agents.http_errors import register_agents_errors
from grafy_api.features.artifacts.http_errors import register_artifacts_errors
from grafy_api.features.credentials.http_errors import register_credentials_errors
from grafy_api.features.node_secrets.http_errors import register_node_secrets_errors
from grafy_api.features.runs.http_errors import register_runs_errors
from grafy_api.features.uploads.http_errors import register_uploads_errors
from grafy_api.shared.http_errors import (
    register_global_http_error_handlers,
    register_request_logging_middleware,
)


def register_http_error_handlers(app: FastAPI) -> None:
    register_global_http_error_handlers(app)
    # Keep the old mapping order while each feature owns its own registrations.
    register_uploads_errors(app)
    register_artifacts_errors(app)
    register_node_secrets_errors(app)
    register_credentials_errors(app)
    register_runs_errors(app)
    register_agents_errors(app)
    register_request_logging_middleware(app)


__all__ = ["register_http_error_handlers"]
