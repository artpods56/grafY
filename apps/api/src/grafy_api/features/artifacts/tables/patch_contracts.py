"""Wire models for semantic table patches and table diffs.

All row indices and column ids in a patch address the base table. The only
exception is a cell that names a column added by the same batch. Operations are
validated as one atomic batch before any of them is applied.
"""

from __future__ import annotations

import math
from datetime import datetime
from typing import Annotated, Literal, cast
from uuid import UUID

from grafy_core.contracts.table import TableValueType
from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    JsonValue,
    StrictBool,
    StrictInt,
    StrictStr,
)

from grafy_api.features.artifacts.tables.contracts import TableCellPreviewResponse


def _refuse_coercion(value: object) -> object:
    """Keep booleans and strings from becoming indices through coercion."""
    if isinstance(value, bool | str):
        raise ValueError("Send a JSON integer, not a boolean or a string")
    return value


_NUMBER_ONLY = BeforeValidator(_refuse_coercion)


def _no_outer_space(value: str) -> str:
    if value != value.strip():
        raise ValueError("Table column ids must not have surrounding whitespace")
    return value


RowIndex = Annotated[StrictInt, Field(ge=0), _NUMBER_ONLY]
ColumnId = Annotated[
    StrictStr,
    Field(min_length=1, max_length=255),
    AfterValidator(_no_outer_space),
]
ColumnTitle = Annotated[StrictStr, Field(min_length=1, max_length=1024)]

_MAX_VALUE_CONTAINER_DEPTH = 64


def _check_value_unicode(value: str) -> None:
    try:
        value.encode("utf-8")
    except UnicodeEncodeError as exc:
        raise ValueError("Table patch values must contain valid Unicode") from exc


def _validate_value_container(value: object, depth: int = 0) -> None:
    """Reject values JSON can represent but the table writer cannot store."""
    if isinstance(value, str):
        _check_value_unicode(value)
        return
    if isinstance(value, float) and not math.isfinite(value):
        raise ValueError("Table patch numbers must be finite")
    if isinstance(value, list):
        if depth >= _MAX_VALUE_CONTAINER_DEPTH:
            raise ValueError("Table patch value nesting exceeds 64 containers")
        items = cast(list[object], value)
        for item in items:
            _validate_value_container(item, depth + 1)
        return
    if isinstance(value, dict):
        if depth >= _MAX_VALUE_CONTAINER_DEPTH:
            raise ValueError("Table patch value nesting exceeds 64 containers")
        mapping = cast(dict[object, object], value)
        for key, item in mapping.items():
            if isinstance(key, str):
                _check_value_unicode(key)
            _validate_value_container(item, depth + 1)


def _validate_patch_value(value: object) -> object:
    _validate_value_container(value)
    return value


type TablePatchValue = Annotated[
    (
        StrictStr
        | StrictInt
        | Annotated[float, Field(allow_inf_nan=False, strict=True)]
        | StrictBool
        | None
        | list[JsonValue]
        | dict[str, JsonValue]
    ),
    AfterValidator(_validate_patch_value),
]


