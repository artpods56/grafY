"""HTTP translations owned by the artifacts feature."""

from fastapi import FastAPI

from grafy_api.shared.artifact_errors import ArtifactContentUnavailableError
from grafy_api.shared.http_errors import register_http_error_handler


def register_artifacts_errors(app: FastAPI) -> None:
    register_http_error_handler(app, ArtifactContentUnavailableError, status_code=500)


__all__ = ["register_artifacts_errors"]
