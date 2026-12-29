"""Widget, enum and input-port constraints for node config fields."""

from collections.abc import Collection, Mapping, Sequence
from typing import Literal, cast, get_args

from grafy_core.nodes.config_predicates import (
    as_list,
    as_mapping,
    nonempty_string,
    predicate_error,
)
from grafy_core.contracts.table import TableValueType

WidgetKind = Literal[
    "textarea",
    "slider",
    "color",
    "segmented",
    "switch",
    "one-based-integer",
    "schema-fields",
]
SchemaFieldKind = Literal["array", "repeatable"]

FLAG_KEYS = (
    "x-grafy-advanced",
    "x-grafy-hidden",
    "x-grafy-auto-id",
    "x-grafy-dynamic-options",
)
_WIDGETS: tuple[str, ...] = get_args(WidgetKind)
COLUMN_FROM_PORT = "x-grafy-column-from-port"
SCHEMA_FIELD_FROM_PORT = "x-grafy-schema-field-from-port"
SCHEMA_FIELD_KINDS: frozenset[str] = frozenset(get_args(SchemaFieldKind))
_TABLE_VALUE_TYPES: frozenset[str] = frozenset(
    value_type.value for value_type in TableValueType
)


def valid_widget(value: object) -> bool:
    return isinstance(value, str) and value in _WIDGETS


def is_table_value_type(value: object) -> bool:
    return isinstance(value, str) and value in _TABLE_VALUE_TYPES


def valid_enum_labels(value: object) -> bool:
    if not isinstance(value, Mapping):
        return False
    labels = cast(Mapping[object, object], value)
    return bool(labels) and all(
        isinstance(key, str) and isinstance(label, str) for key, label in labels.items()
    )


def extension_error(
    key: str,
    value: object,
    *,
    fields: Collection[str],
    field: str | None,
    input_ports: Collection[str],
    table_input_ports: Collection[str] | None = None,
    schema_input_ports: Collection[str] | None = None,
    layers: Sequence[Mapping[str, object]] = (),
) -> str | None:
    if key in FLAG_KEYS:
        return None if isinstance(value, bool) else "expected a boolean"
    match key:
        case "x-grafy-widget":
            return None if valid_widget(value) else f"unknown widget {value!r}"
        case "x-grafy-group":
            return None if nonempty_string(value) else "expected a non-empty string"
        case "x-grafy-enum-labels":
            if not valid_enum_labels(value) or not isinstance(value, dict):
                return "expected a non-empty object of strings to strings"
            return None
        case "x-grafy-enum-from-option":
            hint = as_mapping(value)
            source = hint.get("field")
            if not isinstance(source, str) or source == field or source not in fields:
                return "expected another config field as option source"
            fallback = as_list(hint.get("fallback"))
            if not fallback or not all(map(nonempty_string, fallback)):
                return "expected non-empty fallback choices"
            return None
        case "x-grafy-visible-when":
            return predicate_error(value, fields=fields, field=field, ports=input_ports)
        case "x-grafy-column-from-port":
            return _column_from_port_error(
                value, input_ports=input_ports, table_input_ports=table_input_ports
            )
        case "x-grafy-schema-field-from-port":
            return _schema_field_from_port_error(
                value,
                input_ports=input_ports,
                schema_input_ports=schema_input_ports,
                layers=layers,
            )
        case _:
            return "unknown extension"


def _column_from_port_error(
    value: object,
    *,
    input_ports: Collection[str],
    table_input_ports: Collection[str] | None,
) -> str | None:
    hint = as_mapping(value)
    if "port" not in hint or hint.keys() - {"port", "valueTypes", "alternate"}:
        return "expected an object with a port and optional valueTypes"
    port = hint["port"]
    if not isinstance(port, str) or not port.strip():
        return "port must be a non-empty string"
    if port not in input_ports:
        return f"unknown input port {port!r}"
    if table_input_ports is not None and port not in table_input_ports:
        return f"port {port!r} does not accept table.data@1"
    if "valueTypes" in hint:
        value_types = as_list(hint["valueTypes"])
        if not value_types:
            return "valueTypes must be a non-empty list"
        if not all(is_table_value_type(item) for item in value_types):
            return "valueTypes must be table value types"
    if "alternate" in hint:
        return column_alternate_error(
            hint["alternate"], primary_port=port, input_ports=input_ports
        )
    return None


def column_alternate_error(
    value: object,
    *,
    primary_port: str,
    input_ports: Collection[str] | None,
) -> str | None:
    alternate = as_mapping(value)
    if (
        "port" not in alternate
        or "columns" not in alternate
        or alternate.keys() - {"port", "columns"}
    ):
        return "alternate must be an object with a port and columns"
    port = alternate["port"]
    if not isinstance(port, str) or not port.strip():
        return "alternate port must be a non-empty string"
    if port == primary_port:
        return "alternate port must differ from port"
    if input_ports is not None and port not in input_ports:
        return f"unknown alternate input port {port!r}"
    columns = as_list(alternate["columns"])
    if not columns:
        return "alternate columns must be a non-empty list"
    column_ids: set[str] = set()
    for value in columns:
        column = as_mapping(value)
        if set(column) != {"id", "title", "value_type"}:
            return "alternate columns must contain id, title and value_type"
        column_id = column["id"]
        title = column["title"]
        if (
            not isinstance(column_id, str)
            or not column_id.strip()
            or column_id != column_id.strip()
            or len(column_id) > 255
            or not isinstance(title, str)
            or len(title) > 1_024
            or not is_table_value_type(column["value_type"])
        ):
            return "alternate columns must be valid table columns"
        if column_id in column_ids:
            return "alternate column ids must be unique"
        column_ids.add(column_id)
    return None


def _schema_field_from_port_error(
    value: object,
    *,
    input_ports: Collection[str],
    schema_input_ports: Collection[str] | None,
    layers: Sequence[Mapping[str, object]],
) -> str | None:
    hint = as_mapping(value)
    if (
        "port" not in hint
        or "kind" not in hint
        or hint.keys() - {"port", "kind", "noneLabel"}
    ):
        return "expected an object with a port and a kind"
    port = hint["port"]
    if not nonempty_string(port):
        return "port must be a non-empty string"
    if port not in input_ports:
        return f"unknown input port {port!r}"
    if schema_input_ports is not None and port not in schema_input_ports:
        return f"port {port!r} does not accept json.schema@1"
    kind = hint["kind"]
    if not isinstance(kind, str) or kind not in SCHEMA_FIELD_KINDS:
        return f"unknown kind {kind!r}"
    if "noneLabel" in hint and (
        kind != "array" or not nonempty_string(hint["noneLabel"])
    ):
        return "noneLabel must be a non-empty string on kind 'array'"
    return _schema_field_type_error(layers, kind)


def _schema_field_type_error(
    layers: Sequence[Mapping[str, object]], kind: str
) -> str | None:
    declared: list[str] = []
    items_type: str | None = None
    for layer in layers:
        raw_type = layer.get("type")
        if isinstance(raw_type, str) and raw_type not in declared:
            declared.append(raw_type)
        item_type = as_mapping(layer.get("items")).get("type")
        if isinstance(item_type, str):
            items_type = item_type
    if kind == "array":
        if declared == ["string"]:
            return None
        return "kind 'array' requires a string field"
    if declared == ["array"] and items_type == "string":
        return None
    return "kind 'repeatable' requires an array of strings"
