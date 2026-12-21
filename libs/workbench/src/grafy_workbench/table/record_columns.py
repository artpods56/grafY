"""Column and key checks shared by record transformations."""

from collections.abc import Iterable
from typing import Annotated

from pydantic import StringConstraints

from grafy_core.contracts.table import (
    MAX_TABLE_COLUMNS,
    Table,
    TableColumn,
    TableValue,
    TableValueType,
)
from grafy_core.nodes import UserFacingNodeError

type ColumnId = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)
]
type Row = dict[str, TableValue]


def require_columns(table: Table, names: Iterable[str]) -> None:
    missing = set(names).difference(column.id for column in table.columns)
    if missing:
        raise UserFacingNodeError(f"Missing columns: {', '.join(sorted(missing))}.")


def extra_columns(
    table: Table, additions: Iterable[tuple[str, TableValueType]]
) -> list[TableColumn]:
    taken = {column.id for column in table.columns}
    result: list[TableColumn] = []
    for name, kind in additions:
        if name in taken:
            raise UserFacingNodeError(f"Output column {name!r} already exists.")
        if len(name) > 255 or name.strip() != name:
            raise UserFacingNodeError(f"Invalid output column name {name!r}.")
        taken.add(name)
        result.append(TableColumn(id=name, title=name, value_type=kind))
    if len(taken) > MAX_TABLE_COLUMNS:
        raise UserFacingNodeError(
            f"Table exceeds the limit of {MAX_TABLE_COLUMNS} columns."
        )
    return result


def record_key(row: Row, column: str, index: int) -> str | int | float:
    key = row[column]
    if isinstance(key, str) and key.strip():
        return key
    if isinstance(key, int | float) and not isinstance(key, bool):
        return key
    raise UserFacingNodeError(
        f"Expected a non-empty text or numeric key in {column!r} at row {index + 1}."
    )
