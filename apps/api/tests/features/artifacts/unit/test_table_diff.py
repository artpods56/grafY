"""Unit tests for metadata-composed and matched table diffs."""

from typing import Any, cast
from uuid import UUID

import pytest
from grafy_core.artifacts import JsonObject
from grafy_core.contracts.table import (
    Table,
    TableColumn,
    TableIdentityHint,
    TableValue,
    TableValueType,
)
from grafy_api.features.artifacts.tables import diff as diff_module
from grafy_api.features.artifacts.tables.diff import (
    PatchHop,
    compute_table_diff,
)
from grafy_api.features.artifacts.tables.patch_contracts import (
    AddTableColumnOp,
    AddTableRowOp,
    DeleteTableColumnOp,
    DeleteTableRowOp,
    RenameTableColumnOp,
    SetTableCellOp,
    TableDiffResponse,
)
from grafy_api.features.artifacts.tables.patching import (
    PatchedTable,
    apply_table_patch,
)

BASE_ID = UUID("00000000-0000-0000-0000-000000000001")
TARGET_ID = UUID("00000000-0000-0000-0000-000000000002")


def _column(
    name: str,
    value_type: TableValueType = TableValueType.TEXT,
    identity_hint: TableIdentityHint | None = None,
) -> TableColumn:
    return TableColumn(
        id=name,
        title=name,
        value_type=value_type,
        identity_hint=identity_hint,
    )


def _table() -> Table:
    return Table(
        columns=[
            _column("id", TableValueType.INTEGER),
            _column("value"),
        ],
        rows=[
            {"id": 1, "value": "a"},
            {"id": 2, "value": "b"},
            {"id": 3, "value": "c"},
        ],
    )


def _metadata(base_id: UUID, outcome: PatchedTable) -> JsonObject:
    return cast(
        JsonObject,
        {
            "table_patch": {
                "base_artifact_id": str(base_id),
                "op_counts": outcome.op_counts,
                "row_index_map": [
                    run.model_dump(mode="json") for run in outcome.row_index_map
                ],
                "added_row_indices": outcome.added_row_indices,
                "modified_row_indices": outcome.modified_row_indices,
                "deleted_base_row_indices": outcome.deleted_base_row_indices,
                "delete_reasons": outcome.delete_reasons,
                "column_renames": outcome.column_renames,
                "added_columns": outcome.added_columns,
                "deleted_columns": outcome.deleted_columns,
                "note": None,
            }
        },
    )


def _diff(
    base: Table,
    target: Table,
    *,
    metadata: JsonObject | None = None,
    hops: list[PatchHop] | None = None,
    limit: int = 500,
) -> TableDiffResponse:
    return compute_table_diff(
        base,
        target,
        base_artifact_id=BASE_ID,
        target_artifact_id=TARGET_ID,
        target_metadata=metadata or cast(JsonObject, {}),
        hops=hops,
        limit=limit,
    )


def test_direct_patch_metadata_maps_rows_and_renamed_columns() -> None:
    base = _table()
    outcome = apply_table_patch(
        base,
        [
            SetTableCellOp(op="set_cell", row_index=0, column="value", value="A"),
            DeleteTableRowOp(op="delete_row", row_index=1, reason="duplicate"),
            RenameTableColumnOp(op="rename_column", old_name="id", new_name="key"),
        ],
    )

    result = _diff(base, outcome.table, metadata=_metadata(BASE_ID, outcome))

    assert result.method == "patch_metadata"
    assert result.summary.deleted_rows == 1
    assert result.summary.modified_cells == 1
    assert result.deleted_rows[0].reason == "duplicate"
    assert result.columns.renamed[0].base == "id"
    assert result.columns.renamed[0].target == "key"
    assert result.modified_cells[0].base_column == "value"


