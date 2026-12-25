"""Unit tests for the pure semantic table patcher."""

from copy import deepcopy
from random import Random
from typing import cast

import pytest
from grafy_core.contracts.table import Table, TableColumn, TableValue, TableValueType
from grafy_api.features.artifacts.errors import InvalidTablePatchError
from grafy_api.features.artifacts.tables.patch_contracts import (
    AddTableColumnOp,
    AddTableRowOp,
    DeleteTableColumnOp,
    DeleteTableRowOp,
    RenameTableColumnOp,
    SetTableCellOp,
    TablePatchOp,
    TablePatchValue,
    UpdateTableRowOp,
)
from grafy_api.features.artifacts.tables.patching import apply_table_patch


def _table() -> Table:
    return Table(
        columns=[
            TableColumn(id="a", title="a", value_type=TableValueType.INTEGER),
            TableColumn(id="b", title="B", value_type=TableValueType.TEXT),
        ],
        rows=[
            {"a": 1, "b": "x"},
            {"a": 2, "b": "y"},
            {"a": 3, "b": "z"},
        ],
    )


def test_different_cells_on_one_row_are_allowed_and_base_is_not_mutated() -> None:
    base = _table()
    original = deepcopy(base.rows)

    outcome = apply_table_patch(
        base,
        [
            SetTableCellOp(op="set_cell", row_index=0, column="a", value=9),
            UpdateTableRowOp(op="update_row", row_index=0, values={"b": "changed"}),
        ],
    )

    assert outcome.table.rows[0] == {"a": 9, "b": "changed"}
    assert outcome.modified_row_indices == [0]
    assert base.rows == original


@pytest.mark.parametrize(
    "ops",
    [
        [
            SetTableCellOp(op="set_cell", row_index=0, column="a", value=4),
            SetTableCellOp(op="set_cell", row_index=0, column="a", value=5),
        ],
        [
            SetTableCellOp(op="set_cell", row_index=0, column="a", value=4),
            UpdateTableRowOp(op="update_row", row_index=0, values={"a": 5}),
        ],
        [
            UpdateTableRowOp(op="update_row", row_index=0, values={"a": 4}),
            SetTableCellOp(op="set_cell", row_index=0, column="a", value=5),
        ],
        [
            DeleteTableRowOp(op="delete_row", row_index=0),
            DeleteTableRowOp(op="delete_row", row_index=0),
        ],
        [
            DeleteTableRowOp(op="delete_row", row_index=0),
            SetTableCellOp(op="set_cell", row_index=0, column="a", value=5),
        ],
        [
            SetTableCellOp(op="set_cell", row_index=0, column="a", value=5),
            DeleteTableRowOp(op="delete_row", row_index=0),
        ],
    ],
)
def test_row_and_cell_conflicts_name_both_operations(
    ops: list[TablePatchOp],
) -> None:
    with pytest.raises(
        InvalidTablePatchError, match=r"ops\[1\].*conflicts with ops\[0\]"
    ):
        apply_table_patch(_table(), ops)


def test_row_indices_and_insert_gaps_are_checked_against_the_base() -> None:
    with pytest.raises(InvalidTablePatchError, match="there is no row 3"):
        apply_table_patch(
            _table(),
            [SetTableCellOp(op="set_cell", row_index=3, column="a", value=4)],
        )
    with pytest.raises(InvalidTablePatchError, match="there is no row gap 4"):
        apply_table_patch(_table(), [AddTableRowOp(op="add_row", insert_at=4)])


def test_insert_before_a_deleted_row_and_insert_ties_keep_op_order() -> None:
    outcome = apply_table_patch(
        _table(),
        [
            AddTableRowOp(op="add_row", values={"a": 8, "b": "first"}, insert_at=1),
            DeleteTableRowOp(op="delete_row", row_index=1, reason="duplicate"),
            AddTableRowOp(op="add_row", values={"a": 9, "b": "second"}, insert_at=1),
            AddTableRowOp(op="add_row", values={"a": 10, "b": "last"}),
        ],
    )

    assert [row["b"] for row in outcome.table.rows] == [
        "x",
        "first",
        "second",
        "z",
        "last",
    ]
    assert outcome.added_row_indices == [1, 2, 4]
    assert outcome.deleted_base_row_indices == [1]
    assert outcome.delete_reasons == {"1": "duplicate"}
    assert [run.model_dump() for run in outcome.row_index_map] == [
        {"base_start": 0, "target_start": 0, "count": 1},
        {"base_start": 2, "target_start": 3, "count": 1},
    ]


