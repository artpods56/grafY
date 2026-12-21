"""Errors the agents feature raises, and the one way a failure account is made safe."""

from collections.abc import Mapping, Sequence
from uuid import UUID

from grafy_core.domain.errors import FailureKind, FailureSpec, GrafyCoreError

MAX_AGENT_TURN_ERROR_DETAIL_CHARS = 2_000
"""How much of a failure the durable record and the log line may carry."""


class AgentTurnRequestError(GrafyCoreError):
    """The send is not something this conversation can be asked to run."""

    failure_spec = FailureSpec(
        code="agent.turn_rejected",
        kind=FailureKind.VALIDATION,
        public_message="Agent turn rejected",
        title="Agent turn rejected",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class AgentTurnConflictError(AgentTurnRequestError):
    """This client turn id was already admitted with different content.

    It names the turn it collided with rather than answering with it: the caller's id is
    not the message that is stored, and pretending otherwise would make a client bug look
    like a successful send.
    """

    failure_spec = FailureSpec(
        code="agent.turn_id_reused",
        kind=FailureKind.CONFLICT,
        public_message="Client turn id was already admitted with a different message",
        title="Agent turn id reused",
    )

    def __init__(self, turn_id: UUID) -> None:
        super().__init__(
            f"Client turn {turn_id} was already admitted with a different message"
        )
        self.turn_id = turn_id

    @property
    def extensions(self) -> Mapping[str, object]:
        return {"turn_id": str(self.turn_id)}


class AgentTurnStoppingError(GrafyCoreError):
    """This API owner is shutting down and will not take a new turn."""

    failure_spec = FailureSpec(
        code="agent.turn_stopping",
        kind=FailureKind.UNAVAILABLE,
        public_message="Server is shutting down and cannot accept new turns",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class AgentKeyConfigurationError(GrafyCoreError):
    """This deployment cannot seal or unseal Agent keys as configured."""

    failure_spec = FailureSpec(
        code="agent.key_configuration",
        kind=FailureKind.UNAVAILABLE,
        public_message="Agent key configuration is unavailable",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class AgentKeyValueError(GrafyCoreError):
    """The submitted key is not something worth sealing."""

    failure_spec = FailureSpec(
        code="agent.key_invalid",
        kind=FailureKind.VALIDATION,
        public_message="Invalid agent key",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class AgentKeyDeclarationError(GrafyCoreError):
    """The named Agent is not on the named Graph."""

    failure_spec = FailureSpec(
        code="agent.key_declaration_not_found",
        kind=FailureKind.NOT_FOUND,
        public_message="Agent not found on graph",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class AgentKeyUnavailableError(RuntimeError):
    """No usable key is configured for this Agent on this server."""


def redact_agent_turn_error(detail: str, secrets: Sequence[str] = ()) -> str:
    """A failure account that is safe to store in an event, a log line and a response.

    A provider SDK puts the request it made into its exceptions, and an OpenAI-compatible
    request carries the credential in a header. So every account of a failed turn comes
    through here: what this process dialled with is replaced, and what is left is capped.
    An account that names the endpoint without naming the key is still worth reading a week
    later, which is the point of storing one at all.
    """

    text = detail
    for secret in secrets:
        value = secret.strip()
        if len(value) >= 4:
            text = text.replace(value, "[redacted]")
    return (
        text[:MAX_AGENT_TURN_ERROR_DETAIL_CHARS]
        if len(text) > MAX_AGENT_TURN_ERROR_DETAIL_CHARS
        else text
    )


__all__ = [
    "MAX_AGENT_TURN_ERROR_DETAIL_CHARS",
    "AgentKeyConfigurationError",
    "AgentKeyDeclarationError",
    "AgentKeyUnavailableError",
    "AgentKeyValueError",
    "AgentTurnConflictError",
    "AgentTurnRequestError",
    "AgentTurnStoppingError",
    "redact_agent_turn_error",
]
