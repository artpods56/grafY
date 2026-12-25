"""Diff two tables by composed patch metadata or a bounded row matcher.

Patch metadata supplies only row and column correspondence. Every reported cell
change is still computed from the two real tables, so an edit followed by a
revert is not reported. Missing or malformed metadata always selects the
matcher instead of escaping as a server error.
"""

from __future__ import annotations

import json
from bisect import bisect_left
from collections import Counter
from collections.abc import Sequence
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Final, Literal, cast
from uuid import UUID

from grafy_core.artifacts import JsonObject
from grafy_core.contracts.table import (
    Table,
    TableColumn,
    TableValue,
    TableValueType,
)

from grafy_api.features.artifacts.errors import InvalidTablePatchError
from grafy_api.features.artifacts.tables.contracts import TableCellPreviewResponse
from grafy_api.features.artifacts.tables.patch_contracts import (
    RowRun,
    TableDiffCell,
    TableDiffColumns,
    TableDiffResponse,
    TableDiffRow,
    TableDiffSummary,
    TableRenamedColumn,
    TableRetypedColumn,
)

MAX_LINEAGE_HOPS: Final = 256
MAX_PREVIEW_CELL_CHARACTERS: Final = 256
MAX_ROW_PREVIEW_CELLS: Final = 25


@dataclass(frozen=True, slots=True)
class PatchHop:
    """One child artifact on a lineage, oldest first when composing."""

    artifact_id: UUID
    row_count: int | None
    metadata: JsonObject


@dataclass(frozen=True, slots=True)
class _ColumnPair:
    base_index: int
    target_index: int
    base: TableColumn
    target: TableColumn

    @property
    def numeric(self) -> bool:
        return (
            self.base.value_type is TableValueType.NUMBER
            or self.target.value_type is TableValueType.NUMBER
        )


@dataclass(frozen=True, slots=True)
class _Correspondence:
    pairs: list[tuple[int, int]]
    deleted: list[tuple[int, str | None]]
    added: list[int]
    column_map: dict[str, str]
    added_columns: list[str]
    deleted_columns: list[str]


@dataclass(frozen=True, slots=True)
class _HopPatch:
    base_artifact_id: UUID
    row_count: int
    runs: list[RowRun]
    added_rows: list[int]
    modified_rows: list[int]
    deleted_rows: list[int]
    delete_reasons: dict[int, str]
    renames: dict[str, str]
    added_columns: list[str]
    deleted_columns: list[str]
    op_counts: dict[str, int]


@dataclass(slots=True)
class _RowState:
    runs: list[RowRun]
    added: dict[int, int]
    row_count: int
    delete_reasons: dict[int, str]
    next_token: int = 0


@dataclass(frozen=True, slots=True)
class _ColumnLineage:
    token: int
    name: str
    base_id: str | None


@dataclass(slots=True)
class _ColumnState:
    lineages: list[_ColumnLineage]
    next_token: int


@dataclass(frozen=True, slots=True)
class _RowInfo:
    cells: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class _ModifiedCell:
    base_row: int
    target_row: int
    base_column: TableColumn
    target_column: TableColumn
    before: TableValue
    after: TableValue


def _is_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _int_list(value: object) -> list[int] | None:
    if not isinstance(value, list):
        return None
    raw = cast(list[object], value)
    result: list[int] = []
    for item in raw:
        if not _is_int(item):
            return None
        result.append(cast(int, item))
    if len(result) != len(set(result)):
        return None
    return result


def _string_list(value: object) -> list[str] | None:
    if not isinstance(value, list):
        return None
    raw = cast(list[object], value)
    result: list[str] = []
    for item in raw:
        if not isinstance(item, str) or not item:
            return None
        result.append(item)
    if len(result) != len(set(result)):
        return None
    return result


def _string_dict(value: object) -> dict[str, str] | None:
    if not isinstance(value, dict):
        return None
    raw = cast(dict[object, object], value)
    result: dict[str, str] = {}
    for key, item in raw.items():
        if not isinstance(key, str) or not isinstance(item, str):
            return None
        result[key] = item
    return result


def _op_counts(value: object) -> dict[str, int] | None:
    if not isinstance(value, dict):
        return None
    raw = cast(dict[object, object], value)
    result: dict[str, int] = {}
    for key, item in raw.items():
        if not isinstance(key, str) or not _is_int(item) or cast(int, item) < 0:
            return None
        result[key] = cast(int, item)
    return result


def _parse_uuid(value: object) -> UUID | None:
    if not isinstance(value, str):
        return None
    try:
        return UUID(value)
    except ValueError:
        return None


