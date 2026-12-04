"""Checked marks on a step's output: a person read an item and accepts it.

A mark is keyed by the output it is on (Graph, node, port) and by the item:
the source item id when the output records one, ``index:{n}`` with the list's
``source_sequence_id`` otherwise, or ``whole`` for a single output. It records the
reading that was checked, so a later reading of the same item shows as new rather
than as checked. Marks never enter fingerprints.
"""

from dataclasses import dataclass
from datetime import datetime
from typing import Protocol
from uuid import UUID

from grafy_core.ports.transactions import TransactionPort

WHOLE_OUTPUT_ITEM_KEY = "whole"
INDEX_ITEM_KEY_PREFIX = "index:"


@dataclass(frozen=True, slots=True)
class OutputPortRef:
    """One output port of one node of one Graph of a Project."""

    workspace_id: UUID
    project_id: UUID
    graph_id: str
    node_id: str
    port: str


@dataclass(frozen=True, slots=True)
class OutputCheck:
    output: OutputPortRef
    item_key: str
    source_sequence_id: str | None
    seen_artifact_id: UUID
    checked_by_user_id: UUID | None
    checked_at: datetime


class OutputCheckRepositoryPort(Protocol):
    async def list_for_output(self, output: OutputPortRef) -> list[OutputCheck]:
        """Every mark on ``output``, ordered by item key."""
        ...

    async def put(self, check: OutputCheck) -> None:
        """Write the mark of ``check.item_key``, replacing the one it had."""
        ...

    async def remove(self, output: OutputPortRef, item_key: str) -> None:
        """Remove the mark of ``item_key``; a mark that is not there is fine."""
        ...


class OutputCheckUnitOfWorkPort(TransactionPort, Protocol):
    @property
    def output_checks(self) -> OutputCheckRepositoryPort: ...