def test_malformed_metadata_falls_back_instead_of_raising() -> None:
    base = _table()
    malformed = cast(
        JsonObject,
        {"table_patch": {"base_artifact_id": "not-a-uuid", "row_index_map": "bad"}},
    )

    result = _diff(base, base, metadata=malformed)

    assert result.method == "matched"
    assert result.summary.unchanged_rows == 3


def test_multi_hop_composition_maps_delete_reasons_and_column_renames() -> None:
    base = _table()
    first = apply_table_patch(
        base,
        [DeleteTableRowOp(op="delete_row", row_index=0, reason="first reason")],
    )
    first_id = UUID("00000000-0000-0000-0000-000000000003")
    second = apply_table_patch(
        first.table,
        [RenameTableColumnOp(op="rename_column", old_name="id", new_name="key")],
    )
    second_id = UUID("00000000-0000-0000-0000-000000000004")
    third = apply_table_patch(
        second.table,
        [RenameTableColumnOp(op="rename_column", old_name="key", new_name="id2")],
    )
    third_id = UUID("00000000-0000-0000-0000-000000000005")
    hops = [
        PatchHop(first_id, len(first.table.rows), _metadata(BASE_ID, first)),
        PatchHop(second_id, len(second.table.rows), _metadata(first_id, second)),
        PatchHop(third_id, len(third.table.rows), _metadata(second_id, third)),
    ]

    result = compute_table_diff(
        base,
        third.table,
        base_artifact_id=BASE_ID,
        target_artifact_id=third_id,
        target_metadata=cast(JsonObject, {}),
        hops=hops,
    )

    assert result.method == "patch_metadata"
    assert result.deleted_rows[0].reason == "first reason"
    assert result.columns.renamed[0].base == "id"
    assert result.columns.renamed[0].target == "id2"


def test_row_added_in_a_middle_hop_and_deleted_later_disappears() -> None:
    base = _table()
    first = apply_table_patch(
        base,
        [SetTableCellOp(op="set_cell", row_index=0, column="value", value="A")],
    )
    first_id = UUID("00000000-0000-0000-0000-000000000003")
    # Add a row through the public operation model, then remove that target row.
    with_addition = apply_table_patch(
        first.table,
        [AddTableRowOp(op="add_row", values={"id": 9, "value": "new"})],
    )
    addition_id = UUID("00000000-0000-0000-0000-000000000004")
    final = apply_table_patch(
        with_addition.table,
        [DeleteTableRowOp(op="delete_row", row_index=3)],
    )
    final_id = UUID("00000000-0000-0000-0000-000000000005")
    hops = [
        PatchHop(first_id, len(first.table.rows), _metadata(BASE_ID, first)),
        PatchHop(
            addition_id,
            len(with_addition.table.rows),
            _metadata(first_id, with_addition),
        ),
        PatchHop(final_id, len(final.table.rows), _metadata(addition_id, final)),
    ]

    result = compute_table_diff(
        base,
        final.table,
        base_artifact_id=BASE_ID,
        target_artifact_id=final_id,
        target_metadata=cast(JsonObject, {}),
        hops=hops,
    )

    assert result.method == "patch_metadata"
    assert result.summary.added_rows == 0
    assert result.summary.target_rows == 3


def test_natural_key_matching_handles_reordering_and_real_cell_changes() -> None:
    columns = [
        _column("id", TableValueType.INTEGER, "natural_key"),
        _column("value"),
    ]
    base = Table(
        columns=columns,
        rows=[{"id": 1, "value": "a"}, {"id": 2, "value": "b"}],
    )
    target = Table(
        columns=columns,
        rows=[{"id": 2, "value": "changed"}, {"id": 1, "value": "a"}],
    )

    result = _diff(base, target)

    assert result.summary.modified_rows == 1
    assert result.summary.unchanged_rows == 1
    assert result.modified_cells[0].base_row_index == 1
    assert result.modified_cells[0].row_index == 0


