"""Column types, ids, and cell values shared by structured tables."""

from collections.abc import Mapping
from math import isfinite
from typing import Final, cast

from grafy_core.nodes import UserFacingNodeError
from grafy_core.table_contracts import TableValue, TableValueType

_MAX_COLUMN_ID: Final = 255


def _check_column_id(name: str, *, role: str) -> None:
    if name == "" or name != name.strip() or len(name) > _MAX_COLUMN_ID:
        raise UserFacingNodeError(f"{role} {name!r} is not a valid table column id.")


def fresh_id(preferred: str, taken: set[str]) -> str:
    """Return `preferred`, or `source_{id}` / `source_{n}_{id}` when it is taken."""

    if preferred not in taken:
        return preferred
    candidate = f"source_{preferred}"
    if len(candidate) <= _MAX_COLUMN_ID and candidate not in taken:
        return candidate
    number = 2
    while number <= 10_000:
        candidate = f"source_{number}_{preferred}"
        if len(candidate) <= _MAX_COLUMN_ID and candidate not in taken:
            return candidate
        number += 1
    raise UserFacingNodeError(
        f"Could not allocate a unique column id for {preferred!r}."
    )


def _as_dict(value: object) -> dict[str, object] | None:
    if isinstance(value, dict):
        return cast(dict[str, object], value)
    return None


def _is_array_schema(schema: object) -> bool:
    mapping = _as_dict(schema)
    if mapping is None:
        return False
    declared = mapping.get("type")
    if declared == "array":
        return True
    return isinstance(declared, list) and "array" in cast(list[object], declared)


def _object_item_properties(items: object) -> dict[str, object] | None:
    mapping = _as_dict(items)
    if mapping is None or mapping.get("type") != "object":
        return None
    return _as_dict(mapping.get("properties"))


def _json_type_name(schema: object) -> str | None:
    mapping = _as_dict(schema)
    if mapping is None:
        return None
    declared = mapping.get("type")
    if isinstance(declared, str):
        names = [declared]
    elif isinstance(declared, list):
        names = [item for item in cast(list[object], declared) if isinstance(item, str)]
    else:
        return None
    concrete = [name for name in names if name != "null"]
    if len(concrete) == 1:
        return concrete[0]
    return None


def _table_type(schema: object) -> TableValueType:
    name = _json_type_name(schema)
    if name == "string":
        return TableValueType.TEXT
    if name == "integer":
        return TableValueType.INTEGER
    if name == "number":
        return TableValueType.NUMBER
    if name == "boolean":
        return TableValueType.BOOLEAN
    if name in {"array", "object"}:
        return TableValueType.JSON
    return TableValueType.MIXED


def extracted_fields(
    schema_def: Mapping[str, object],
    explode_field: str,
) -> tuple[list[tuple[str, TableValueType]], bool]:
    raw_properties = schema_def.get("properties", {})
    properties = (
        cast(dict[str, object], raw_properties)
        if isinstance(raw_properties, dict)
        else {}
    )
    if explode_field == "":
        return _named_fields(properties), False
    if explode_field not in properties or not _is_array_schema(
        properties.get(explode_field)
    ):
        raise UserFacingNodeError(
            f"Explode array field {explode_field!r} is not an array property "
            "of the schema."
        )
    field_schema = _as_dict(properties[explode_field])
    items = None if field_schema is None else field_schema.get("items")
    object_properties = _object_item_properties(items)
    if object_properties is not None:
        return _named_fields(object_properties), False
    item_schema = _as_dict(items) or {}
    _check_column_id(explode_field, role="Explode array field")
    return [(explode_field, _table_type(item_schema))], True


def _named_fields(
    properties: Mapping[str, object],
) -> list[tuple[str, TableValueType]]:
    fields: list[tuple[str, TableValueType]] = []
    for name, field_schema in properties.items():
        _check_column_id(name, role="Schema property")
        fields.append((name, _table_type(field_schema)))
    return fields


def cell(value: object, name: str, value_type: TableValueType) -> TableValue:
    converted = _convert_cell(value, value_type)
    if isinstance(converted, _Unconverted):
        raise UserFacingNodeError(
            f"Extracted field {name!r} does not match column type {value_type.value}."
        )
    return converted


class _Unconverted:
    pass


_UNCONVERTED = _Unconverted()


def _convert_cell(
    value: object, value_type: TableValueType
) -> TableValue | _Unconverted:
    if value is None:
        return None
    if value_type is TableValueType.TEXT and isinstance(value, str):
        return value
    if value_type is TableValueType.INTEGER:
        integer = _as_int(value)
        if integer is not None:
            return integer
    elif value_type is TableValueType.NUMBER and _is_number(value):
        return cast(TableValue, value)
    elif value_type is TableValueType.BOOLEAN and isinstance(value, bool):
        return value
    elif value_type is TableValueType.JSON and isinstance(value, list | dict):
        return cast(TableValue, value)
    elif value_type in {TableValueType.MIXED, TableValueType.UNKNOWN} and _is_mixed(
        value
    ):
        return cast(TableValue, value)
    return _UNCONVERTED


def _as_int(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and isfinite(value) and value.is_integer():
        return int(value)
    return None


def _is_number(value: object) -> bool:
    return (
        not isinstance(value, bool)
        and isinstance(value, int | float)
        and isfinite(value)
    )


def _is_mixed(value: object) -> bool:
    if isinstance(value, bool | str):
        return True
    if isinstance(value, list | dict):
        return True
    return _is_number(value)
