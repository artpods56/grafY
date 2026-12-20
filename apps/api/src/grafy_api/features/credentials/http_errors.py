"""HTTP translations owned by the credentials feature."""

from dataclasses import asdict

from fastapi import FastAPI

from grafy_api.shared.credential_keys import CredentialKeyConfigurationError
from grafy_api.shared.http_errors import register_http_error_handler

from grafy_api.features.credentials.errors import (
    CredentialChangedError,
    CredentialRateLimitError,
    CredentialValueError,
    CredentialVerificationFailedError,
)


def _verification_detail(
    error: CredentialVerificationFailedError,
) -> dict[str, object]:
    return {
        "verification": asdict(error.result),
        "can_save_unverified": error.can_save_unverified,
    }


def register_credentials_errors(app: FastAPI) -> None:
    register_http_error_handler(app, CredentialKeyConfigurationError, status_code=503)
    register_http_error_handler(app, CredentialChangedError, status_code=409)
    register_http_error_handler(app, CredentialRateLimitError, status_code=429)
    register_http_error_handler(app, CredentialValueError, status_code=422)
    register_http_error_handler(
        app,
        CredentialVerificationFailedError,
        status_code=422,
        detail=_verification_detail,
    )


__all__ = ["register_credentials_errors"]