def _runs(value: object) -> list[RowRun] | None:
    if not isinstance(value, list):
        return None
    raw = cast(list[object], value)
    result: list[RowRun] = []
    for item in raw:
        if not isinstance(item, dict):
            return None
        entry = cast(dict[object, object], item)
        if set(entry) != {"base_start", "target_start", "count"}:
            return None
        base_start = entry["base_start"]
        target_start = entry["target_start"]
        count = entry["count"]
        if (
            not _is_int(base_start)
            or not _is_int(target_start)
            or not _is_int(count)
            or cast(int, base_start) < 0
            or cast(int, target_start) < 0
            or cast(int, count) < 1
        ):
            return None
        result.append(
            RowRun(
                base_start=cast(int, base_start),
                target_start=cast(int, target_start),
                count=cast(int, count),
            )
        )
    return result


def _run_containing(
    runs: Sequence[RowRun], index: int, *, target: bool
) -> RowRun | None:
    """Find a run by its base or target coordinate using binary search."""
    low = 0
    high = len(runs)
    while low < high:
        middle = (low + high) // 2
        run = runs[middle]
        start = run.target_start if target else run.base_start
        if start <= index:
            low = middle + 1
        else:
            high = middle
    candidate = low - 1
    if candidate < 0:
        return None
    run = runs[candidate]
    start = run.target_start if target else run.base_start
    if start <= index < start + run.count:
        return run
    return None


def _validate_run_order(runs: Sequence[RowRun]) -> bool:
    previous_base_end = 0
    previous_target_end = 0
    for index, run in enumerate(runs):
        if index and (
            run.base_start < previous_base_end or run.target_start < previous_target_end
        ):
            return False
        if (
            index
            and run.base_start == previous_base_end
            and run.target_start == previous_target_end
        ):
            # Stored maps are maximal; accepting split runs would make two
            # different metadata shapes claim the same fast path.
            return False
        previous_base_end = run.base_start + run.count
        previous_target_end = run.target_start + run.count
    return True


def _parse_hop(
    hop: PatchHop,
    *,
    expected_base: UUID,
    previous_rows: int,
    previous_columns: Sequence[str],
) -> _HopPatch | None:
    """Parse and fully check one untrusted metadata hop."""
    try:
        raw_patch = hop.metadata.get("table_patch")
        if not isinstance(raw_patch, dict):
            return None
        patch = cast(dict[str, object], raw_patch)
        required = {
            "base_artifact_id",
            "op_counts",
            "row_index_map",
            "added_row_indices",
            "modified_row_indices",
            "deleted_base_row_indices",
            "delete_reasons",
            "column_renames",
            "added_columns",
            "deleted_columns",
        }
        if not required.issubset(patch):
            return None
        note = patch.get("note")
        if note is not None and not isinstance(note, str):
            return None
        base_id = _parse_uuid(patch["base_artifact_id"])
        if base_id is None or base_id != expected_base:
            return None
        row_count = hop.row_count
        if row_count is None:
            metadata_row_count = hop.metadata.get("row_count")
            row_count = (
                cast(int, metadata_row_count) if _is_int(metadata_row_count) else None
            )
        if row_count is None or row_count < 0:
            return None

        runs = _runs(patch["row_index_map"])
        added_rows = _int_list(patch["added_row_indices"])
        modified_rows = _int_list(patch["modified_row_indices"])
        deleted_rows = _int_list(patch["deleted_base_row_indices"])
        renames = _string_dict(patch["column_renames"])
        added_columns = _string_list(patch["added_columns"])
        deleted_columns = _string_list(patch["deleted_columns"])
        op_counts = _op_counts(patch["op_counts"])
        if (
            runs is None
            or added_rows is None
            or modified_rows is None
            or deleted_rows is None
            or renames is None
            or added_columns is None
            or deleted_columns is None
            or op_counts is None
            or not _validate_run_order(runs)
            or len(runs) > 101
            or len(added_rows) > 100
            or len(modified_rows) > 100
            or len(deleted_rows) > 100
            or len(renames) > 100
            or len(added_columns) > 100
            or len(deleted_columns) > 100
        ):
            return None
        if any(
            run.base_start + run.count > previous_rows
            or run.target_start + run.count > row_count
            for run in runs
        ):
            return None
        if any(index < 0 or index >= row_count for index in added_rows):
            return None
        if any(index < 0 or index >= row_count for index in modified_rows):
            return None
        if any(index < 0 or index >= previous_rows for index in deleted_rows):
            return None

        # Runs cover survivors, while the explicit lists cover the other rows.
        # Together with disjointness and the count checks this proves complete
        # coverage without allocating a boolean entry for every row.
        if sum(run.count for run in runs) + len(deleted_rows) != previous_rows:
            return None
        if sum(run.count for run in runs) + len(added_rows) != row_count:
            return None
        for index in deleted_rows:
            if _run_containing(runs, index, target=False) is not None:
                return None
        for index in added_rows:
            if _run_containing(runs, index, target=True) is not None:
                return None
        for index in modified_rows:
            if _run_containing(runs, index, target=True) is None:
                return None

        raw_reasons = patch["delete_reasons"]
        reasons = _string_dict(raw_reasons)
        if reasons is None or len(reasons) > 100:
            return None
        delete_reasons: dict[int, str] = {}
        for key, reason in reasons.items():
            if not key.isdigit():
                return None
            index = int(key)
            if str(index) != key or index not in deleted_rows:
                return None
            delete_reasons[index] = reason

        previous_names = set(previous_columns)
        if any(name not in previous_names for name in renames):
            return None
        if any(name not in previous_names for name in deleted_columns):
            return None
        if set(renames).intersection(deleted_columns):
            return None
        if any(name in previous_names for name in added_columns):
            return None
        if any(not new_name for new_name in renames.values()):
            return None
        return _HopPatch(
            base_artifact_id=base_id,
            row_count=row_count,
            runs=runs,
            added_rows=added_rows,
            modified_rows=modified_rows,
            deleted_rows=deleted_rows,
            delete_reasons=delete_reasons,
            renames=renames,
            added_columns=added_columns,
            deleted_columns=deleted_columns,
            op_counts=op_counts,
        )
    except Exception:
        # Metadata is explicitly untrusted. A bad shape is a matcher fallback,
        # never a 500 response.
        return None


