"""Failures and abort rules for items in a mapped node execution."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Final

from grafy_core.artifacts import ArtifactRef
from grafy_core.domain.run_failures import (
    FailureCode,
    failure_code_of,
    failure_detail_of,
)
from grafy_core.nodes import UserFacingNodeError
from grafy_core.runtime.execution import NodeRunError

from grafy_api.features.runs.errors import NodeComputationError

#: Items in a row, in the order they finished, that fail for the same reason
#: before a mapped step stops starting new ones.
ABORT_AFTER_SAME_FAILURES: Final = 5
#: The most failed items an ``items_failed`` detail lists, and the longest
#: sentence it keeps for one.
MAX_LISTED_ITEM_FAILURES: Final = 200
MAX_ITEM_FAILURE_MESSAGE_LENGTH: Final = 300


class MappedItemError(NodeComputationError):
    """One MAP item failed.

    It keeps the code and detail of what failed the item, and names the item.
    ``reason`` is the cause's own sentence when it is safe to show, else ``None``.
    """

    def __init__(
        self,
        *,
        operator_id: str,
        mapped_refs: Mapping[str, ArtifactRef],
        index: int,
        cause: Exception,
    ) -> None:
        self.index = index
        if len(mapped_refs) == 1:
            map_input, ref = next(iter(mapped_refs.items()))
            message = (
                f"Node {operator_id!r} MAP input {map_input!r} failed at "
                f"item {index} ({ref.artifact_id})"
            )
        else:
            refs = ", ".join(
                f"{name}={ref.artifact_id}" for name, ref in mapped_refs.items()
            )
            message = f"Node {operator_id!r} MAP inputs failed at item {index} ({refs})"
        self.reason: str | None = None
        if isinstance(cause, NodeRunError | UserFacingNodeError):
            self.reason = _own_sentence(cause)
            message = f"{message}: {cause}"
        super().__init__(
            message,
            code=failure_code_of(cause),
            detail={**(failure_detail_of(cause) or {}), "item_index": index},
        )


@dataclass(frozen=True, slots=True)
class ItemFailure:
    """Why one item of a mapped step failed."""

    index: int
    error: NodeComputationError
    message: str

    @property
    def code(self) -> FailureCode:
        return failure_code_of(self.error)


class SameFailureStreak:
    """The abort rule: stop after a run of items failing for the same reason.

    Items are recorded in the order they finish. A success, or a failure for a
    different reason, starts the count again.
    """

    def __init__(self, limit: int) -> None:
        self._limit = limit
        self._code: FailureCode | None = None
        self._count = 0
        self.tripped = False

    def succeeded(self) -> None:
        self._code = None
        self._count = 0

    def failed(self, code: FailureCode) -> None:
        if code == self._code:
            self._count += 1
        else:
            self._code = code
            self._count = 1
        if self._count >= self._limit:
            self.tripped = True


def items_failure(
    *,
    operator_id: str,
    failures: Sequence[ItemFailure],
    total: int,
    attempted: int,
    succeeded: int,
) -> NodeComputationError:
    """The one failure a mapped step ends with when any of its items failed.

    When no item succeeded and every failure has the same reason, that reason
    is the step's: a key nobody added fails every page alike, and the client
    offers to add the key rather than to retry pages. Otherwise the step failed
    ``items_failed``, listing each failed item by index.
    """

    ordered = sorted(failures, key=lambda failure: failure.index)
    first = ordered[0]
    if succeeded == 0 and len({failure.code for failure in ordered}) == 1:
        uniform = NodeComputationError.caused_by(str(first.error), first.error)
        uniform.__cause__ = first.error.__cause__
        return uniform
    message = (
        f"Node {operator_id!r} MAP failed at {len(ordered)} of {total} items, "
        f"starting with item {first.index}: {first.message}"
    )
    if attempted < total:
        message = f"{message} (stopped after {attempted} of {total} items)"
    failed = NodeComputationError(
        message,
        code="items_failed",
        detail={
            "items": [
                {
                    "index": failure.index,
                    "code": failure.code,
                    "message": _bounded(failure.message),
                }
                for failure in ordered[:MAX_LISTED_ITEM_FAILURES]
            ],
            "count": len(ordered),
            "total": total,
            "attempted": attempted,
            "first": first.index,
        },
    )
    failed.__cause__ = first.error
    return failed


def _own_sentence(error: BaseException) -> str:
    """What the step itself said, without the runtime's prefix when it said it."""

    current: BaseException | None = error
    while current is not None:
        if isinstance(current, UserFacingNodeError):
            return str(current)
        current = current.__cause__
    return str(error)


def _bounded(message: str) -> str:
    if len(message) <= MAX_ITEM_FAILURE_MESSAGE_LENGTH:
        return message
    return f"{message[: MAX_ITEM_FAILURE_MESSAGE_LENGTH - 1]}…"


__all__ = [
    "ABORT_AFTER_SAME_FAILURES",
    "ItemFailure",
    "MappedItemError",
    "SameFailureStreak",
    "items_failure",
]
