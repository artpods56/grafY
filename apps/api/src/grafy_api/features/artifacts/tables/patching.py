"""Apply semantic operations to a table without mutating the base table.

Every row index and column id addresses the base table. Cell edits are applied
first, then row deletions and insertions, and finally column deletions, renames
and additions. Consequently operation order only affects insertion ties and the
order of added columns.
"""

from __future__ import annotations

import json
from collections import Counter
from collections.abc import Sequence
from copy import deepcopy
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Final, cast

from grafy_core.contracts.table import (
    Table,
    TableColumn,
    TableValue,
    TableValueType,
)

from grafy_api.features.artifacts.errors import InvalidTablePatchError
from grafy_api.features.artifacts.tables.patch_contracts import (
    AddTableColumnOp,
    AddTableRowOp,
    DeleteTableColumnOp,
    DeleteTableRowOp,
    RenameTableColumnOp,
    RowRun,
    SetTableCellOp,
    TablePatchOp,
    TablePatchValue,
    UpdateTableRowOp,
)

_MAX_COLUMN_NAME_LENGTH: Final = 255


@dataclass(frozen=True, slots=True)
class PatchedTable:
    """The patched value and the lineage needed to describe the change."""

    table: Table
    row_index_map: list[RowRun]
    added_row_indices: list[int]
    modified_row_indices: list[int]
    deleted_base_row_indices: list[int]
    delete_reasons: dict[str, str]
    column_renames: dict[str, str]
    added_columns: list[str]
    deleted_columns: list[str]
    op_counts: dict[str, int]

    @property
    def rows(self) -> list[dict[str, TableValue]]:
        return self.table.rows

    @property
    def columns(self) -> list[TableColumn]:
        return self.table.columns

    @property
    def row_count(self) -> int:
        return len(self.table.rows)

    @property
    def column_count(self) -> int:
        return len(self.table.columns)

    @property
    def total_rows(self) -> int:
        return self.row_count

    @property
    def total_columns(self) -> int:
        return self.column_count


@dataclass(frozen=True, slots=True)
class _ColumnPlan:
    columns: list[TableColumn]
    base_to_final: dict[str, str]
    source_for_final: dict[str, str]
    renames: dict[str, str]
    added: list[str]
    deleted: list[str]
    added_ops: dict[str, AddTableColumnOp]


@dataclass(frozen=True, slots=True)
class _PlannedOps:
    columns: _ColumnPlan
    deleted_rows: dict[int, DeleteTableRowOp]
    added_rows: list[tuple[int, int, AddTableRowOp]]


def _error(position: int, op: TablePatchOp, message: str) -> InvalidTablePatchError:
    return InvalidTablePatchError(f"ops[{position}] ({op.op}): {message}")


def _conflict(
    position: int,
    op: TablePatchOp,
    first: int,
    first_op: TablePatchOp,
    subject: str,
) -> InvalidTablePatchError:
    return InvalidTablePatchError(
        f"ops[{position}] ({op.op}) conflicts with ops[{first}] "
        f"({first_op.op}) on {subject}"
    )


def _as_table_value(value: TablePatchValue) -> TableValue:
    return cast(TableValue, value)


def _validate_value(
    value: TablePatchValue,
    column: TableColumn,
    *,
    position: int,
    op: TablePatchOp,
) -> None:
    """Use the same one-column Table validation as review corrections."""
    try:
        json.dumps(value, allow_nan=False, ensure_ascii=False).encode("utf-8")
        Table(
            columns=[column],
            rows=[{column.id: _as_table_value(value)}],
        )
        if column.value_type is TableValueType.DECIMAL and isinstance(value, str):
            try:
                parsed = Decimal(value)
            except InvalidOperation as exc:
                raise ValueError("invalid decimal string") from exc
            if not parsed.is_finite():
                raise ValueError("decimal values must be finite")
    except (ValueError, TypeError, UnicodeError) as exc:
        raise _error(
            position,
            op,
            f"value for column {column.id!r} does not match "
            f"{column.value_type.value!r}: {exc}",
        ) from exc


