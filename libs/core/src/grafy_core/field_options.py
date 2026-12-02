"""Dynamic choices for one node config field.

A node declares a provider per config field; the API resolves the node's saved
config and secrets, hands both to the provider together with an egress-pinned
HTTP client, and returns whatever the upstream offered. Nothing here knows what
a "model" is: the same contract serves provider models, Label Studio projects,
WFS layers, or S3 buckets.
"""

from collections.abc import Awaitable, Callable, Iterable, Mapping
from dataclasses import dataclass, replace
from enum import StrEnum

import httpx

from grafy_core.domain.node_secrets import JsonValue
from grafy_core.ports.node_secrets import ResolvedNodeSecret

__all__ = [
    "FieldOption",
    "FieldOptionsContext",
    "FieldOptionsResult",
    "FieldOptionsStatus",
    "NodeFieldOptionsProvider",
    "redact_secrets",
]


class FieldOptionsStatus(StrEnum):
    OK = "ok"
    UNCONFIGURED = "unconfigured"
    INVALID_CREDENTIAL = "invalid_credential"
    UNREACHABLE = "unreachable"
    EGRESS_BLOCKED = "egress_blocked"
    UNSUPPORTED = "unsupported"


@dataclass(frozen=True, slots=True)
class FieldOption:
    """One suggested value, with an optional human-facing label."""

    value: str
    label: str | None = None


@dataclass(frozen=True, slots=True)
class FieldOptionsResult:
    status: FieldOptionsStatus
    options: tuple[FieldOption, ...] = ()
    total_count: int = 0
    truncated: bool = False
    message: str | None = None

    def __post_init__(self) -> None:
        if self.total_count < len(self.options):
            raise ValueError("total_count must be at least the number of options")
        if self.message is not None and (
            not self.message.strip() or len(self.message) > 500
        ):
            raise ValueError("Field options message must contain 1 to 500 characters")


@dataclass(frozen=True, slots=True)
class FieldOptionsContext:
    """Everything a provider may read to offer choices for one field.

    ``secrets`` holds only the node's configured secrets, keyed by the secret
    input name (``api_key``). A provider that finds nothing there is expected to
    answer with ``FieldOptionsStatus.UNCONFIGURED`` rather than raise.
    """

    config: Mapping[str, JsonValue]
    secrets: Mapping[str, ResolvedNodeSecret]
    http_client: httpx.AsyncClient


type NodeFieldOptionsProvider = Callable[
    [FieldOptionsContext],
    Awaitable[FieldOptionsResult],
]


def redact_secrets(
    result: FieldOptionsResult, secrets: Iterable[str]
) -> FieldOptionsResult:
    """Drop anything that carries a node secret, which a provider must never echo.

    An upstream echoes request context back in its identifiers, so a listing is
    only safe to show once every secret the provider could see is gone from it.
    """

    raw = [value for value in secrets if value]

    def exposed(value: str) -> bool:
        return not value.isprintable() or any(secret in value for secret in raw)

    options = tuple(
        option
        for option in result.options
        if not exposed(option.value)
        and (option.label is None or not exposed(option.label))
    )
    message = result.message
    if message is not None and exposed(message):
        message = None
    return replace(
        result,
        options=options,
        total_count=max(result.total_count, len(options)),
        truncated=len(options) < result.total_count,
        message=message,
    )