def _compact_runs(runs: Sequence[RowRun]) -> list[RowRun]:
    if not runs:
        return []
    ordered = sorted(runs, key=lambda run: (run.base_start, run.target_start))
    result: list[RowRun] = []
    current = ordered[0]
    for run in ordered[1:]:
        if (
            run.base_start == current.base_start + current.count
            and run.target_start == current.target_start + current.count
        ):
            current = RowRun(
                base_start=current.base_start,
                target_start=current.target_start,
                count=current.count + run.count,
            )
        else:
            result.append(current)
            current = run
    result.append(current)
    return result


def _intersect_runs(old: Sequence[RowRun], step: Sequence[RowRun]) -> list[RowRun]:
    """Intersect original-base -> old-target runs with old-base -> new-target."""
    result: list[RowRun] = []
    old_position = 0
    step_position = 0
    while old_position < len(old) and step_position < len(step):
        old_run = old[old_position]
        step_run = step[step_position]
        old_end = old_run.target_start + old_run.count
        step_end = step_run.base_start + step_run.count
        start = max(old_run.target_start, step_run.base_start)
        end = min(old_end, step_end)
        if start < end:
            old_offset = start - old_run.target_start
            step_offset = start - step_run.base_start
            result.append(
                RowRun(
                    base_start=old_run.base_start + old_offset,
                    target_start=step_run.target_start + step_offset,
                    count=end - start,
                )
            )
        if old_end < step_end:
            old_position += 1
        elif step_end < old_end:
            step_position += 1
        else:
            old_position += 1
            step_position += 1
    return _compact_runs(result)


def _apply_row_hop(state: _RowState, patch: _HopPatch) -> bool:
    new_runs = _intersect_runs(state.runs, patch.runs)
    for previous_index, reason in patch.delete_reasons.items():
        old_run = _run_containing(state.runs, previous_index, target=True)
        if old_run is not None:
            base_index = old_run.base_start + previous_index - old_run.target_start
            state.delete_reasons[base_index] = reason

    new_added: dict[int, int] = {}
    for old_index, token in state.added.items():
        step_run = _run_containing(patch.runs, old_index, target=False)
        if step_run is None:
            continue
        new_index = step_run.target_start + old_index - step_run.base_start
        new_added[new_index] = token
    for new_index in patch.added_rows:
        new_added[new_index] = state.next_token
        state.next_token += 1
    if sum(run.count for run in new_runs) + len(new_added) != patch.row_count:
        return False
    state.runs = new_runs
    state.added = new_added
    state.row_count = patch.row_count
    return True


