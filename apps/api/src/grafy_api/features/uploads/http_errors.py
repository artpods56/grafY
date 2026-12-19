"""HTTP translations owned by the uploads feature."""

from fastapi import FastAPI

from grafy_api.shared.http_errors import register_http_error_handler
from grafy_api.uploads import UploadTooLargeError


def register_uploads_errors(app: FastAPI) -> None:
    register_http_error_handler(app, UploadTooLargeError, status_code=413)


__all__ = ["register_uploads_errors"]