def _title_hint(reference: str, columns: Sequence[TableColumn]) -> str:
    titled = [column.id for column in columns if column.title == reference]
    if titled:
        return f"; use column id {titled[0]!r} instead of its title"
    return ""


def _missing_column(
    reference: str,
    position: int,
    op: TablePatchOp,
    base_columns: Sequence[TableColumn],
    added_columns: Sequence[TableColumn],
    renames: dict[str, RenameTableColumnOp],
) -> InvalidTablePatchError:
    for old_id, rename in renames.items():
        if rename.new_name == reference and old_id != reference:
            return _error(
                position,
                op,
                f"column {reference!r} is the new id of renamed column "
                f"{old_id!r}; use the old id {old_id!r}",
            )
    hint = _title_hint(reference, [*base_columns, *added_columns])
    return _error(
        position,
        op,
        f"table has no column id {reference!r}; use an exact column id, "
        f"not a title{hint}",
    )


def _resolve_column(
    reference: str,
    *,
    position: int,
    op: TablePatchOp,
    base_by_id: dict[str, TableColumn],
    added_by_id: dict[str, TableColumn],
    renames: dict[str, RenameTableColumnOp],
) -> tuple[str, TableColumn, bool]:
    """Return ``(addressing id, column, is_added)`` for a cell reference."""
    base = base_by_id.get(reference)
    if base is not None:
        return reference, base, False
    added = added_by_id.get(reference)
    if added is not None:
        return reference, added, True
    raise _missing_column(
        reference,
        position,
        op,
        list(base_by_id.values()),
        list(added_by_id.values()),
        renames,
    )


def _check_row_index(
    value: int,
    *,
    position: int,
    op: TablePatchOp,
    row_count: int,
) -> None:
    if value >= row_count:
        raise _error(
            position,
            op,
            f"there is no row {value}; the artifact has {row_count} rows",
        )


