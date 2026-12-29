"""Dynamic choices for one node config field.

A node declares a provider per config field; the API resolves the node's saved
config and secrets, hands both to the provider together with an egress-pinned
HTTP client, and returns whatever the upstream offered. Nothing here knows what
a "model" is: the same contract serves provider models, WFS layers, or S3
buckets.
"""

from collections.abc import Awaitable, Callable, Iterable, Mapping
from dataclasses import dataclass, replace
from enum import StrEnum
from urllib.parse import unquote

import httpx

from grafy_core.domain.node_secrets import JsonValue
from grafy_core.ports.node_secrets import ResolvedNodeSecret

__all__ = [
    "DependentChoices",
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
class DependentChoices:
    """Allowed overrides for a sibling enum. Empty means default only."""

    field: str
    values: tuple[str, ...]
    default_label: str | None = None


@dataclass(frozen=True, slots=True)
class FieldOption:
    """One suggested value, with an optional human-facing label."""

    value: str
    label: str | None = None
    dependent_choices: tuple[DependentChoices, ...] = ()


@dataclass(frozen=True, slots=True)
class FieldOptionsResult:
    status: FieldOptionsStatus
    options: tuple[FieldOption, ...] = ()
    total_count: int = 0
    truncated: bool = False
    message: str | None = None
    curated: bool = False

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
    python_environments: tuple[FieldOption, ...] = ()


type NodeFieldOptionsProvider = Callable[
    [FieldOptionsContext],
    Awaitable[FieldOptionsResult],
]


_MIN_REDACTABLE_SECRET_LEN = 8


def redact_secrets(
    result: FieldOptionsResult, secrets: Iterable[str]
) -> FieldOptionsResult:
    """Drop anything that carries a node secret, which a provider must never echo.

    An upstream echoes request context back in its identifiers, so a listing is
    only safe to show once every secret the provider could see is gone from it.
    """

    raw = [value for value in secrets if value]
    for secret in raw:
        if len(secret) < _MIN_REDACTABLE_SECRET_LEN:
            return FieldOptionsResult(
                status=FieldOptionsStatus.UNREACHABLE,
                message="Could not safely inspect provider options.",
            )
    folded_secrets = [secret.casefold() for secret in raw]

    def exposed(value: str) -> bool:
        if not value.isprintable():
            return True
        if not folded_secrets:
            return False
        folded_raw = value.casefold()
        folded_unquoted = unquote(value).casefold()
        for secret in folded_secrets:
            if secret in folded_raw or secret in folded_unquoted:
                return True
        return False

    def safe_choices(choices: DependentChoices) -> bool:
        if exposed(choices.field) or any(exposed(value) for value in choices.values):
            return False
        return choices.default_label is None or not exposed(choices.default_label)

    options = tuple(
        option
        for option in result.options
        if not exposed(option.value)
        and (option.label is None or not exposed(option.label))
        and all(safe_choices(choices) for choices in option.dependent_choices)
    )
    dropped = len(result.options) - len(options)
    adjusted_total = max(len(options), result.total_count - dropped)
    message = result.message
    if message is not None and exposed(message):
        message = None
    return replace(
        result,
        options=options,
        total_count=adjusted_total,
        truncated=result.truncated and adjusted_total > len(options),
        message=message,
    )
