from collections.abc import Iterator
from uuid import UUID

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.features.credentials.errors import (
    CredentialChangedError,
    CredentialRateLimitError,
    CredentialValueError,
    CredentialVerificationFailedError,
)
from grafy_api.features.node_secrets.errors import NodeSecretDeclarationError
from grafy_api.features.runs.contracts import RunNotFoundError, RunRejectedError
from grafy_api.features.uploads.errors import UploadTooLargeError
from grafy_api.shared.credential_keys import CredentialKeyConfigurationError
from grafy_api.shared.failures import (
    PROBLEM_JSON_MEDIA_TYPE,
    ArtifactContentUnavailableError,
)
from grafy_core.domain.credentials import (
    CredentialVerificationResult,
    CredentialVerificationStatus,
)
from grafy_core.ports.node_secrets import NodeSecretUnavailableError


class ErrorClient(TestClient):
    def __init__(self, app: FastAPI) -> None:
        super().__init__(app)
        self.outcomes: dict[str, BaseException] = {}


@pytest.fixture
def client() -> Iterator[ErrorClient]:
    app = FastAPI()
    errors = ErrorClient(app)

    async def raise_named(name: str) -> None:
        raise errors.outcomes[name]

    async def raise_http(status: int) -> None:
        raise HTTPException(
            status_code=status,
            detail="http detail",
            headers={"Retry-After": "2", "X-Test": "yes"},
        )

    app.add_api_route("/raise/{name}", raise_named)
    app.add_api_route("/http/{status}", raise_http)
    register_http_error_handlers(app)
    with errors:
        yield errors


class _CustomValueError(CredentialValueError):
    pass


class _CustomRejectedError(RunRejectedError):
    pass


@pytest.mark.parametrize(
    ("error", "status", "code", "detail", "extensions"),
    [
        (UploadTooLargeError("upload"), 413, "upload.too_large", "upload", {}),
        (
            ArtifactContentUnavailableError("artifact"),
            500,
            "artifact.content_unavailable",
            "artifact",
            {},
        ),
        (
            NodeSecretDeclarationError("declaration"),
            404,
            "node_secret.declaration_not_found",
            "declaration",
            {},
        ),
        (
            NodeSecretUnavailableError("unavailable"),
            422,
            "node_secret.unavailable",
            "unavailable",
            {},
        ),
        (
            CredentialKeyConfigurationError("key"),
            503,
            "credential.key_configuration",
            "key",
            {},
        ),
        (CredentialChangedError("changed"), 409, "credential.changed", "changed", {}),
        (CredentialRateLimitError("rate"), 429, "credential.rate_limited", "rate", {}),
        (
            CredentialValueError("value"),
            422,
            "credential.invalid_value",
            "value",
            {},
        ),
        (
            CredentialVerificationFailedError(
                CredentialVerificationResult(
                    status=CredentialVerificationStatus.UNREACHABLE,
                    message="provider unavailable",
                    account_hint="acct-1234",
                )
            ),
            422,
            "credential.verification_failed",
            "provider unavailable",
            {
                "verification": {
                    "status": "unreachable",
                    "message": "provider unavailable",
                    "account_hint": "acct-1234",
                },
                "can_save_unverified": True,
            },
        ),
        (
            RunRejectedError("rejected", "run"),
            422,
            "run.rejected",
            "run",
            {"rejection_code": "rejected"},
        ),
        (RunNotFoundError("run"), 404, "run.not_found", "run", {}),
        (
            _CustomValueError("custom value"),
            422,
            "credential.invalid_value",
            "custom value",
            {},
        ),
        (
            _CustomRejectedError("rejected", "custom run"),
            422,
            "run.rejected",
            "custom run",
            {"rejection_code": "rejected"},
        ),
    ],
)
def test_local_mapping_contract(
    client: ErrorClient,
    error: BaseException,
    status: int,
    code: str,
    detail: str,
    extensions: dict[str, object],
) -> None:
    client.outcomes["case"] = error

    response = client.get("/raise/case")

    assert response.status_code == status
    assert response.headers["content-type"].startswith(PROBLEM_JSON_MEDIA_TYPE)
    body = response.json()
    assert body["type"] == f"urn:grafy:error:{code}"
    assert body["status"] == status
    assert body["code"] == code
    assert body["detail"] == detail
    assert body["instance"] == "/raise/case"
    UUID(body["error_id"])
    for key, value in extensions.items():
        assert body[key] == value


def test_http_headers_and_bodyless_status_are_preserved(client: ErrorClient) -> None:
    response = client.get("/http/503")
    assert response.status_code == 503
    assert response.headers["content-type"].startswith(PROBLEM_JSON_MEDIA_TYPE)
    assert response.json()["detail"] == "http detail"
    assert response.headers["Retry-After"] == "2"
    assert response.headers["X-Test"] == "yes"

    empty = client.get("/http/204")
    assert empty.status_code == 204
    assert empty.content == b""
    assert empty.headers["X-Test"] == "yes"