def _plan_columns(
    table: Table,
    ops: Sequence[TablePatchOp],
) -> tuple[_ColumnPlan, dict[str, tuple[int, AddTableColumnOp]]]:
    base_by_id = {column.id: column for column in table.columns}
    add_positions: dict[str, tuple[int, AddTableColumnOp]] = {}
    for position, op in enumerate(ops):
        if not isinstance(op, AddTableColumnOp):
            continue
        if op.name in base_by_id:
            raise _error(
                position,
                op,
                f"add_column.name {op.name!r} reuses a base column id; "
                "use two patches to replace a column",
            )
        previous = add_positions.get(op.name)
        if previous is not None:
            raise _conflict(
                position,
                op,
                previous[0],
                previous[1],
                f"column {op.name!r}",
            )
        add_positions[op.name] = (position, op)

    added_by_id = {
        name: TableColumn(
            id=name,
            title=op.title if op.title is not None else name,
            value_type=op.type,
        )
        for name, (_, op) in add_positions.items()
    }
    known_renames = {
        op.old_name: op
        for op in ops
        if isinstance(op, RenameTableColumnOp)
        and op.old_name in base_by_id
        and op.old_name not in add_positions
    }
    renames: dict[str, RenameTableColumnOp] = {}
    deletes: dict[str, DeleteTableColumnOp] = {}
    delete_positions: dict[str, int] = {}
    column_claims: dict[str, tuple[int, TablePatchOp]] = {}
    cell_positions: dict[str, list[int]] = {}
    row_delete_positions: dict[int, int] = {}
    row_edit_positions: dict[int, list[int]] = {}
    cell_claims: dict[tuple[int, str], int] = {}

    def claim_column(column_id: str, position: int, op: TablePatchOp) -> None:
        previous = column_claims.get(column_id)
        if previous is not None:
            raise _conflict(
                position, op, previous[0], previous[1], f"column {column_id!r}"
            )
        column_claims[column_id] = (position, op)

    def check_cell_conflict(column_id: str, position: int, op: TablePatchOp) -> None:
        deleted_at = delete_positions.get(column_id)
        if deleted_at is not None:
            raise _conflict(
                position,
                op,
                deleted_at,
                deletes[column_id],
                f"column {column_id!r}",
            )

    # The second pass sees all additions, so references may point forward to an
    # added column while all other ids still address the base schema.
    for position, op in enumerate(ops):
        if isinstance(op, AddTableColumnOp):
            _validate_value(
                op.default,
                added_by_id[op.name],
                position=position,
                op=op,
            )
            continue

        if isinstance(op, RenameTableColumnOp) or isinstance(op, DeleteTableColumnOp):
            reference = op.old_name if isinstance(op, RenameTableColumnOp) else op.name
            if reference in add_positions:
                added_at, added_op = add_positions[reference]
                raise _conflict(
                    position,
                    op,
                    added_at,
                    added_op,
                    f"column {reference!r} added in this batch",
                )
            base = base_by_id.get(reference)
            if base is None:
                raise _missing_column(
                    reference,
                    position,
                    op,
                    table.columns,
                    list(added_by_id.values()),
                    known_renames,
                )
            claim_column(reference, position, op)
            if isinstance(op, RenameTableColumnOp):
                renames[reference] = op
                if op.new_name == reference:
                    old_title = base.title
                    if op.new_title is None or op.new_title == old_title:
                        raise _error(
                            position,
                            op,
                            "new_name equal to old_name requires a new_title "
                            "that changes the title",
                        )
            else:
                deletes[reference] = op
                delete_positions[reference] = position
                for cell_position in cell_positions.get(reference, []):
                    raise _conflict(
                        position,
                        op,
                        cell_position,
                        ops[cell_position],
                        f"column {reference!r}",
                    )
            continue

        if isinstance(op, DeleteTableRowOp):
            _check_row_index(
                op.row_index,
                position=position,
                op=op,
                row_count=len(table.rows),
            )
            previous = row_delete_positions.get(op.row_index)
            if previous is not None:
                raise _conflict(
                    position,
                    op,
                    previous,
                    ops[previous],
                    f"row {op.row_index}",
                )
            edits = row_edit_positions.get(op.row_index, [])
            if edits:
                first = edits[0]
                raise _conflict(
                    position,
                    op,
                    first,
                    ops[first],
                    f"row {op.row_index}",
                )
            row_delete_positions[op.row_index] = position
            continue

        if isinstance(op, AddTableRowOp):
            if op.insert_at is not None and op.insert_at > len(table.rows):
                raise _error(
                    position,
                    op,
                    f"there is no row gap {op.insert_at}; the artifact has "
                    f"{len(table.rows)} rows",
                )
            for reference, value in op.values.items():
                column_id, column, _ = _resolve_column(
                    reference,
                    position=position,
                    op=op,
                    base_by_id=base_by_id,
                    added_by_id=added_by_id,
                    renames=known_renames,
                )
                check_cell_conflict(column_id, position, op)
                if column_id in base_by_id:
                    cell_positions.setdefault(column_id, []).append(position)
                _validate_value(value, column, position=position, op=op)
            continue

        else:
            _check_row_index(
                op.row_index,
                position=position,
                op=op,
                row_count=len(table.rows),
            )
            deleted_at = row_delete_positions.get(op.row_index)
            if deleted_at is not None:
                raise _conflict(
                    position,
                    op,
                    deleted_at,
                    ops[deleted_at],
                    f"row {op.row_index}",
                )
            row_edit_positions.setdefault(op.row_index, []).append(position)
            values = (
                {op.column: op.value} if isinstance(op, SetTableCellOp) else op.values
            )
            for reference, value in values.items():
                column_id, column, is_added = _resolve_column(
                    reference,
                    position=position,
                    op=op,
                    base_by_id=base_by_id,
                    added_by_id=added_by_id,
                    renames=known_renames,
                )
                check_cell_conflict(column_id, position, op)
                claim = (op.row_index, column_id)
                previous_cell = cell_claims.get(claim)
                if previous_cell is not None:
                    raise _conflict(
                        position,
                        op,
                        previous_cell,
                        ops[previous_cell],
                        f"row {op.row_index} column {column_id!r}",
                    )
                cell_claims[claim] = position
                if not is_added:
                    cell_positions.setdefault(column_id, []).append(position)
                _validate_value(value, column, position=position, op=op)
            continue

    # Build the final schema simultaneously, rather than renaming in op order;
    # this is what makes a -> b, b -> a a valid swap.
    final_columns: list[TableColumn] = []
    base_to_final: dict[str, str] = {}
    source_for_final: dict[str, str] = {}
    column_renames: dict[str, str] = {}
    deleted_columns: list[str] = []
    for column in table.columns:
        if column.id in deletes:
            deleted_columns.append(column.id)
            continue
        rename = renames.get(column.id)
        if rename is None:
            final = deepcopy(column)
        else:
            title = rename.new_title
            if title is None:
                title = rename.new_name if column.title == column.id else column.title
            final = column.model_copy(update={"id": rename.new_name, "title": title})
            column_renames[column.id] = rename.new_name
        base_to_final[column.id] = final.id
        source_for_final[final.id] = column.id
        final_columns.append(final)

    for name, (_, op) in sorted(add_positions.items(), key=lambda item: item[1][0]):
        added = added_by_id[name]
        final_columns.append(deepcopy(added))
        source_for_final[name] = name

    final_ids = [column.id for column in final_columns]
    id_counts = Counter(final_ids)
    if len(final_ids) != len(id_counts):
        duplicates = sorted(
            column_id for column_id, count in id_counts.items() if count > 1
        )
        raise InvalidTablePatchError(
            f"The final table has duplicate column id(s) {duplicates!r}; "
            "rename targets and added columns must be unique in the final schema"
        )
    if table.columns and not final_columns:
        position = min(delete_positions.values())
        raise _error(
            position,
            ops[position],
            "deleting the last remaining column is not allowed",
        )

    plan = _ColumnPlan(
        columns=final_columns,
        base_to_final=base_to_final,
        source_for_final=source_for_final,
        renames=column_renames,
        added=[
            name
            for name, _ in sorted(add_positions.items(), key=lambda item: item[1][0])
        ],
        deleted=deleted_columns,
        added_ops={name: op for name, (_, op) in add_positions.items()},
    )
    return plan, add_positions