def test_added_columns_use_defaults_and_accept_cell_references() -> None:
    outcome = apply_table_patch(
        _table(),
        [
            SetTableCellOp(op="set_cell", row_index=0, column="extra", value="edited"),
            AddTableColumnOp(
                op="add_column",
                name="extra",
                type=TableValueType.TEXT,
                default="default",
            ),
            AddTableRowOp(op="add_row", values={"a": 4}),
        ],
    )

    assert outcome.table.rows[0]["extra"] == "edited"
    assert outcome.table.rows[1]["extra"] == "default"
    assert outcome.table.rows[-1]["extra"] == "default"
    assert outcome.table.rows[-1]["b"] is None
    assert outcome.added_columns == ["extra"]


def test_column_ids_not_titles_and_old_ids_after_rename_are_required() -> None:
    with pytest.raises(InvalidTablePatchError, match="use column id 'b'"):
        apply_table_patch(
            _table(),
            [SetTableCellOp(op="set_cell", row_index=0, column="B", value=1)],
        )
    with pytest.raises(InvalidTablePatchError, match="use the old id 'a'"):
        apply_table_patch(
            _table(),
            [
                RenameTableColumnOp(op="rename_column", old_name="a", new_name="c"),
                SetTableCellOp(op="set_cell", row_index=0, column="c", value=1),
            ],
        )
    with pytest.raises(InvalidTablePatchError, match="reuses a base column id"):
        apply_table_patch(
            _table(),
            [
                RenameTableColumnOp(op="rename_column", old_name="a", new_name="c"),
                AddTableColumnOp(op="add_column", name="a"),
            ],
        )


def test_column_renames_can_swap_and_preserve_position_and_type() -> None:
    outcome = apply_table_patch(
        _table(),
        [
            RenameTableColumnOp(op="rename_column", old_name="a", new_name="b"),
            RenameTableColumnOp(op="rename_column", old_name="b", new_name="a"),
        ],
    )

    assert [column.id for column in outcome.table.columns] == ["b", "a"]
    assert outcome.table.rows[0] == {"b": 1, "a": "x"}
    assert outcome.table.columns[0].value_type is TableValueType.INTEGER
    assert outcome.table.columns[1].value_type is TableValueType.TEXT


def test_rename_title_fallback_and_same_name_rule() -> None:
    outcome = apply_table_patch(
        _table(),
        [RenameTableColumnOp(op="rename_column", old_name="a", new_name="c")],
    )
    assert outcome.table.columns[0].title == "c"

    with pytest.raises(InvalidTablePatchError, match="requires a new_title"):
        apply_table_patch(
            _table(),
            [RenameTableColumnOp(op="rename_column", old_name="a", new_name="a")],
        )


@pytest.mark.parametrize(
    "ops",
    [
        [
            RenameTableColumnOp(op="rename_column", old_name="a", new_name="x"),
            RenameTableColumnOp(op="rename_column", old_name="a", new_name="y"),
        ],
        [
            DeleteTableColumnOp(op="delete_column", name="a"),
            DeleteTableColumnOp(op="delete_column", name="a"),
        ],
        [
            RenameTableColumnOp(op="rename_column", old_name="a", new_name="x"),
            DeleteTableColumnOp(op="delete_column", name="a"),
        ],
        [
            AddTableColumnOp(op="add_column", name="x"),
            DeleteTableColumnOp(op="delete_column", name="x"),
        ],
        [
            SetTableCellOp(op="set_cell", row_index=0, column="a", value=4),
            DeleteTableColumnOp(op="delete_column", name="a"),
        ],
    ],
)
def test_column_conflicts_are_rejected(ops: list[TablePatchOp]) -> None:
    with pytest.raises(InvalidTablePatchError, match="conflicts with"):
        apply_table_patch(_table(), ops)


def test_deleting_the_last_column_is_rejected() -> None:
    with pytest.raises(InvalidTablePatchError, match="last remaining column"):
        apply_table_patch(
            _table(),
            [
                DeleteTableColumnOp(op="delete_column", name="a"),
                DeleteTableColumnOp(op="delete_column", name="b"),
            ],
        )