def _apply_column_hop(state: _ColumnState, patch: _HopPatch) -> bool:
    previous_names = {lineage.name for lineage in state.lineages}
    if len(previous_names) != len(state.lineages):
        return False
    if any(name not in previous_names for name in patch.renames):
        return False
    if any(name not in previous_names for name in patch.deleted_columns):
        return False
    if any(name in previous_names for name in patch.added_columns):
        return False
    lineages: list[_ColumnLineage] = []
    for lineage in state.lineages:
        if lineage.name in patch.deleted_columns:
            continue
        lineages.append(
            _ColumnLineage(
                token=lineage.token,
                name=patch.renames.get(lineage.name, lineage.name),
                base_id=lineage.base_id,
            )
        )
    for name in patch.added_columns:
        lineages.append(_ColumnLineage(state.next_token, name, None))
        state.next_token += 1
    names = [lineage.name for lineage in lineages]
    if len(names) != len(set(names)):
        return False
    state.lineages = lineages
    return True


def _expand_runs(runs: Sequence[RowRun]) -> list[tuple[int, int]]:
    return [
        (run.base_start + offset, run.target_start + offset)
        for run in runs
        for offset in range(run.count)
    ]


def _deleted_indices(runs: Sequence[RowRun], base_rows: int) -> list[int]:
    deleted: list[int] = []
    cursor = 0
    for run in runs:
        deleted.extend(range(cursor, run.base_start))
        cursor = run.base_start + run.count
    deleted.extend(range(cursor, base_rows))
    return deleted


def _compose_correspondence(
    *,
    base_rows: int,
    base_columns: Sequence[TableColumn],
    target_rows: int,
    target_columns: Sequence[TableColumn],
    base_artifact_id: UUID,
    hops: Sequence[PatchHop],
) -> _Correspondence | None:
    if not hops or len(hops) > MAX_LINEAGE_HOPS:
        return None
    row_state = _RowState(
        runs=(
            [RowRun(base_start=0, target_start=0, count=base_rows)] if base_rows else []
        ),
        added={},
        row_count=base_rows,
        delete_reasons={},
    )
    column_state = _ColumnState(
        lineages=[
            _ColumnLineage(token=index, name=column.id, base_id=column.id)
            for index, column in enumerate(base_columns)
        ],
        next_token=len(base_columns),
    )
    previous_id = base_artifact_id
    previous_rows = base_rows
    previous_columns = [column.id for column in base_columns]
    for hop in hops:
        patch = _parse_hop(
            hop,
            expected_base=previous_id,
            previous_rows=previous_rows,
            previous_columns=previous_columns,
        )
        if patch is None:
            return None
        if not _apply_row_hop(row_state, patch):
            return None
        if not _apply_column_hop(column_state, patch):
            return None
        previous_id = hop.artifact_id
        previous_rows = patch.row_count
        previous_columns = [lineage.name for lineage in column_state.lineages]

    if row_state.row_count != target_rows:
        return None
    if [lineage.name for lineage in column_state.lineages] != [
        column.id for column in target_columns
    ]:
        return None
    pairs = _expand_runs(row_state.runs)
    added = sorted(row_state.added)
    deleted = _deleted_indices(row_state.runs, base_rows)
    if len(pairs) + len(added) != target_rows:
        return None
    if len(pairs) + len(deleted) != base_rows:
        return None
    column_map = {
        lineage.base_id: lineage.name
        for lineage in column_state.lineages
        if lineage.base_id is not None
    }
    deleted_columns = [
        column.id for column in base_columns if column.id not in column_map
    ]
    added_columns = [
        lineage.name for lineage in column_state.lineages if lineage.base_id is None
    ]
    return _Correspondence(
        pairs=pairs,
        deleted=[(index, row_state.delete_reasons.get(index)) for index in deleted],
        added=added,
        column_map=column_map,
        added_columns=added_columns,
        deleted_columns=deleted_columns,
    )