def _plan_ops(table: Table, ops: Sequence[TablePatchOp]) -> _PlannedOps:
    columns, _ = _plan_columns(table, ops)
    deleted_rows = {op.row_index: op for op in ops if isinstance(op, DeleteTableRowOp)}
    added_rows = [
        (
            len(table.rows) if op.insert_at is None else op.insert_at,
            position,
            op,
        )
        for position, op in enumerate(ops)
        if isinstance(op, AddTableRowOp)
    ]
    return _PlannedOps(
        columns=columns, deleted_rows=deleted_rows, added_rows=added_rows
    )


def _compact_runs(pairs: Sequence[tuple[int, int]]) -> list[RowRun]:
    """Compact sorted survivor pairs into maximal base/target runs."""
    if not pairs:
        return []
    runs: list[RowRun] = []
    start_base, start_target = pairs[0]
    previous_base, previous_target = pairs[0]
    for base_index, target_index in pairs[1:]:
        if base_index == previous_base + 1 and target_index == previous_target + 1:
            previous_base, previous_target = base_index, target_index
            continue
        runs.append(
            RowRun(
                base_start=start_base,
                target_start=start_target,
                count=previous_base - start_base + 1,
            )
        )
        start_base, start_target = base_index, target_index
        previous_base, previous_target = base_index, target_index
    runs.append(
        RowRun(
            base_start=start_base,
            target_start=start_target,
            count=previous_base - start_base + 1,
        )
    )
    return runs


def _new_added_row(
    op: AddTableRowOp,
    *,
    position: int,
    table: Table,
    plan: _ColumnPlan,
    base_by_id: dict[str, TableColumn],
    added_by_id: dict[str, TableColumn],
) -> dict[str, TableValue]:
    values: dict[str, TableValue] = {}
    for column in table.columns:
        values[column.id] = None
    for name, added_op in plan.added_ops.items():
        values[name] = _as_table_value(deepcopy(added_op.default))
    for reference, value in op.values.items():
        # References were checked in the planning pass. Base ids and added ids
        # are disjoint by construction.
        base_column = base_by_id.get(reference)
        column = base_column if base_column is not None else added_by_id[reference]
        _validate_value(value, column, position=position, op=op)
        values[reference] = _as_table_value(deepcopy(value))
    return values