def test_positional_pair_with_zero_equal_cells_becomes_delete_plus_add() -> None:
    columns = [_column("a"), _column("b")]
    base = Table(columns=columns, rows=[{"a": "x", "b": "y"}])
    target = Table(columns=columns, rows=[{"a": "z", "b": "w"}])

    result = _diff(base, target)

    assert result.summary.added_rows == 1
    assert result.summary.deleted_rows == 1
    assert result.summary.modified_rows == 0


def test_positional_pair_with_one_equal_cell_reports_only_the_changed_cell() -> None:
    columns = [_column("a"), _column("b")]
    base = Table(columns=columns, rows=[{"a": "x", "b": "y"}])
    target = Table(columns=columns, rows=[{"a": "x", "b": "w"}])

    result = _diff(base, target)

    assert result.summary.modified_rows == 1
    assert result.summary.modified_cells == 1
    assert result.modified_cells[0].column == "b"


def test_canonical_comparison_distinguishes_bool_and_number_but_unifies_integral_number() -> (
    None
):
    columns = [
        _column("value", TableValueType.UNKNOWN),
        _column("same"),
    ]
    base = Table(columns=columns, rows=[{"value": True, "same": "x"}])
    target = Table(columns=columns, rows=[{"value": 1, "same": "x"}])

    result = _diff(base, target)
    assert result.summary.modified_cells == 1

    number_column = [_column("value", TableValueType.NUMBER)]
    base_number = Table(columns=number_column, rows=[{"value": 1}])
    target_number = Table(columns=number_column, rows=[{"value": 1.0}])
    number_result = _diff(base_number, target_number)
    assert number_result.summary.modified_cells == 0


def test_preview_budget_preserves_complete_summary() -> None:
    columns = [_column(str(index)) for index in range(30)] + [_column("same")]
    base = Table(
        columns=columns,
        rows=[
            {
                **{str(index): "before" for index in range(30)},
                "same": "unchanged",
            }
        ],
    )
    target = Table(
        columns=columns,
        rows=[
            {
                **{str(index): "after" for index in range(30)},
                "same": "unchanged",
            }
        ],
    )

    result = _diff(base, target, limit=500)

    assert result.summary.modified_cells == 30
    assert len(result.modified_cells) == 30
    assert result.truncated is False

    limited = _diff(base, target, limit=5)
    assert limited.summary.modified_cells == 30
    assert len(limited.modified_cells) == 5
    assert limited.truncated is True


def test_added_row_preview_is_capped_at_25_cells() -> None:
    columns = [_column(str(index)) for index in range(30)]
    base = Table(columns=columns, rows=[])
    target = Table(
        columns=columns,
        rows=[{str(index): "value" for index in range(30)}],
    )

    result = _diff(base, target, limit=500)

    assert result.summary.added_rows == 1
    assert len(result.added_rows[0].cells) == 25
    assert result.added_rows[0].cells_truncated is True
    assert result.truncated is True