@pytest.mark.parametrize(
    ("value_type", "value"),
    [
        (TableValueType.INTEGER, 1.0),
        (TableValueType.INTEGER, True),
        (TableValueType.NUMBER, True),
        (TableValueType.DECIMAL, "not-a-decimal"),
        (TableValueType.DECIMAL, "NaN"),
    ],
)
def test_written_values_must_match_their_column_type(
    value_type: TableValueType, value: object
) -> None:
    table = Table(
        columns=[TableColumn(id="value", title="value", value_type=value_type)],
        rows=[{"value": None}],
    )

    with pytest.raises(InvalidTablePatchError):
        apply_table_patch(
            table,
            [
                SetTableCellOp(
                    op="set_cell",
                    row_index=0,
                    column="value",
                    value=cast(TablePatchValue, value),
                )
            ],
        )


def test_null_is_allowed_for_every_column_type() -> None:
    table = Table(
        columns=[
            TableColumn(id="value", title="value", value_type=TableValueType.INTEGER)
        ],
        rows=[{"value": 1}],
    )

    outcome = apply_table_patch(
        table,
        [SetTableCellOp(op="set_cell", row_index=0, column="value", value=None)],
    )

    assert outcome.table.rows[0]["value"] is None


def test_seeded_row_patches_match_a_naive_list_implementation() -> None:
    random = Random(19)
    for _ in range(100):
        base = _table()
        deleted = set(random.sample(range(3), random.randrange(3)))
        claims: set[tuple[int, str]] = set()
        ops: list[TablePatchOp] = []
        for row_index in range(3):
            if row_index in deleted:
                ops.append(
                    DeleteTableRowOp(
                        op="delete_row", row_index=row_index, reason="random"
                    )
                )
                continue
            for column in ("a", "b"):
                if random.choice([False, True]):
                    claims.add((row_index, column))
                    value: TableValue = (
                        random.randrange(20)
                        if column == "a"
                        else f"value-{random.randrange(20)}"
                    )
                    if random.choice([False, True]):
                        ops.append(
                            SetTableCellOp(
                                op="set_cell",
                                row_index=row_index,
                                column=column,
                                value=value,
                            )
                        )
                    else:
                        ops.append(
                            UpdateTableRowOp(
                                op="update_row",
                                row_index=row_index,
                                values={column: value},
                            )
                        )
        for _ in range(random.randrange(4)):
            ops.append(
                AddTableRowOp(
                    op="add_row",
                    values={
                        "a": random.randrange(20),
                        "b": f"new-{random.randrange(20)}",
                    },
                    insert_at=random.choice([None, 0, 1, 2, 3]),
                )
            )
        random.shuffle(ops)

        outcome = apply_table_patch(base, ops)

        edited = deepcopy(base.rows)
        modified_base: set[int] = set()
        added_by_gap: dict[int, list[dict[str, TableValue]]] = {}
        for op in ops:
            if isinstance(op, SetTableCellOp):
                edited[op.row_index][op.column] = op.value
                modified_base.add(op.row_index)
            elif isinstance(op, UpdateTableRowOp):
                for column, value in op.values.items():
                    edited[op.row_index][column] = value
                modified_base.add(op.row_index)
            elif isinstance(op, AddTableRowOp):
                row: dict[str, TableValue] = {"a": None, "b": None}
                row.update(op.values)
                gap = 3 if op.insert_at is None else op.insert_at
                added_by_gap.setdefault(gap, []).append(row)
        expected_rows: list[dict[str, TableValue]] = []
        expected_map: list[tuple[int, int]] = []
        expected_modified: list[int] = []
        expected_added: list[int] = []
        for gap in range(4):
            for row in added_by_gap.get(gap, []):
                expected_added.append(len(expected_rows))
                expected_rows.append(row)
            if gap == 3 or gap in deleted:
                continue
            expected_map.append((gap, len(expected_rows)))
            if gap in modified_base:
                expected_modified.append(len(expected_rows))
            expected_rows.append(edited[gap])
        actual_map = [
            (run.base_start + offset, run.target_start + offset)
            for run in outcome.row_index_map
            for offset in range(run.count)
        ]
        assert outcome.table.rows == expected_rows
        assert actual_map == expected_map
        assert outcome.added_row_indices == expected_added
        assert outcome.modified_row_indices == expected_modified
        assert outcome.deleted_base_row_indices == sorted(deleted)