def apply_table_patch(table: Table, ops: Sequence[TablePatchOp]) -> PatchedTable:
    """Return a fully validated patched copy and its compact row lineage."""
    plan = _plan_ops(table, ops)
    base_by_id = {column.id: column for column in table.columns}
    added_by_id = {
        name: TableColumn(
            id=name,
            title=op.title if op.title is not None else name,
            value_type=op.type,
        )
        for name, op in plan.columns.added_ops.items()
    }
    renames = {op.old_name: op for op in ops if isinstance(op, RenameTableColumnOp)}
    edited = deepcopy(table.rows)
    for row in edited:
        for name, op in plan.columns.added_ops.items():
            row[name] = _as_table_value(deepcopy(op.default))

    modified_base: set[int] = set()
    # Cell edits all address base rows and base/added ids, never intermediate
    # row positions. Different cells commute; duplicates were rejected above.
    for position, op in enumerate(ops):
        if isinstance(op, SetTableCellOp):
            values = {op.column: op.value}
        elif isinstance(op, UpdateTableRowOp):
            values = op.values
        else:
            continue
        for reference, value in values.items():
            column_id, _, _ = _resolve_column(
                reference,
                position=position,
                op=op,
                base_by_id=base_by_id,
                added_by_id=added_by_id,
                renames=renames,
            )
            edited[op.row_index][column_id] = _as_table_value(deepcopy(value))
        modified_base.add(op.row_index)

    added_by_gap: dict[int, list[tuple[int, dict[str, TableValue]]]] = {}
    for gap, position, op in plan.added_rows:
        row = _new_added_row(
            op,
            position=position,
            table=table,
            plan=plan.columns,
            base_by_id=base_by_id,
            added_by_id=added_by_id,
        )
        added_by_gap.setdefault(gap, []).append((position, row))
    for gap in added_by_gap:
        added_by_gap[gap].sort(key=lambda item: item[0])

    assembled: list[dict[str, TableValue]] = []
    survivor_pairs: list[tuple[int, int]] = []
    modified_indices: list[int] = []
    added_indices: list[int] = []
    for gap in range(len(table.rows) + 1):
        for _, row in added_by_gap.get(gap, []):
            added_indices.append(len(assembled))
            assembled.append(row)
        if gap == len(table.rows) or gap in plan.deleted_rows:
            continue
        target_index = len(assembled)
        assembled.append(edited[gap])
        survivor_pairs.append((gap, target_index))
        if gap in modified_base:
            modified_indices.append(target_index)

    rows: list[dict[str, TableValue]] = []
    for row in assembled:
        rows.append(
            {
                column.id: deepcopy(row[plan.columns.source_for_final[column.id]])
                for column in plan.columns.columns
            }
        )

    try:
        patched = Table(columns=plan.columns.columns, rows=rows)
        # Encoding here turns lone surrogates and non-finite numbers into the
        # same public 422 as other invalid values before storage is attempted.
        json.dumps(
            patched.model_dump(mode="json"),
            allow_nan=False,
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
    except (ValueError, TypeError, UnicodeError) as exc:
        raise InvalidTablePatchError(f"The patched table is invalid: {exc}") from exc

    deleted_indices = sorted(plan.deleted_rows)
    delete_reasons: dict[str, str] = {}
    for index, op in plan.deleted_rows.items():
        if op.reason is not None:
            delete_reasons[str(index)] = op.reason
    survivor_count = len(survivor_pairs)
    assert survivor_count + len(deleted_indices) == len(table.rows)
    assert survivor_count + len(added_indices) == len(patched.rows)
    return PatchedTable(
        table=patched,
        row_index_map=_compact_runs(survivor_pairs),
        added_row_indices=added_indices,
        modified_row_indices=modified_indices,
        deleted_base_row_indices=deleted_indices,
        delete_reasons=delete_reasons,
        column_renames=plan.columns.renames,
        added_columns=plan.columns.added,
        deleted_columns=plan.columns.deleted,
        op_counts=dict(Counter(op.op for op in ops)),
    )


__all__ = ["PatchedTable", "apply_table_patch"]