def test_large_matcher_does_not_do_quadratic_cell_comparisons(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    row_count = 50_000
    columns = [_column("id", TableValueType.INTEGER), _column("value")]
    base = Table(
        columns=columns,
        rows=[{"id": index, "value": f"v{index}"} for index in range(row_count)],
    )
    target = Table(
        columns=columns,
        rows=[
            {"id": index, "value": f"v{index}"}
            for index in range(row_count - 1, -1, -1)
        ],
    )
    original = diff_module.canonical_value
    comparisons = 0

    def counted(value: TableValue, *, numeric: bool = False) -> str:
        nonlocal comparisons
        comparisons += 1
        return original(value, numeric=numeric)

    monkeypatch.setattr(diff_module, "canonical_value", counted)

    result = _diff(base, target, limit=1)

    assert result.summary.base_rows == row_count
    assert result.summary.target_rows == row_count
    assert comparisons < 1_000_000


def test_zero_column_self_diff_reports_every_row_unchanged() -> None:
    table = Table(columns=[], rows=[{}, {}, {}])

    result = _diff(table, table)

    assert result.method == "matched"
    assert result.summary.added_rows == 0
    assert result.summary.deleted_rows == 0
    assert result.summary.modified_rows == 0
    assert result.summary.modified_cells == 0
    assert result.summary.unchanged_rows == 3
    assert result.added_rows == []
    assert result.deleted_rows == []
    assert result.modified_cells == []
    assert result.truncated is False


@pytest.mark.parametrize(("base_rows", "target_rows"), [(3000, 0), (0, 3000)])
def test_zero_column_row_previews_consume_the_limit_budget(
    base_rows: int, target_rows: int
) -> None:
    base = Table(columns=[], rows=[{} for _ in range(base_rows)])
    target = Table(columns=[], rows=[{} for _ in range(target_rows)])

    result = _diff(base, target, limit=1)

    assert result.summary.base_rows == base_rows
    assert result.summary.target_rows == target_rows
    assert result.summary.deleted_rows == base_rows
    assert result.summary.added_rows == target_rows
    assert len(result.deleted_rows) + len(result.added_rows) == 1
    assert result.truncated is True


def test_delete_then_readd_same_column_across_two_patches() -> None:
    base = Table(
        columns=[
            _column("id", TableValueType.INTEGER),
            _column("value"),
            _column("x"),
        ],
        rows=[{"id": 1, "value": "a", "x": "old"}],
    )
    first = apply_table_patch(base, [DeleteTableColumnOp(op="delete_column", name="x")])
    first_id = UUID("00000000-0000-0000-0000-000000000003")
    second = apply_table_patch(
        first.table,
        [
            AddTableColumnOp(
                op="add_column",
                name="x",
                type=TableValueType.TEXT,
                default="new",
            )
        ],
    )
    second_id = UUID("00000000-0000-0000-0000-000000000004")
    hops = [
        PatchHop(first_id, len(first.table.rows), _metadata(BASE_ID, first)),
        PatchHop(second_id, len(second.table.rows), _metadata(first_id, second)),
    ]

    result = compute_table_diff(
        base,
        second.table,
        base_artifact_id=BASE_ID,
        target_artifact_id=second_id,
        target_metadata=cast(JsonObject, {}),
        hops=hops,
    )

    assert result.method == "patch_metadata"
    assert result.columns.removed == ["x"]
    assert result.columns.added == ["x"]
    assert result.summary.modified_cells == 0
    assert result.summary.unchanged_rows == 1


@pytest.mark.parametrize(
    "tamper", ["overlapping_runs", "wrong_row_count", "wrong_base_artifact_id"]
)
def test_tampered_patch_metadata_cleanly_falls_back_to_matched(
    tamper: str,
) -> None:
    base = _table()
    outcome = apply_table_patch(
        base,
        [
            SetTableCellOp(op="set_cell", row_index=0, column="value", value="A"),
            DeleteTableRowOp(op="delete_row", row_index=1),
        ],
    )
    metadata = cast(dict[str, Any], _metadata(BASE_ID, outcome))
    patch = cast(dict[str, Any], metadata["table_patch"])
    hops: list[PatchHop] | None = None
    if tamper == "overlapping_runs":
        runs = cast(list[dict[str, int]], patch["row_index_map"])
        runs[1]["base_start"] = 0
    elif tamper == "wrong_row_count":
        hops = [
            PatchHop(
                TARGET_ID,
                len(outcome.table.rows) + 1,
                cast(JsonObject, metadata),
            )
        ]
    else:
        patch["base_artifact_id"] = str(UUID("00000000-0000-0000-0000-000000000009"))

    result = _diff(
        base,
        outcome.table,
        metadata=cast(JsonObject, metadata),
        hops=hops,
    )

    assert result.method == "matched"
    assert result.summary.base_rows == 3
    assert result.summary.target_rows == 2
    assert result.summary.deleted_rows == 1
    assert result.summary.added_rows == 0
    assert result.summary.modified_cells == 1
    assert result.summary.unchanged_rows == 1