def compose_patch_metadata(
    hops: Sequence[PatchHop],
    *,
    base_artifact_id: UUID,
    base_total: int,
    base_columns: Sequence[TableColumn] | None = None,
    target_columns: Sequence[TableColumn] | None = None,
) -> JsonObject | None:
    """Compose hops into one metadata object, or return None to fall back.

    The optional schemas let callers validate column lineage without loading
    intermediate tables. When schemas are omitted, only column-free metadata
    can be composed; row-only users can still use this helper for old artifacts.
    """
    if not hops:
        return None
    last = hops[-1]
    if last.row_count is None:
        return None
    has_column_ops = any(
        isinstance(hop.metadata.get("table_patch"), dict)
        and any(
            cast(dict[str, object], hop.metadata["table_patch"]).get(key)
            for key in ("column_renames", "added_columns", "deleted_columns")
        )
        for hop in hops
    )
    if (base_columns is None or target_columns is None) and has_column_ops:
        return None
    correspondence = _compose_correspondence(
        base_rows=base_total,
        base_columns=base_columns or [],
        target_rows=last.row_count,
        target_columns=target_columns or [],
        base_artifact_id=base_artifact_id,
        hops=hops,
    )
    if correspondence is None:
        return None
    op_counts: Counter[str] = Counter()
    for hop in hops:
        raw = hop.metadata.get("table_patch")
        if not isinstance(raw, dict):
            return None
        counts = _op_counts(cast(dict[str, object], raw).get("op_counts"))
        if counts is None:
            return None
        op_counts.update(counts)
    patch: dict[str, object] = {
        "base_artifact_id": str(base_artifact_id),
        "op_counts": dict(op_counts),
        "row_index_map": [
            run.model_dump(mode="json")
            for run in _runs_from_pairs(correspondence.pairs)
        ],
        "added_row_indices": correspondence.added,
        "modified_row_indices": [],
        "deleted_base_row_indices": [index for index, _ in correspondence.deleted],
        "delete_reasons": {
            str(index): reason
            for index, reason in correspondence.deleted
            if reason is not None
        },
        "column_renames": {
            base: target
            for base, target in correspondence.column_map.items()
            if base != target
        },
        "added_columns": correspondence.added_columns,
        "deleted_columns": correspondence.deleted_columns,
        "note": None,
    }
    return cast(JsonObject, {"table_patch": patch})


def _runs_from_pairs(pairs: Sequence[tuple[int, int]]) -> list[RowRun]:
    if not pairs:
        return []
    runs: list[RowRun] = []
    start_base, start_target = pairs[0]
    previous_base, previous_target = pairs[0]
    for base, target in pairs[1:]:
        if base == previous_base + 1 and target == previous_target + 1:
            previous_base, previous_target = base, target
            continue
        runs.append(
            RowRun(
                base_start=start_base,
                target_start=start_target,
                count=previous_base - start_base + 1,
            )
        )
        start_base, start_target = base, target
        previous_base, previous_target = base, target
    runs.append(
        RowRun(
            base_start=start_base,
            target_start=start_target,
            count=previous_base - start_base + 1,
        )
    )
    return runs


def canonical_value(value: TableValue, *, numeric: bool = False) -> str:
    """Canonical JSON with one numeric exception for NUMBER columns."""
    if numeric and isinstance(value, int | float) and not isinstance(value, bool):
        try:
            decoded = Decimal(str(value))
        except InvalidOperation:
            decoded = Decimal("NaN")
        if decoded.is_finite():
            if decoded == 0:
                return "number:0"
            rendered = format(decoded, "f")
            if decoded == decoded.to_integral_value():
                rendered = rendered.split(".", 1)[0]
            elif "." in rendered:
                rendered = rendered.rstrip("0").rstrip(".")
            return f"number:{rendered}"
    try:
        return json.dumps(
            value,
            allow_nan=False,
            ensure_ascii=False,
            sort_keys=True,
            separators=(",", ":"),
        )
    except (ValueError, TypeError):
        # Invalid stored numbers still compare deterministically; patch writing
        # refuses them, while diffing old artifacts must not fail unexpectedly.
        return f"invalid:{type(value).__name__}:{value!r}"


def _column_pairs(
    base: Table,
    target: Table,
    column_map: dict[str, str],
) -> list[_ColumnPair]:
    target_indices = {column.id: index for index, column in enumerate(target.columns)}
    target_by_id = {column.id: column for column in target.columns}
    pairs: list[_ColumnPair] = []
    for base_index, base_column in enumerate(base.columns):
        target_id = column_map.get(base_column.id)
        if target_id is None or target_id not in target_by_id:
            continue
        target_index = target_indices[target_id]
        pairs.append(
            _ColumnPair(
                base_index=base_index,
                target_index=target_index,
                base=base_column,
                target=target_by_id[target_id],
            )
        )
    return pairs


def _row_infos(
    rows: Sequence[dict[str, TableValue]],
    pairs: Sequence[_ColumnPair],
    *,
    base: bool,
) -> list[_RowInfo]:
    result: list[_RowInfo] = []
    for row in rows:
        cells: list[str] = []
        for pair in pairs:
            column = pair.base if base else pair.target
            value = row.get(column.id)
            cells.append(canonical_value(value, numeric=pair.numeric))
        result.append(_RowInfo(cells=tuple(cells)))
    return result


