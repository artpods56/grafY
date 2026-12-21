from collections.abc import Iterator
from uuid import UUID

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.features.agents.conversations import AgentConversationForkRangeError
from grafy_api.features.agents.errors import (
    AgentKeyConfigurationError,
    AgentKeyDeclarationError,
    AgentKeyValueError,
    AgentTurnConflictError,
    AgentTurnRequestError,
    AgentTurnStoppingError,
)
from grafy_api.features.credentials.errors import (
    CredentialChangedError,
    CredentialRateLimitError,
    CredentialValueError,
    CredentialVerificationFailedError,
)
from grafy_api.features.node_secrets.errors import NodeSecretDeclarationError
from grafy_api.features.runs.contracts import RunNotFoundError, RunRejectedError
from grafy_api.features.uploads.errors import UploadTooLargeError
from grafy_api.ports.agent_model import AgentModelConfigurationError
from grafy_api.shared.credential_keys import CredentialKeyConfigurationError
from grafy_api.shared.failures import (
    PROBLEM_JSON_MEDIA_TYPE,
    ArtifactContentUnavailableError,
    failure_status,
    problem_payload,
)
from grafy_core.domain.credentials import (
    CredentialVerificationResult,
    CredentialVerificationStatus,
)
from grafy_core.domain.errors import FailureKind
from grafy_core.ports.agent_turns import AgentTurnBusyError
from grafy_core.ports.node_secrets import NodeSecretUnavailableError

_CONVERSATION_ID = UUID("00000000-0000-4000-8000-0000000000c1")
_TURN_ID = UUID("00000000-0000-4000-8000-0000000000a1")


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


class _CustomRequestError(AgentTurnRequestError):
    pass


class _CustomConflictError(AgentTurnConflictError):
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
            AgentTurnBusyError(_CONVERSATION_ID, _TURN_ID),
            409,
            "agent.conversation_busy",
            f"Agent conversation {_CONVERSATION_ID} is running turn {_TURN_ID}",
            {"turn_id": str(_TURN_ID)},
        ),
        (
            AgentTurnConflictError(_TURN_ID),
            409,
            "agent.turn_id_reused",
            f"Client turn {_TURN_ID} was already admitted with a different message",
            {"turn_id": str(_TURN_ID)},
        ),
        (
            AgentTurnRequestError("request"),
            422,
            "agent.turn_rejected",
            "request",
            {},
        ),
        (
            AgentConversationForkRangeError("fork"),
            422,
            "agent.fork_sequence_unknown",
            "fork",
            {},
        ),
        (
            AgentModelConfigurationError("model"),
            503,
            "agent.model_configuration",
            "model",
            {},
        ),
        (
            AgentKeyConfigurationError("agent key"),
            503,
            "agent.key_configuration",
            "agent key",
            {},
        ),
        (
            AgentTurnStoppingError("stopping"),
            503,
            "agent.turn_stopping",
            "stopping",
            {},
        ),
        (AgentKeyValueError("agent value"), 422, "agent.key_invalid", "agent value", {}),
        (
            AgentKeyDeclarationError("agent declaration"),
            404,
            "agent.key_declaration_not_found",
            "agent declaration",
            {},
        ),
        (
            _CustomRequestError("custom request"),
            422,
            "agent.turn_rejected",
            "custom request",
            {},
        ),
        (
            _CustomConflictError(_TURN_ID),
            409,
            "agent.turn_id_reused",
            f"Client turn {_TURN_ID} was already admitted with a different message",
            {"turn_id": str(_TURN_ID)},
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


def test_reserved_problem_extension_name_is_rejected() -> None:
    with pytest.raises(ValueError, match="reserved"):
        problem_payload(
            status_code=400,
            code="example.failed",
            title="Failed",
            detail="Failed",
            instance="/example",
            error_id=_TURN_ID,
            extensions={"code": "overwrite"},
        )


def test_failure_status_mapping_is_unchanged() -> None:
    assert {kind: failure_status(kind) for kind in FailureKind} == {
        FailureKind.BAD_REQUEST: 400,
        FailureKind.UNAUTHENTICATED: 401,
        FailureKind.FORBIDDEN: 403,
        FailureKind.NOT_FOUND: 404,
        FailureKind.TIMEOUT: 408,
        FailureKind.CONFLICT: 409,
        FailureKind.PAYLOAD_TOO_LARGE: 413,
        FailureKind.VALIDATION: 422,
        FailureKind.CAPACITY: 429,
        FailureKind.UNAVAILABLE: 503,
        FailureKind.INTERNAL: 500,
    }
