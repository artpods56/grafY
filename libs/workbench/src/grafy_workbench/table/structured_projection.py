"""Column types, ids, and cell values shared by structured tables."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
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


def _is_null_only_schema(schema: object) -> bool:
    mapping = _as_dict(schema)
    if mapping is None:
        return False
    if mapping.get("type") == "null":
        return True
    if "const" in mapping and mapping["const"] is None:
        return True
    raw_enum = mapping.get("enum")
    if not isinstance(raw_enum, list):
        return False
    enum_values = cast(list[object], raw_enum)
    return len(enum_values) > 0 and all(item is None for item in enum_values)


def _is_fixed_string_schema(mapping: Mapping[str, object]) -> bool:
    if "const" in mapping:
        return isinstance(mapping["const"], str)
    raw_enum = mapping.get("enum")
    if not isinstance(raw_enum, list):
        return False
    enum_values = cast(list[object], raw_enum)
    if len(enum_values) == 0:
        return False
    concrete = [item for item in enum_values if item is not None]
    if len(concrete) == 0:
        return False
    return all(isinstance(item, str) for item in concrete)


def _projection_table_type(schema: object) -> TableValueType:
    base = _table_type(schema)
    if base is not TableValueType.MIXED:
        return base
    mapping = _as_dict(schema)
    if mapping is None:
        return base
    if _is_fixed_string_schema(mapping):
        return TableValueType.TEXT
    if "type" in mapping:
        return base
    raw_any_of = mapping.get("anyOf")
    if not isinstance(raw_any_of, list):
        return base
    branches = [
        branch
        for branch in cast(list[object], raw_any_of)
        if not _is_null_only_schema(branch)
    ]
    if len(branches) != 1:
        return base
    return _projection_table_type(branches[0])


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


@dataclass(frozen=True, slots=True)
class ProjectedColumn:
    """One table column and where its value sits in the object or the list item."""

    id: str
    value_type: TableValueType
    path: tuple[str, ...]
    at_item: bool


def compile_projection(
    schema_def: Mapping[str, object],
    *,
    explode_field: str,
    repeat_fields: Sequence[str],
    flatten_records: bool,
) -> tuple[ProjectedColumn, ...]:
    properties = _declared_properties(schema_def)
    if explode_field == "":
        leaves = _object_leaves(
            properties,
            (),
            at_item=False,
            flatten_records=flatten_records,
        )
        _reject_shared_ids(leaves)
        return tuple(leaves)
    array_schema = properties.get(explode_field)
    if array_schema is None or not _is_array_schema(array_schema):
        raise UserFacingNodeError(
            f"{explode_field!r} is not a list in the answer format."
        )
    repeated = _repeated_leaves(properties, repeat_fields, flatten_records)
    items = _item_leaves(array_schema, explode_field, flatten_records)
    _reject_shared_ids(repeated)
    _reject_shared_ids(items)
    taken = {column.id for column in items}
    columns: list[ProjectedColumn] = []
    for column in repeated:
        column_id = fresh_id(column.id, taken)
        taken.add(column_id)
        columns.append(replace(column, id=column_id))
    return (*columns, *items)


def project_rows(
    data: Mapping[str, object],
    columns: Sequence[ProjectedColumn],
    *,
    explode_field: str,
    keep_empty_rows: bool,
) -> list[dict[str, TableValue]]:
    if explode_field == "":
        return [_row(data, None, columns)]
    items = _list_items(data, explode_field)
    if len(items) == 0:
        if not keep_empty_rows:
            return []
        return [_row(data, None, columns)]
    return [_row(data, item, columns) for item in items]


def _declared_properties(schema_def: Mapping[str, object]) -> dict[str, object]:
    raw_properties = schema_def.get("properties", {})
    if isinstance(raw_properties, dict):
        return cast(dict[str, object], raw_properties)
    return {}


def _record_properties(schema: object) -> dict[str, object] | None:
    mapping = _as_dict(schema)
    if mapping is None:
        return None
    if "$ref" in mapping or "anyOf" in mapping:
        return None
    if _json_type_name(mapping) != "object":
        return None
    properties = _as_dict(mapping.get("properties"))
    if properties is None or len(properties) == 0:
        return None
    return properties


def _object_leaves(
    properties: Mapping[str, object],
    prefix: tuple[str, ...],
    *,
    at_item: bool,
    flatten_records: bool,
) -> list[ProjectedColumn]:
    leaves: list[ProjectedColumn] = []
    for name, field_schema in properties.items():
        leaves.extend(
            _field_leaves(
                name,
                field_schema,
                prefix,
                at_item=at_item,
                flatten_records=flatten_records,
            )
        )
    return leaves


def _field_leaves(
    name: str,
    field_schema: object,
    prefix: tuple[str, ...],
    *,
    at_item: bool,
    flatten_records: bool,
) -> list[ProjectedColumn]:
    path = prefix + (name,)
    record = _record_properties(field_schema) if flatten_records else None
    if record is not None:
        return _object_leaves(
            record,
            path,
            at_item=at_item,
            flatten_records=True,
        )
    _check_column_id(name, role="Column")
    column_id = ".".join(path)
    _check_column_id(column_id, role="Column")
    return [
        ProjectedColumn(
            id=column_id,
            value_type=_projection_table_type(field_schema),
            path=path,
            at_item=at_item,
        )
    ]


def _repeated_leaves(
    properties: Mapping[str, object],
    repeat_fields: Sequence[str],
    flatten_records: bool,
) -> list[ProjectedColumn]:
    seen: set[str] = set()
    for name in repeat_fields:
        if name in seen:
            raise UserFacingNodeError(f"{name!r} is listed more than once.")
        seen.add(name)
        if name not in properties:
            raise UserFacingNodeError(f"{name!r} is not a field in the answer format.")
        if _is_array_schema(properties[name]):
            raise UserFacingNodeError(
                f"{name!r} is a list, so it cannot be repeated on every row."
            )
    leaves: list[ProjectedColumn] = []
    for name, field_schema in properties.items():
        if name not in seen:
            continue
        leaves.extend(
            _field_leaves(
                name,
                field_schema,
                (),
                at_item=False,
                flatten_records=flatten_records,
            )
        )
    return leaves


def _item_leaves(
    array_schema: object,
    explode_field: str,
    flatten_records: bool,
) -> list[ProjectedColumn]:
    mapping = _as_dict(array_schema)
    items = None if mapping is None else mapping.get("items")
    record = _record_properties(items)
    if record is not None:
        return _object_leaves(
            record,
            (),
            at_item=True,
            flatten_records=flatten_records,
        )
    _check_column_id(explode_field, role="Column")
    return [
        ProjectedColumn(
            id=explode_field,
            value_type=_projection_table_type(items),
            path=(),
            at_item=True,
        )
    ]


def _reject_shared_ids(columns: Sequence[ProjectedColumn]) -> None:
    seen: dict[str, ProjectedColumn] = {}
    for column in columns:
        previous = seen.get(column.id)
        if previous is not None:
            raise UserFacingNodeError(
                f"{_quoted_path(previous.path)} and {_quoted_path(column.path)} "
                f"would both be called {column.id!r}."
            )
        seen[column.id] = column


def _quoted_path(path: tuple[str, ...]) -> str:
    if len(path) == 1:
        return repr(path[0])
    return " . ".join(repr(part) for part in path)


def _list_items(data: Mapping[str, object], explode_field: str) -> list[object]:
    if explode_field not in data or data[explode_field] is None:
        return []
    raw = data[explode_field]
    if isinstance(raw, list):
        return cast(list[object], raw)
    raise UserFacingNodeError(f"{explode_field!r} is not a list.")


def _value_at(source: object, path: tuple[str, ...]) -> object:
    current: object = source
    for name in path:
        if not isinstance(current, dict):
            return None
        mapping = cast(dict[str, object], current)
        if name not in mapping:
            return None
        current = mapping[name]
        if current is None:
            return None
    return current


def _row(
    root: Mapping[str, object],
    item: object,
    columns: Sequence[ProjectedColumn],
) -> dict[str, TableValue]:
    row: dict[str, TableValue] = {}
    for column in columns:
        source: object = item if column.at_item else root
        row[column.id] = cell(
            _value_at(source, column.path), column.id, column.value_type
        )
    return row