def _fallback_columns(base: Table, target: Table) -> _Correspondence:
    base_ids = {column.id for column in base.columns}
    target_ids = {column.id for column in target.columns}
    return _Correspondence(
        pairs=[],
        deleted=[],
        added=[],
        column_map={
            column.id: column.id for column in base.columns if column.id in target_ids
        },
        added_columns=[
            column.id for column in target.columns if column.id not in base_ids
        ],
        deleted_columns=[
            column.id for column in base.columns if column.id not in target_ids
        ],
    )


def _natural_key_correspondence(
    base: Table,
    target: Table,
    pairs: Sequence[_ColumnPair],
    columns: _Correspondence,
) -> _Correspondence | None:
    natural = [
        pair
        for pair in pairs
        if pair.base.identity_hint == "natural_key"
        and pair.target.identity_hint == "natural_key"
    ]
    if not natural:
        return None

    def keys(
        rows: Sequence[dict[str, TableValue]], *, base_side: bool
    ) -> list[tuple[str, ...]] | None:
        result: list[tuple[str, ...]] = []
        for row in rows:
            key: list[str] = []
            for pair in natural:
                column = pair.base if base_side else pair.target
                value = row.get(column.id)
                if value is None:
                    return None
                key.append(canonical_value(value, numeric=pair.numeric))
            result.append(tuple(key))
        if len(result) != len(set(result)):
            return None
        return result

    base_keys = keys(base.rows, base_side=True)
    target_keys = keys(target.rows, base_side=False)
    if base_keys is None or target_keys is None:
        return None
    target_by_key = {key: index for index, key in enumerate(target_keys)}
    paired_base: set[int] = set()
    paired_target: set[int] = set()
    row_pairs: list[tuple[int, int]] = []
    for base_index, key in enumerate(base_keys):
        target_index = target_by_key.get(key)
        if target_index is None:
            continue
        row_pairs.append((base_index, target_index))
        paired_base.add(base_index)
        paired_target.add(target_index)
    return _Correspondence(
        pairs=row_pairs,
        deleted=[
            (index, None) for index in range(len(base.rows)) if index not in paired_base
        ],
        added=[
            index for index in range(len(target.rows)) if index not in paired_target
        ],
        column_map=columns.column_map,
        added_columns=columns.added_columns,
        deleted_columns=columns.deleted_columns,
    )


def _longest_increasing_pairs(
    candidates: Sequence[tuple[int, int]],
) -> list[tuple[int, int]]:
    """Patience LIS over target indices, retaining the actual anchor pairs."""
    if not candidates:
        return []
    tails: list[int] = []
    tail_candidates: list[int] = []
    previous: list[int | None] = []
    for index, (_, target_index) in enumerate(candidates):
        position = bisect_left(tails, target_index)
        previous.append(tail_candidates[position - 1] if position else None)
        if position == len(tails):
            tails.append(target_index)
            tail_candidates.append(index)
        else:
            tails[position] = target_index
            tail_candidates[position] = index
    cursor = tail_candidates[-1]
    result: list[tuple[int, int]] = []
    while True:
        result.append(candidates[cursor])
        parent = previous[cursor]
        if parent is None:
            break
        cursor = parent
    result.reverse()
    return result


