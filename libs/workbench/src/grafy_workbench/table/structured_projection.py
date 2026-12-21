"""Column types, ids, and cell values shared by structured tables."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from math import isfinite
from urllib.parse import unquote
from typing import Final, cast

from grafy_core.nodes import UserFacingNodeError
from grafy_core.contracts.table import MAX_TABLE_COLUMNS, TableValue, TableValueType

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
    mapping = _as_dict(schema)
    if mapping and _is_fixed_string_schema(mapping):
        return TableValueType.TEXT
    return _table_type(schema)


def _pointer(root: Mapping[str, object], ref: str) -> object:
    if ref == "#":
        return root
    if not ref.startswith("#/"):
        raise UserFacingNodeError(
            "Only local JSON Pointer references can be projected."
        )
    tokens = [
        part.replace("~1", "/").replace("~0", "~")
        for part in unquote(ref[2:]).split("/")
    ]
    current = root.get(tokens[0])
    for token in tokens[1:]:
        mapping = _as_dict(current)
        if mapping is not None:
            current = mapping.get(token)
        elif isinstance(current, list) and token.isdecimal() and len(token) < 10:
            values = cast(list[object], current)
            current = values[int(token)] if int(token) < len(values) else None
        else:
            return None
    return current


def _combine_subschemas(base: object, sibling: object) -> object:
    if base is False or sibling is False:
        return False
    if base is True:
        return sibling
    if sibling is True:
        return base
    return _merge_declarations(
        cast(dict[str, object], base), cast(dict[str, object], sibling)
    )


def _merge_declarations(
    base: dict[str, object], sibling: dict[str, object]
) -> dict[str, object]:
    """Combine column declarations only. The original schema still validates the data."""
    merged = base | sibling
    shared = base.keys() & sibling.keys()
    for key in ("$ref", "anyOf"):
        if key in shared and base[key] != sibling[key]:
            raise UserFacingNodeError(
                f"Cannot project two different {key} declarations for one field."
            )
    if "type" in shared and base["type"] != sibling["type"]:
        left, right = _json_type_name(base), _json_type_name(sibling)
        if {left, right} == {"integer", "number"}:
            merged["type"] = "integer"
        elif left is None or left != right:
            raise UserFacingNodeError(
                "Cannot project conflicting type declarations for one field."
            )
        elif isinstance(base["type"], str):
            merged["type"] = base["type"]
    if "properties" in shared:
        properties = dict(cast(dict[str, object], base["properties"]))
        for name, declaration in cast(dict[str, object], sibling["properties"]).items():
            properties[name] = _combine_subschemas(
                properties.get(name, True), declaration
            )
        merged["properties"] = properties
    if "required" in shared:
        required = cast(list[str], base["required"]) + cast(
            list[str], sibling["required"]
        )
        merged["required"] = list(dict.fromkeys(required))
    for key in ("items", "additionalProperties"):
        if key in shared:
            merged[key] = _combine_subschemas(base[key], sibling[key])
    return merged


def _resolve(
    root: Mapping[str, object], schema: object, ancestors: frozenset[int]
) -> tuple[dict[str, object], frozenset[int]]:
    """Follow single-valued choices. Leave recursive edges as opaque cells."""
    mapping = _as_dict(schema)
    siblings: list[dict[str, object]] = []
    seen: set[int] = set()
    while mapping is not None:
        if id(mapping) in ancestors:
            return {}, ancestors
        if id(mapping) in seen:
            raise UserFacingNodeError(
                "Circular schema references have no record to project."
            )
        seen.add(id(mapping))
        ref = mapping.get("$ref")
        if isinstance(ref, str):
            target = _pointer(root, ref)
            if target is None:
                raise UserFacingNodeError(
                    "Cannot resolve a schema reference for projection."
                )
            siblings.append(
                {key: value for key, value in mapping.items() if key != "$ref"}
            )
            mapping = _as_dict(target)
            continue
        choices = mapping.get("anyOf")
        if isinstance(choices, list):
            branches = [
                item
                for item in cast(list[object], choices)
                if not _is_null_only_schema(item)
            ]
            if len(branches) == 1:
                siblings.append(
                    {key: value for key, value in mapping.items() if key != "anyOf"}
                )
                mapping = _as_dict(branches[0])
                continue
        break
    resolved = mapping or {}
    for sibling in reversed(siblings):
        resolved = _merge_declarations(resolved, sibling)
    if schema is root or "properties" in resolved or "items" in resolved:
        for key in (
            "allOf",
            "anyOf",
            "oneOf",
            "then",
            "else",
            "dependentSchemas",
            "prefixItems",
        ):
            if key in resolved:
                raise UserFacingNodeError(
                    f"Cannot project {key} into a fixed set of columns."
                )
    return resolved, ancestors | seen


def extracted_fields(
    schema_def: Mapping[str, object],
    explode_field: str,
) -> tuple[list[tuple[str, TableValueType]], bool]:
    properties, ancestors = _declared_properties(schema_def)
    if explode_field == "":
        return _named_fields(schema_def, properties, ancestors), False
    field_schema, seen = _resolve(schema_def, properties.get(explode_field), ancestors)
    if not _is_array_schema(field_schema):
        raise UserFacingNodeError(
            f"Explode array field {explode_field!r} is not an array property "
            "of the schema."
        )
    items, seen = _resolve(schema_def, field_schema.get("items"), seen)
    object_properties = _object_item_properties(items)
    if object_properties is not None:
        return _named_fields(schema_def, object_properties, seen), False
    _check_column_id(explode_field, role="Explode array field")
    return [(explode_field, _projection_table_type(items))], True


def _named_fields(
    root: Mapping[str, object],
    properties: Mapping[str, object],
    ancestors: frozenset[int],
) -> list[tuple[str, TableValueType]]:
    fields: list[tuple[str, TableValueType]] = []
    for name, field_schema in properties.items():
        _check_column_id(name, role="Schema property")
        resolved, _ = _resolve(root, field_schema, ancestors)
        fields.append((name, _projection_table_type(resolved)))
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
    properties, root_ancestors = _declared_properties(schema_def)
    if explode_field == "":
        leaves = _object_leaves(
            schema_def,
            root_ancestors,
            properties,
            (),
            at_item=False,
            flatten_records=flatten_records,
        )
        _reject_shared_ids(leaves)
        return tuple(leaves)
    array_schema, ancestors = _resolve(
        schema_def, properties.get(explode_field), root_ancestors
    )
    if not _is_array_schema(array_schema):
        raise UserFacingNodeError(
            f"{explode_field!r} is not a list in the answer format."
        )
    repeated = _repeated_leaves(
        schema_def, root_ancestors, properties, repeat_fields, flatten_records
    )
    items = _item_leaves(
        schema_def, ancestors, array_schema, explode_field, flatten_records
    )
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


def _declared_properties(
    schema_def: Mapping[str, object],
) -> tuple[dict[str, object], frozenset[int]]:
    root = schema_def if isinstance(schema_def, dict) else dict(schema_def)
    resolved, ancestors = _resolve(root, root, frozenset())
    return _as_dict(resolved.get("properties")) or {}, ancestors


def _record_properties(schema: object) -> dict[str, object] | None:
    mapping = _as_dict(schema)
    if mapping is None:
        return None
    if "anyOf" in mapping:
        return None
    if _json_type_name(mapping) != "object":
        return None
    properties = _as_dict(mapping.get("properties"))
    if properties is None or len(properties) == 0:
        return None
    return properties


def _object_leaves(
    root: Mapping[str, object],
    ancestors: frozenset[int],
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
                root,
                ancestors,
                name,
                field_schema,
                prefix,
                at_item=at_item,
                flatten_records=flatten_records,
            )
        )
        if len(leaves) > MAX_TABLE_COLUMNS:
            raise UserFacingNodeError(
                f"This table would have {len(leaves)} columns, which exceeds the limit of {MAX_TABLE_COLUMNS}."
            )
    return leaves


def _field_leaves(
    root: Mapping[str, object],
    ancestors: frozenset[int],
    name: str,
    field_schema: object,
    prefix: tuple[str, ...],
    *,
    at_item: bool,
    flatten_records: bool,
) -> list[ProjectedColumn]:
    field_schema, ancestors = _resolve(root, field_schema, ancestors)
    path = prefix + (name,)
    column_id = ".".join(path)
    _check_column_id(column_id, role="Column")
    record = _record_properties(field_schema) if flatten_records else None
    if record is not None:
        return _object_leaves(
            root,
            ancestors,
            record,
            path,
            at_item=at_item,
            flatten_records=True,
        )
    _check_column_id(name, role="Column")
    return [
        ProjectedColumn(
            id=column_id,
            value_type=_projection_table_type(field_schema),
            path=path,
            at_item=at_item,
        )
    ]


def _repeated_leaves(
    root: Mapping[str, object],
    ancestors: frozenset[int],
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
        resolved, _ = _resolve(root, properties[name], ancestors)
        if _is_array_schema(resolved):
            raise UserFacingNodeError(
                f"{name!r} is a list, so it cannot be repeated on every row."
            )
    return _object_leaves(
        root,
        ancestors,
        {name: field for name, field in properties.items() if name in seen},
        (),
        at_item=False,
        flatten_records=flatten_records,
    )


def _item_leaves(
    root: Mapping[str, object],
    ancestors: frozenset[int],
    array_schema: object,
    explode_field: str,
    flatten_records: bool,
) -> list[ProjectedColumn]:
    mapping = _as_dict(array_schema)
    items = None if mapping is None else mapping.get("items")
    items, ancestors = _resolve(root, items, ancestors)
    record = _record_properties(items)
    if record is not None:
        return _object_leaves(
            root,
            ancestors,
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
