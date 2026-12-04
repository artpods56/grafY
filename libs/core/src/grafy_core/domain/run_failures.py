"""Why a computation or a Run failed, as a code a client can phrase (ADR 0020).

A failure always kept a message: the sentence the code that failed wrote, which
names nodes and ports and is meant for logs and the "Technical details" of a
client. Beside it a failure now carries one ``FailureCode`` and an optional JSON
``detail`` (a secret's name, a port, a field), so a client can say what happened
in its own words and offer the action that fixes it without parsing the message.

The code travels on the exception that ends a computation: any exception with a
``code`` attribute naming one of these codes and, optionally, a ``detail`` dict.
Anything else is ``internal``. Details hold identifiers and bounded labels only,
never a config value, an input or a provider's reply.
"""

from collections.abc import Mapping
from typing import Final, Literal, cast, get_args

type FailureCode = Literal[
    "missing_key",
    "key_rejected",
    "missing_engine",
    "missing_input",
    "items_failed",
    "provider_unavailable",
    "invalid_setting",
    "conversion_failed",
    "step_reported",
    "interrupted",
    "internal",
]
"""Every reason a failure can give.

``interrupted`` is for Runs only: restart recovery marks the Run, and the
instances it was computing simply read as stale afterwards.
"""

type FailureDetail = dict[str, object]

FAILURE_CODES: Final[frozenset[str]] = frozenset(get_args(FailureCode.__value__))

INTERNAL_FAILURE: Final[FailureCode] = "internal"


def known_failure_code(value: object) -> FailureCode | None:
    """``value`` as a ``FailureCode``, or ``None`` when it names none."""

    if isinstance(value, str) and value in FAILURE_CODES:
        return cast(FailureCode, value)
    return None


def failure_code_of(exc: BaseException) -> FailureCode:
    """The code an exception carries, or ``internal`` when it carries none."""

    return known_failure_code(getattr(exc, "code", None)) or INTERNAL_FAILURE


def failure_detail_of(exc: BaseException) -> FailureDetail | None:
    """A copy of the detail an exception carries, when it carries a code too."""

    if known_failure_code(getattr(exc, "code", None)) is None:
        return None
    detail = getattr(exc, "detail", None)
    if not isinstance(detail, Mapping):
        return None
    entries = cast(Mapping[object, object], detail)
    return {str(key): value for key, value in entries.items()}


__all__ = [
    "FAILURE_CODES",
    "INTERNAL_FAILURE",
    "FailureCode",
    "FailureDetail",
    "failure_code_of",
    "failure_detail_of",
    "known_failure_code",
]