def _matched_correspondence(base: Table, target: Table) -> _Correspondence:
    columns = _fallback_columns(base, target)
    pairs = _column_pairs(base, target, columns.column_map)
    natural = _natural_key_correspondence(base, target, pairs, columns)
    if natural is not None:
        return natural
    if not pairs:
        return _Correspondence(
            pairs=[],
            deleted=[(index, None) for index in range(len(base.rows))],
            added=list(range(len(target.rows))),
            column_map=columns.column_map,
            added_columns=columns.added_columns,
            deleted_columns=columns.deleted_columns,
        )

    base_info = _row_infos(base.rows, pairs, base=True)
    target_info = _row_infos(target.rows, pairs, base=False)
    base_count = len(base.rows)
    target_count = len(target.rows)
    prefix = 0
    common = min(base_count, target_count)
    while prefix < common and base_info[prefix].cells == target_info[prefix].cells:
        prefix += 1
    suffix = 0
    while (
        suffix < common - prefix
        and base_info[base_count - 1 - suffix].cells
        == target_info[target_count - 1 - suffix].cells
    ):
        suffix += 1

    base_middle = range(prefix, base_count - suffix)
    target_middle = range(prefix, target_count - suffix)
    base_by_hash: dict[tuple[str, ...], list[int]] = {}
    target_by_hash: dict[tuple[str, ...], list[int]] = {}
    for index in base_middle:
        base_by_hash.setdefault(base_info[index].cells, []).append(index)
    for index in target_middle:
        target_by_hash.setdefault(target_info[index].cells, []).append(index)
    candidates = [
        (base_indices[0], target_by_hash[hash_value][0])
        for hash_value, base_indices in base_by_hash.items()
        if len(base_indices) == 1 and len(target_by_hash.get(hash_value, [])) == 1
    ]
    candidates.sort()
    anchors = [(index, index) for index in range(prefix)]
    anchors.extend(_longest_increasing_pairs(candidates))
    anchors.extend(
        (base_count - suffix + offset, target_count - suffix + offset)
        for offset in range(suffix)
    )
    anchors.sort()

    paired_base: set[int] = set()
    paired_target: set[int] = set()
    row_pairs: list[tuple[int, int]] = []

    def add_pair(base_index: int, target_index: int) -> None:
        if base_index in paired_base or target_index in paired_target:
            return
        paired_base.add(base_index)
        paired_target.add(target_index)
        row_pairs.append((base_index, target_index))

    previous_base = -1
    previous_target = -1
    for anchor_base, anchor_target in [*anchors, (base_count, target_count)]:
        base_gap = range(previous_base + 1, anchor_base)
        target_gap = range(previous_target + 1, anchor_target)
        for base_index, target_index in zip(base_gap, target_gap):
            if any(
                before == after
                for before, after in zip(
                    base_info[base_index].cells,
                    target_info[target_index].cells,
                    strict=True,
                )
            ):
                add_pair(base_index, target_index)
        if anchor_base == base_count and anchor_target == target_count:
            break
        add_pair(anchor_base, anchor_target)
        previous_base = anchor_base
        previous_target = anchor_target

    row_pairs.sort()
    return _Correspondence(
        pairs=row_pairs,
        deleted=[
            (index, None) for index in range(base_count) if index not in paired_base
        ],
        added=[index for index in range(target_count) if index not in paired_target],
        column_map=columns.column_map,
        added_columns=columns.added_columns,
        deleted_columns=columns.deleted_columns,
    )


def _preview(value: TableValue) -> TableCellPreviewResponse:
    return TableCellPreviewResponse.from_value(
        value,
        max_cell_characters=MAX_PREVIEW_CELL_CHARACTERS,
    )


def _preview_rows(
    indices: Sequence[int],
    rows: Sequence[dict[str, TableValue]],
    columns: Sequence[TableColumn],
    *,
    remaining: int,
    reasons: dict[int, str | None] | None = None,
) -> tuple[list[TableDiffRow], int, bool]:
    result: list[TableDiffRow] = []
    truncated = False
    for row_index in indices:
        row = rows[row_index]
        values = [(column.id, row.get(column.id)) for column in columns]
        if values and remaining <= 0:
            truncated = True
            break
        count = min(len(values), MAX_ROW_PREVIEW_CELLS, remaining)
        cells: dict[str, TableCellPreviewResponse] = {}
        row_truncated = count < len(values)
        for column_id, value in values[:count]:
            preview = _preview(value)
            cells[column_id] = preview
            if preview.truncated:
                row_truncated = True
                truncated = True
        result.append(
            TableDiffRow(
                row_index=row_index,
                cells=cells,
                cells_truncated=row_truncated,
                reason=(reasons or {}).get(row_index),
            )
        )
        remaining -= count
        if row_truncated:
            truncated = True
        if values and remaining <= 0 and count < len(values):
            break
    if len(result) < len(indices):
        truncated = True
    return result, remaining, truncated


