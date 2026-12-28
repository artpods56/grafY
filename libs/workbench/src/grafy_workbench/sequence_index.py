"""Columns and row order shared by list indexing and direct scan joins."""

from itertools import batched
from pathlib import PureWindowsPath
from uuid import UUID

from grafy_core.artifacts import ArtifactRefSequence
from grafy_core.contracts.table import Table, TableColumn, TableValueType
from grafy_core.nodes import UserFacingNodeError
from grafy_core.runtime.artifact_values import ArtifactValues


def sequence_columns() -> list[TableColumn]:
    return [
        TableColumn(
            id="position",
            title="Position",
            value_type=TableValueType.INTEGER,
            identity_hint="ordinal",
        ),
        TableColumn(id="filename", title="Filename", value_type=TableValueType.TEXT),
    ]


def _filename(value: object) -> str | None:
    if not isinstance(value, str) or "://" in value:
        return None
    return PureWindowsPath(value.strip()).name or None


async def sequence_filenames(
    items: ArtifactRefSequence, values: ArtifactValues | None, workspace_id: UUID
) -> list[str | None]:
    if not items.ordered:
        raise UserFacingNodeError("Connect an ordered list to assign positions.")
    if values is None:
        raise RuntimeError("Indexing a list requires artifact storage.")
    names: list[str | None] = []
    for refs in batched(items.item_refs, 1000):
        batch = await values.open_many(refs, workspace_id)
        names.extend(
            _filename(item.row.metadata.get("original_filename")) for item in batch
        )
    return names


def sequence_table(names: list[str | None]) -> Table:
    return Table(
        columns=sequence_columns(),
        rows=[
            {"position": position, "filename": name}
            for position, name in enumerate(names, start=1)
        ],
    )