class _TableOp(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class SetTableCellOp(_TableOp):
    op: Literal["set_cell"]
    row_index: RowIndex
    column: ColumnId
    value: TablePatchValue


class UpdateTableRowOp(_TableOp):
    op: Literal["update_row"]
    row_index: RowIndex
    values: dict[ColumnId, TablePatchValue] = Field(min_length=1, max_length=1000)


class AddTableRowOp(_TableOp):
    op: Literal["add_row"]
    values: dict[ColumnId, TablePatchValue] = Field(
        default_factory=dict, max_length=1000
    )
    insert_at: RowIndex | None = None


class DeleteTableRowOp(_TableOp):
    op: Literal["delete_row"]
    row_index: RowIndex
    reason: Annotated[StrictStr, Field(min_length=1, max_length=500)] | None = None


class AddTableColumnOp(_TableOp):
    op: Literal["add_column"]
    name: ColumnId
    type: TableValueType = TableValueType.TEXT
    title: ColumnTitle | None = None
    default: TablePatchValue = None


class RenameTableColumnOp(_TableOp):
    op: Literal["rename_column"]
    old_name: ColumnId
    new_name: ColumnId
    new_title: ColumnTitle | None = None


class DeleteTableColumnOp(_TableOp):
    op: Literal["delete_column"]
    name: ColumnId


type TablePatchOp = Annotated[
    (
        SetTableCellOp
        | UpdateTableRowOp
        | AddTableRowOp
        | DeleteTableRowOp
        | AddTableColumnOp
        | RenameTableColumnOp
        | DeleteTableColumnOp
    ),
    Field(discriminator="op"),
]


class PatchTableRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    ops: list[TablePatchOp] = Field(min_length=1, max_length=100)
    expected_content_hash: StrictStr | None = None
    note: Annotated[StrictStr, Field(max_length=1000)] | None = None
    title: Annotated[StrictStr, Field(max_length=255)] | None = None


class RowRun(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    base_start: Annotated[StrictInt, Field(ge=0)]
    target_start: Annotated[StrictInt, Field(ge=0)]
    count: Annotated[StrictInt, Field(ge=1)]


class TablePatchReceipt(BaseModel):
    model_config = ConfigDict(extra="forbid")

    artifact_id: UUID
    artifact_type: str
    content_hash: str | None
    derived_from_artifact_id: UUID
    row_count: int
    column_count: int
    op_counts: dict[str, int]
    row_index_map: list[RowRun]
    added_row_indices: list[int]
    modified_row_indices: list[int]
    deleted_base_row_indices: list[int]
    column_renames: dict[str, str]
    added_columns: list[str]
    deleted_columns: list[str]
    created_at: datetime


class TableRenamedColumn(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    base: str
    target: str


class TableRetypedColumn(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    column: str
    before: TableValueType
    after: TableValueType


class TableDiffColumns(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    added: list[str]
    removed: list[str]
    renamed: list[TableRenamedColumn]
    retyped: list[TableRetypedColumn]


class TableDiffRow(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    row_index: Annotated[StrictInt, Field(ge=0)]
    cells: dict[str, TableCellPreviewResponse]
    cells_truncated: bool
    reason: str | None = None


class TableDiffCell(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    row_index: Annotated[StrictInt, Field(ge=0)]
    base_row_index: Annotated[StrictInt, Field(ge=0)]
    column: str
    base_column: str
    before: TableCellPreviewResponse
    after: TableCellPreviewResponse


class TableDiffSummary(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    base_rows: Annotated[StrictInt, Field(ge=0)]
    target_rows: Annotated[StrictInt, Field(ge=0)]
    added_rows: Annotated[StrictInt, Field(ge=0)]
    deleted_rows: Annotated[StrictInt, Field(ge=0)]
    modified_rows: Annotated[StrictInt, Field(ge=0)]
    modified_cells: Annotated[StrictInt, Field(ge=0)]
    unchanged_rows: Annotated[StrictInt, Field(ge=0)]


class TableDiffResponse(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    base_artifact_id: UUID
    target_artifact_id: UUID
    method: Literal["patch_metadata", "matched"]
    summary: TableDiffSummary
    columns: TableDiffColumns
    added_rows: list[TableDiffRow]
    deleted_rows: list[TableDiffRow]
    modified_cells: list[TableDiffCell]
    truncated: bool


__all__ = [
    "AddTableColumnOp",
    "AddTableRowOp",
    "ColumnId",
    "ColumnTitle",
    "DeleteTableColumnOp",
    "DeleteTableRowOp",
    "PatchTableRequest",
    "RenameTableColumnOp",
    "RowIndex",
    "RowRun",
    "SetTableCellOp",
    "TableDiffCell",
    "TableDiffColumns",
    "TableDiffResponse",
    "TableDiffRow",
    "TableDiffSummary",
    "TablePatchOp",
    "TablePatchReceipt",
    "TablePatchValue",
    "TableRenamedColumn",
    "TableRetypedColumn",
    "UpdateTableRowOp",
]
