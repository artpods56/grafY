"""HTTP translations owned by the runs feature."""

from fastapi import FastAPI

from grafy_api.features.runs.contracts import RunNotFoundError, RunRejectedError
from grafy_api.shared.http_errors import register_http_error_handler


def register_runs_errors(app: FastAPI) -> None:
    register_http_error_handler(app, RunRejectedError, status_code=422)
    register_http_error_handler(app, RunNotFoundError, status_code=404)


__all__ = ["register_runs_errors"]