def _classify(
    base: Table,
    target: Table,
    correspondence: _Correspondence,
    *,
    base_artifact_id: UUID,
    target_artifact_id: UUID,
    method: Literal["patch_metadata", "matched"],
    limit: int,
) -> TableDiffResponse:
    column_pairs = _column_pairs(base, target, correspondence.column_map)
    modified: list[_ModifiedCell] = []
    modified_rows = 0
    unchanged_rows = 0
    for base_index, target_index in correspondence.pairs:
        row_modified = False
        for pair in column_pairs:
            before = base.rows[base_index].get(pair.base.id)
            after = target.rows[target_index].get(pair.target.id)
            if canonical_value(before, numeric=pair.numeric) == canonical_value(
                after, numeric=pair.numeric
            ):
                continue
            modified.append(
                _ModifiedCell(
                    base_row=base_index,
                    target_row=target_index,
                    base_column=pair.base,
                    target_column=pair.target,
                    before=before,
                    after=after,
                )
            )
            row_modified = True
        if row_modified:
            modified_rows += 1
        else:
            unchanged_rows += 1

    target_order = {column.id: index for index, column in enumerate(target.columns)}
    modified.sort(
        key=lambda cell: (
            cell.target_row,
            target_order[cell.target_column.id],
            cell.base_row,
        )
    )
    remaining = limit
    truncated = False
    modified_preview: list[TableDiffCell] = []
    for cell in modified:
        if remaining <= 0:
            truncated = True
            break
        before = _preview(cell.before)
        after = _preview(cell.after)
        modified_preview.append(
            TableDiffCell(
                row_index=cell.target_row,
                base_row_index=cell.base_row,
                column=cell.target_column.id,
                base_column=cell.base_column.id,
                before=before,
                after=after,
            )
        )
        remaining -= 1
        if before.truncated or after.truncated:
            truncated = True
    if len(modified_preview) < len(modified):
        truncated = True

    deleted_indices = [index for index, _ in correspondence.deleted]
    reasons = dict(correspondence.deleted)
    deleted_preview, remaining, deleted_truncated = _preview_rows(
        deleted_indices,
        base.rows,
        base.columns,
        remaining=remaining,
        reasons=reasons,
    )
    added_preview, remaining, added_truncated = _preview_rows(
        correspondence.added,
        target.rows,
        target.columns,
        remaining=remaining,
    )
    truncated = truncated or deleted_truncated or added_truncated

    renamed = [
        TableRenamedColumn(base=column.id, target=correspondence.column_map[column.id])
        for column in base.columns
        if column.id in correspondence.column_map
        and correspondence.column_map[column.id] != column.id
    ]
    retyped = [
        TableRetypedColumn(
            column=pair.target.id,
            before=pair.base.value_type,
            after=pair.target.value_type,
        )
        for pair in column_pairs
        if pair.base.value_type != pair.target.value_type
    ]
    summary = TableDiffSummary(
        base_rows=len(base.rows),
        target_rows=len(target.rows),
        added_rows=len(correspondence.added),
        deleted_rows=len(correspondence.deleted),
        modified_rows=modified_rows,
        modified_cells=len(modified),
        unchanged_rows=unchanged_rows,
    )
    assert summary.base_rows == (
        summary.unchanged_rows + summary.modified_rows + summary.deleted_rows
    )
    assert summary.target_rows == (
        summary.unchanged_rows + summary.modified_rows + summary.added_rows
    )
    return TableDiffResponse(
        base_artifact_id=base_artifact_id,
        target_artifact_id=target_artifact_id,
        method=method,
        summary=summary,
        columns=TableDiffColumns(
            added=correspondence.added_columns,
            removed=correspondence.deleted_columns,
            renamed=renamed,
            retyped=retyped,
        ),
        added_rows=added_preview,
        deleted_rows=deleted_preview,
        modified_cells=modified_preview,
        truncated=truncated,
    )


def compute_table_diff(
    base: Table,
    target: Table,
    *,
    base_artifact_id: UUID,
    target_artifact_id: UUID,
    target_metadata: JsonObject,
    limit: int = 500,
    hops: Sequence[PatchHop] | None = None,
) -> TableDiffResponse:
    """Return a complete summary and a bounded preview of two tables."""
    if limit < 1 or limit > 2000:
        raise InvalidTablePatchError("limit must be between 1 and 2000")
    correspondence: _Correspondence | None = None
    method: Literal["patch_metadata", "matched"] = "matched"
    try:
        if hops is None:
            hops = [
                PatchHop(
                    artifact_id=target_artifact_id,
                    row_count=len(target.rows),
                    metadata=target_metadata,
                )
            ]
        if hops:
            correspondence = _compose_correspondence(
                base_rows=len(base.rows),
                base_columns=base.columns,
                target_rows=len(target.rows),
                target_columns=target.columns,
                base_artifact_id=base_artifact_id,
                hops=hops,
            )
            if correspondence is not None:
                method = "patch_metadata"
    except Exception:
        # Only metadata composition is inside this boundary. Matcher and
        # classifier errors remain visible to the service and its tests.
        correspondence = None
        method = "matched"
    if correspondence is None:
        correspondence = _matched_correspondence(base, target)
        method = "matched"
    return _classify(
        base,
        target,
        correspondence,
        base_artifact_id=base_artifact_id,
        target_artifact_id=target_artifact_id,
        method=method,
        limit=limit,
    )


# A short alias is useful to pure callers and keeps the module symmetric with
# the region diff's compute_* naming.
compute_diff = compute_table_diff


__all__ = [
    "MAX_LINEAGE_HOPS",
    "MAX_PREVIEW_CELL_CHARACTERS",
    "MAX_ROW_PREVIEW_CELLS",
    "PatchHop",
    "compose_patch_metadata",
    "compute_diff",
    "compute_table_diff",
]
