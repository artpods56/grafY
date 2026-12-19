from collections.abc import Iterator
from uuid import UUID

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from grafy_api.agents.conversations import AgentConversationForkRangeError
from grafy_api.agents.keys import (
    AgentKeyConfigurationError,
    AgentKeyDeclarationError,
    AgentKeyValueError,
)
from grafy_api.ports.agent_model import AgentModelConfigurationError
from grafy_api.agents.turns import (
    AgentTurnConflictError,
    AgentTurnRequestError,
    AgentTurnStoppingError,
)
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.features.credentials.errors import (
    CredentialChangedError,
    CredentialRateLimitError,
    CredentialValueError,
    CredentialVerificationFailedError,
)
from grafy_api.features.node_secrets.errors import NodeSecretDeclarationError
from grafy_api.runs.ports import RunNotFoundError, RunRejectedError
from grafy_api.shared.failures import ArtifactContentUnavailableError
from grafy_api.shared.credential_keys import CredentialKeyConfigurationError
from grafy_api.shared.failures import failure_status
from grafy_api.features.uploads.errors import UploadTooLargeError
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
    ("error", "status", "detail"),
    [
        (UploadTooLargeError("upload"), 413, "upload"),
        (ArtifactContentUnavailableError("artifact"), 500, "artifact"),
        (NodeSecretDeclarationError("declaration"), 404, "declaration"),
        (NodeSecretUnavailableError("unavailable"), 422, "unavailable"),
        (CredentialKeyConfigurationError("key"), 503, "key"),
        (CredentialChangedError("changed"), 409, "changed"),
        (CredentialRateLimitError("rate"), 429, "rate"),
        (CredentialValueError("value"), 422, "value"),
        (
            CredentialVerificationFailedError(
                CredentialVerificationResult(
                    status=CredentialVerificationStatus.UNREACHABLE,
                    message="provider unavailable",
                    account_hint="acct-1234",
                )
            ),
            422,
            {
                "verification": {
                    "status": "unreachable",
                    "message": "provider unavailable",
                    "account_hint": "acct-1234",
                },
                "can_save_unverified": True,
            },
        ),
        (RunRejectedError("rejected", "run"), 422, "run"),
        (RunNotFoundError("run"), 404, "run"),
        (
            AgentTurnBusyError(_CONVERSATION_ID, _TURN_ID),
            409,
            {
                "code": "agent_conversation_busy",
                "message": (
                    f"Agent conversation {_CONVERSATION_ID} is running turn {_TURN_ID}"
                ),
                "turn_id": str(_TURN_ID),
            },
        ),
        (
            AgentTurnConflictError(_TURN_ID),
            409,
            {
                "code": "agent_turn_id_reused",
                "message": (
                    f"Client turn {_TURN_ID} was already admitted with a different "
                    "message"
                ),
                "turn_id": str(_TURN_ID),
            },
        ),
        (
            AgentTurnRequestError("request"),
            422,
            {"code": "agent_turn_rejected", "message": "request"},
        ),
        (
            AgentConversationForkRangeError("fork"),
            422,
            {"code": "agent_fork_sequence_unknown", "message": "fork"},
        ),
        (AgentModelConfigurationError("model"), 503, "model"),
        (AgentKeyConfigurationError("agent key"), 503, "agent key"),
        (AgentTurnStoppingError("stopping"), 503, "stopping"),
        (AgentKeyValueError("agent value"), 422, "agent value"),
        (AgentKeyDeclarationError("agent declaration"), 404, "agent declaration"),
        (
            _CustomRequestError("custom request"),
            422,
            {"code": "agent_turn_rejected", "message": "custom request"},
        ),
        (
            _CustomConflictError(_TURN_ID),
            409,
            {
                "code": "agent_turn_id_reused",
                "message": (
                    f"Client turn {_TURN_ID} was already admitted with a different "
                    "message"
                ),
                "turn_id": str(_TURN_ID),
            },
        ),
    ],
)
def test_local_mapping_contract(
    client: ErrorClient,
    error: BaseException,
    status: int,
    detail: object,
) -> None:
    client.outcomes["case"] = error
    response = client.get("/raise/case")
    assert response.status_code == status
    assert response.json() == {"detail": detail}


def test_http_headers_and_bodyless_status_are_preserved(client: ErrorClient) -> None:
    response = client.get("/http/503")
    assert response.status_code == 503
    assert response.json() == {"detail": "http detail"}
    assert response.headers["Retry-After"] == "2"
    assert response.headers["X-Test"] == "yes"

    empty = client.get("/http/204")
    assert empty.status_code == 204
    assert empty.content == b""
    assert empty.headers["X-Test"] == "yes"


def test_failure_status_mapping_is_unchanged() -> None:
    assert {kind: failure_status(kind) for kind in FailureKind} == {
        FailureKind.VALIDATION: 422,
        FailureKind.UNAUTHENTICATED: 401,
        FailureKind.FORBIDDEN: 403,
        FailureKind.NOT_FOUND: 404,
        FailureKind.CONFLICT: 409,
        FailureKind.CAPACITY: 429,
        FailureKind.UNAVAILABLE: 503,
        FailureKind.INTERNAL: 500,
    }
