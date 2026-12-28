"""Stable, typed row matches shared by joins and Python lineage declarations."""

from collections.abc import Iterator, Sequence
from typing import Any

from grafy_core.contracts.table import MAX_TABLE_KEY_PAIRS, RowMatchCardinality, Table
from grafy_core.nodes import UserFacingNodeError
from grafy_workbench.table.record_columns import Row
from grafy_workbench.table.relational_helpers import (
    canonical_scalar_key,
    require_columns_bounded,
)

type _Key = tuple[tuple[str, Any], ...]


def match_rows(
    left: Table,
    right: Table,
    *,
    on: Sequence[tuple[str, str]],
    trim_whitespace: bool = True,
    case_insensitive: bool = False,
    strict_text: bool = True,
    match_empty_keys: bool = False,
    cardinality: RowMatchCardinality = "many_to_many",
) -> Iterator[tuple[int, Sequence[int]]]:
    """Yield every left row with its right indices in source order.

    Pairs in `on` must be column IDs. Strict text keys retain their spelling
    after the requested whitespace and case normalization.
    A component that cannot match disqualifies the whole key. Uniqueness
    constraints apply to every eligible key, including unmatched keys.
    Consumers bound emitted pairs while iterating, so semi/anti joins never
    need to expand a many-to-many match.
    """
    if not 1 <= len(on) <= MAX_TABLE_KEY_PAIRS:
        raise UserFacingNodeError(
            f"Choose between 1 and {MAX_TABLE_KEY_PAIRS} key pairs."
        )
    if len(set(on)) != len(on):
        raise UserFacingNodeError("Each pair of key columns must be distinct.")
    left_columns = [pair[0] for pair in on]
    right_columns = [pair[1] for pair in on]
    require_columns_bounded(left, left_columns)
    require_columns_bounded(right, right_columns)

    def key_for(row: Row, columns: list[str]) -> _Key | None:
        parts: list[tuple[str, Any]] = []
        for column in columns:
            cell = row[column]
            if cell is None:
                return None
            if isinstance(cell, str) and not match_empty_keys:
                if not (cell.strip() if trim_whitespace else cell):
                    return None
            parts.append(
                canonical_scalar_key(
                    cell,
                    trim_whitespace=trim_whitespace,
                    case_insensitive=case_insensitive,
                    strict_text=strict_text,
                )
            )
        return tuple(parts)

    unique_right = cardinality in ("one_to_one", "many_to_one")
    right_index: dict[_Key, list[int]] = {}
    for index, row in enumerate(right.rows):
        key = key_for(row, right_columns)
        if key is None:
            continue
        indices = right_index.setdefault(key, [])
        if unique_right and indices:
            raise UserFacingNodeError(
                f"Duplicate right key at rows {indices[0] + 1} and {index + 1}. "
                "Choose a unique key or allow multiple right matches."
            )
        indices.append(index)

    unique_left = cardinality in ("one_to_one", "one_to_many")
    seen: dict[_Key, int] = {}
    for index, row in enumerate(left.rows):
        key = key_for(row, left_columns)
        if key is None:
            yield index, ()
            continue
        if unique_left:
            first = seen.setdefault(key, index)
            if first != index:
                raise UserFacingNodeError(
                    f"Duplicate left key at rows {first + 1} and {index + 1}. "
                    "Choose a unique key or allow multiple left matches."
                )
        yield index, right_index.get(key, ())
