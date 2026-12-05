"""Checked marks: read the marks on one output, and write several in one go.

A person marks an item of a step's output as checked in Review: they read it and
accept it. A write names the reading that was checked; naming no reading removes
the mark, which is the way back from "checked" (there is no separate delete).

The caller has already read the Project under its Workspace (a Project of another
Workspace is not found) and checked the capability; this service only keeps the
marks consistent.
"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID

from grafy_core.domain.errors import ValidationError
from grafy_core.ports.output_checks import (
    INDEX_ITEM_KEY_PREFIX,
    OutputCheck,
    OutputCheckUnitOfWorkPort,
    OutputPortRef,
)

MAX_OUTPUT_CHECK_WRITES = 500
MAX_ITEM_KEY_LENGTH = 80
MAX_SOURCE_SEQUENCE_ID_LENGTH = 64


@dataclass(frozen=True, slots=True)
class OutputCheckWrite:
    """One mark to write: ``seen_artifact_id`` None removes the mark of ``item_key``."""

    item_key: str
    seen_artifact_id: UUID | None
    source_sequence_id: str | None = None


class OutputCheckService:
    def __init__(self, uow_factory: Callable[[], OutputCheckUnitOfWorkPort]) -> None:
        self._uow_factory = uow_factory

    async def list_checks(self, output: OutputPortRef) -> list[OutputCheck]:
        async with self._uow_factory() as uow:
            return await uow.output_checks.list_for_output(output)

    async def put_checks(
        self,
        output: OutputPortRef,
        writes: Sequence[OutputCheckWrite],
        *,
        actor_user_id: UUID,
        now: datetime | None = None,
    ) -> None:
        """Write every mark in ``writes`` in one transaction, or none of them."""

        _validate(writes)
        checked_at = now if now is not None else datetime.now(UTC)
        async with self._uow_factory() as uow:
            for write in writes:
                if write.seen_artifact_id is None:
                    await uow.output_checks.remove(output, write.item_key)
                    continue
                await uow.output_checks.put(
                    OutputCheck(
                        output=output,
                        item_key=write.item_key,
                        source_sequence_id=write.source_sequence_id,
                        seen_artifact_id=write.seen_artifact_id,
                        checked_by_user_id=actor_user_id,
                        checked_at=checked_at,
                    )
                )
            await uow.commit()


def _validate(writes: Sequence[OutputCheckWrite]) -> None:
    if not writes:
        raise ValidationError("Name at least one item to mark.")
    if len(writes) > MAX_OUTPUT_CHECK_WRITES:
        raise ValidationError(
            f"Mark at most {MAX_OUTPUT_CHECK_WRITES} items in one request."
        )
    seen: set[str] = set()
    for write in writes:
        if not write.item_key or len(write.item_key) > MAX_ITEM_KEY_LENGTH:
            raise ValidationError(
                f"An item key has 1 to {MAX_ITEM_KEY_LENGTH} characters."
            )
        if write.item_key in seen:
            raise ValidationError(f"Item {write.item_key!r} is named twice.")
        seen.add(write.item_key)
        if write.source_sequence_id is not None and not (
            0 < len(write.source_sequence_id) <= MAX_SOURCE_SEQUENCE_ID_LENGTH
        ):
            raise ValidationError(
                "A source sequence id has 1 to "
                f"{MAX_SOURCE_SEQUENCE_ID_LENGTH} characters."
            )
        # A position names an item only within the list it was read from, so an
        # ``index:`` mark records that list; Review shows it only while it matches.
        if (
            write.item_key.startswith(INDEX_ITEM_KEY_PREFIX)
            and write.seen_artifact_id is not None
            and write.source_sequence_id is None
        ):
            raise ValidationError(
                f"Item {write.item_key!r} is a position, so it needs the "
                "source_sequence_id of its list."
            )


__all__ = [
    "MAX_OUTPUT_CHECK_WRITES",
    "OutputCheckService",
    "OutputCheckWrite",
]
