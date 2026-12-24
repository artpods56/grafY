"""Infer table column types from GeoJSON property values."""

from collections.abc import Iterable

from grafy_core.contracts.table import TableValue, TableValueType


def infer_table_value_type(values: Iterable[TableValue]) -> TableValueType:
    observed: set[TableValueType] = set()
    for value in values:
        if value is None:
            continue
        if isinstance(value, bool):
            observed.add(TableValueType.BOOLEAN)
        elif isinstance(value, int):
            observed.add(TableValueType.INTEGER)
        elif isinstance(value, float):
            observed.add(TableValueType.NUMBER)
        elif isinstance(value, str):
            observed.add(TableValueType.TEXT)
        else:
            observed.add(TableValueType.JSON)
    if not observed:
        return TableValueType.UNKNOWN
    if observed <= {TableValueType.INTEGER, TableValueType.NUMBER}:
        if observed == {TableValueType.INTEGER}:
            return TableValueType.INTEGER
        return TableValueType.NUMBER
    if len(observed) == 1:
        return next(iter(observed))
    return TableValueType.MIXED
