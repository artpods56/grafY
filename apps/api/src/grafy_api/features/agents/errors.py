"""Errors the agents feature raises, and the one way a failure account is made safe.

Translation to HTTP lives in ``http_errors``; nothing here knows about a response.
"""

from collections.abc import Sequence
from uuid import UUID

MAX_AGENT_TURN_ERROR_DETAIL_CHARS = 2_000
"""How much of a failure the durable record and the log line may carry."""


class AgentTurnRequestError(ValueError):
    """The send is not something this conversation can be asked to run."""


class AgentTurnConflictError(AgentTurnRequestError):
    """This client turn id was already admitted with different content.

    It names the turn it collided with rather than answering with it: the caller's id is
    not the message that is stored, and pretending otherwise would make a client bug look
    like a successful send.
    """

    def __init__(self, turn_id: UUID) -> None:
        super().__init__(
            f"Client turn {turn_id} was already admitted with a different message"
        )
        self.turn_id = turn_id


class AgentTurnStoppingError(RuntimeError):
    """This API owner is shutting down and will not take a new turn."""


class AgentKeyConfigurationError(RuntimeError):
    """This deployment cannot seal or unseal Agent keys as configured."""


class AgentKeyValueError(ValueError):
    """The submitted key is not something worth sealing."""


class AgentKeyDeclarationError(LookupError):
    """The named Agent is not on the named Graph."""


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
