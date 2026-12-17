"""UI hints for node config schemas. These hints do not validate config values."""

import re
from collections.abc import Collection, Iterator, Mapping, Sequence
from math import isfinite
from typing import Literal, cast, get_args

from pydantic import JsonValue

from grafy_core.table_contracts import TableValueType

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

_FLAG_KEYS = (
    "x-grafy-advanced",
    "x-grafy-hidden",
    "x-grafy-auto-id",
    "x-grafy-dynamic-options",
)
_WIDGETS: tuple[str, ...] = get_args(WidgetKind)
_ARTIFACT_TYPE_KEY = re.compile(r"[^@\s]+@[1-9][0-9]*")
_COLUMN_FROM_PORT = "x-grafy-column-from-port"
_SCHEMA_FIELD_FROM_PORT = "x-grafy-schema-field-from-port"
_SCHEMA_FIELD_KINDS: frozenset[str] = frozenset(get_args(SchemaFieldKind))
_TABLE_VALUE_TYPES: frozenset[str] = frozenset(
    value_type.value for value_type in TableValueType
)


def when_field_eq(field: str, value: JsonValue) -> dict[str, JsonValue]:
    return _checked_predicate({"field": field, "eq": value})


def when_field_neq(field: str, value: JsonValue) -> dict[str, JsonValue]:
    return _checked_predicate({"field": field, "neq": value})


def when_field_in(field: str, values: Sequence[JsonValue]) -> dict[str, JsonValue]:
    if not _is_sequence(values):
        raise ValueError("in must be a sequence of JSON values")
    return _checked_predicate({"field": field, "in": list(values)})


def when_field_truthy(field: str, expected: bool = True) -> dict[str, JsonValue]:
    return _checked_predicate({"field": field, "truthy": expected})


def when_port_connected(port: str, connected: bool = True) -> dict[str, JsonValue]:
    if not _is_boolean(connected):
        raise ValueError("connected must be a boolean")
    if connected:
        return _checked_predicate({"portConnected": port})
    return _checked_predicate({"portConnected": port, "is": False})


def when_port_artifact_type(
    port: str,
    *,
    in_types: Sequence[str] | None = None,
    not_in: Sequence[str] | None = None,
    when_unconnected: Literal["show", "hide"] | None = None,
) -> dict[str, JsonValue]:
    predicate: dict[str, JsonValue] = {"port": port}
    for key, types in (("in", in_types), ("notIn", not_in)):
        if types is None:
            continue
        if not _is_sequence(types):
            raise ValueError(f"{key} must be a sequence of artifact type keys")
        if types:
            predicate[key] = list(types)
    if when_unconnected is not None:
        predicate["whenUnconnected"] = when_unconnected
    return _checked_predicate({"portArtifactType": predicate})


def when_all(*predicates: Mapping[str, JsonValue]) -> dict[str, JsonValue]:
    return _checked_predicate({"all": [_checked_predicate(p) for p in predicates]})


def when_any(*predicates: Mapping[str, JsonValue]) -> dict[str, JsonValue]:
    return _checked_predicate({"any": [_checked_predicate(p) for p in predicates]})


def when_not(predicate: Mapping[str, JsonValue]) -> dict[str, JsonValue]:
    return {"not": _checked_predicate(predicate)}


def field_ui(
    *,
    advanced: bool = False,
    hidden: bool = False,
    auto_id: bool = False,
    dynamic_options: bool = False,
    widget: WidgetKind | None = None,
    enum_labels: Mapping[str, str] | None = None,
    group: str | None = None,
    visible_when: Mapping[str, JsonValue] | None = None,
    column_from_port: str | None = None,
    column_types: Sequence[str] | None = None,
    schema_field_from_port: str | None = None,
    schema_field_kind: SchemaFieldKind | None = None,
    schema_field_none_label: str | None = None,
) -> dict[str, JsonValue]:
    """Build schema extensions for a Pydantic field."""
    extra: dict[str, JsonValue] = {}
    for key, value in zip(
        _FLAG_KEYS,
        (advanced, hidden, auto_id, dynamic_options),
        strict=True,
    ):
        if not _is_boolean(value):
            raise ValueError(f"{key} must be a boolean")
        if value:
            extra[key] = True
    if widget is not None:
        if not _valid_widget(widget):
            raise ValueError(f"unknown x-grafy-widget {widget!r}")
        extra["x-grafy-widget"] = widget
    if enum_labels is not None:
        if not _valid_enum_labels(enum_labels):
            raise ValueError(
                "x-grafy-enum-labels must be a non-empty mapping of strings to strings"
            )
        extra["x-grafy-enum-labels"] = dict(enum_labels)
    if group is not None:
        if not _nonempty_string(group):
            raise ValueError("x-grafy-group must be a non-empty string")
        extra["x-grafy-group"] = group
    if visible_when is not None:
        extra["x-grafy-visible-when"] = _checked_predicate(visible_when)
    if column_types is not None and column_from_port is None:
        raise ValueError(f"{_COLUMN_FROM_PORT} column_types requires column_from_port")
    if column_from_port is not None:
        extra[_COLUMN_FROM_PORT] = _column_from_port_hint(
            column_from_port, column_types
        )
    if schema_field_kind is not None and schema_field_from_port is None:
        raise ValueError(
            f"{_SCHEMA_FIELD_FROM_PORT} schema_field_kind requires "
            "schema_field_from_port"
        )
    if schema_field_none_label is not None and schema_field_from_port is None:
        raise ValueError(
            f"{_SCHEMA_FIELD_FROM_PORT} schema_field_none_label requires "
            "schema_field_from_port"
        )
    if schema_field_from_port is not None:
        extra[_SCHEMA_FIELD_FROM_PORT] = _schema_field_from_port_hint(
            schema_field_from_port, schema_field_kind, schema_field_none_label
        )
    return extra


def _column_from_port_hint(
    port: str,
    column_types: Sequence[str] | None,
) -> dict[str, JsonValue]:
    """Build the column picker hint naming the table input port to read columns from."""

    if not _nonempty_string(port):
        raise ValueError(f"{_COLUMN_FROM_PORT} port must be a non-empty string")
    hint: dict[str, JsonValue] = {"port": port}
    if column_types is None:
        return hint
    if not _is_sequence(column_types) or not column_types:
        raise ValueError(
            f"{_COLUMN_FROM_PORT} column_types must be a non-empty sequence "
            "of table value types"
        )
    value_types: list[JsonValue] = []
    for value_type in column_types:
        if not _is_table_value_type(value_type):
            raise ValueError(f"unknown table value type {value_type!r}")
        # A TableValueType member is a str; store the plain value.
        name = str(value_type)
        if name not in value_types:
            value_types.append(name)
    hint["valueTypes"] = value_types
    return hint


def _schema_field_from_port_hint(
    port: str, kind: object, none_label: str | None
) -> dict[str, JsonValue]:
    """Build the hint that names one list, or several non-list fields, on a format."""

    if not _nonempty_string(port):
        raise ValueError(f"{_SCHEMA_FIELD_FROM_PORT} port must be a non-empty string")
    if not isinstance(kind, str) or kind not in _SCHEMA_FIELD_KINDS:
        raise ValueError(f"{_SCHEMA_FIELD_FROM_PORT} unknown kind {kind!r}")
    hint: dict[str, JsonValue] = {"port": port, "kind": kind}
    if none_label is None:
        return hint
    if kind != "array" or not _nonempty_string(none_label):
        raise ValueError(
            f"{_SCHEMA_FIELD_FROM_PORT} noneLabel must be a non-empty string "
            "on kind 'array'"
        )
    hint["noneLabel"] = none_label
    return hint


def _is_boolean(value: object) -> bool:
    return isinstance(value, bool)


def _is_sequence(value: object) -> bool:
    return isinstance(value, Sequence) and not isinstance(
        value, (str, bytes, bytearray)
    )


def _valid_widget(value: object) -> bool:
    return isinstance(value, str) and value in _WIDGETS


def _nonempty_string(value: object) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _is_table_value_type(value: object) -> bool:
    return isinstance(value, str) and value in _TABLE_VALUE_TYPES


def _mapping(value: object) -> Mapping[str, object]:
    if isinstance(value, Mapping):
        return cast(Mapping[str, object], value)
    return {}


def _list(value: object) -> list[object]:
    if isinstance(value, list):
        return cast(list[object], value)
    return []


def _valid_enum_labels(value: object) -> bool:
    if not isinstance(value, Mapping):
        return False
    labels = cast(Mapping[object, object], value)
    return bool(labels) and all(
        isinstance(key, str) and isinstance(label, str) for key, label in labels.items()
    )


def _is_json_value(value: object) -> bool:
    if value is None or isinstance(value, (str, int, bool)):
        return True
    if isinstance(value, float):
        return isfinite(value)
    if isinstance(value, list):
        return all(_is_json_value(item) for item in cast(list[object], value))
    if isinstance(value, dict):
        return all(
            isinstance(key, str) and _is_json_value(item)
            for key, item in cast(dict[object, object], value).items()
        )
    return False


def _artifact_predicate_error(value: object) -> str | None:
    predicate = _mapping(value)
    if not _nonempty_string(predicate.get("port")):
        return "portArtifactType.port must be a non-empty string"
    if predicate.keys() - {"port", "in", "notIn", "whenUnconnected"}:
        return "portArtifactType contains an unknown key"
    if not ("in" in predicate or "notIn" in predicate):
        return "portArtifactType requires in or notIn"
    for key in ("in", "notIn"):
        if key not in predicate:
            continue
        keys = _list(predicate[key])
        if not keys or not all(
            isinstance(item, str) and _ARTIFACT_TYPE_KEY.fullmatch(item)
            for item in keys
        ):
            return f"portArtifactType.{key} must be a non-empty list of id@version keys"
    if "whenUnconnected" in predicate and predicate["whenUnconnected"] not in (
        "show",
        "hide",
    ):
        return "portArtifactType.whenUnconnected must be 'show' or 'hide'"
    return None


def _predicate_error(
    value: object,
    *,
    fields: Collection[str] | None = None,
    field: str | None = None,
    ports: Collection[str] | None = None,
) -> str | None:
    predicate = _mapping(value)
    keys = set(predicate)
    if "field" in keys:
        name = predicate["field"]
        if not isinstance(name, str) or not _nonempty_string(name):
            return "field must be a non-empty string"
        operators = keys - {"field"}
        if len(operators) != 1:
            return "field predicate requires exactly one operator"
        operator = next(iter(operators))
        operand = predicate[operator]
        match operator:
            case "eq" | "neq":
                if not _is_json_value(operand):
                    return f"{operator} must be a JSON value"
            case "in":
                if not isinstance(operand, list) or not all(
                    _is_json_value(item) for item in cast(list[object], operand)
                ):
                    return "in must be a list of JSON values"
            case "truthy":
                if not isinstance(operand, bool):
                    return "truthy must be a boolean"
            case _:
                return f"unknown field operator {operator!r}"
        if field == name:
            return f"field {name!r} references itself"
        if fields is not None and name not in fields:
            return f"unknown sibling field {name!r}"
        return None
    if keys in ({"portConnected"}, {"portConnected", "is"}):
        port = predicate["portConnected"]
        if not _nonempty_string(port):
            return "portConnected must be a non-empty string"
        if not isinstance(predicate.get("is", True), bool):
            return "portConnected.is must be a boolean"
    elif keys == {"portArtifactType"}:
        artifact_predicate = predicate["portArtifactType"]
        error = _artifact_predicate_error(artifact_predicate)
        if error:
            return error
        port = _mapping(artifact_predicate)["port"]
    elif keys == {"not"}:
        return _predicate_error(
            predicate["not"], fields=fields, field=field, ports=ports
        )
    elif keys in ({"all"}, {"any"}):
        operator = next(iter(keys))
        children = _list(predicate[operator])
        if not children:
            return f"{operator} must be a non-empty list of predicates"
        for index, child in enumerate(children):
            error = _predicate_error(child, fields=fields, field=field, ports=ports)
            if error:
                return f"{operator}[{index}]: {error}"
        return None
    else:
        return "invalid visibility predicate structure"
    if isinstance(port, str) and ports is not None and port not in ports:
        return f"unknown input port {port!r}"
    return None


def _checked_predicate(predicate: Mapping[str, JsonValue]) -> dict[str, JsonValue]:
    error = _predicate_error(predicate)
    if error:
        raise ValueError(error)
    result = dict(predicate)
    if not _is_json_value(result):
        raise ValueError("visibility predicate must be JSON-serializable")
    return result


def validate_config_ui_schema(
    schema: Mapping[str, object],
    *,
    input_ports: Collection[str],
    table_input_ports: Collection[str] | None = None,
    schema_input_ports: Collection[str] | None = None,
) -> list[str]:
    """Check UI hints and their field and port references in a Pydantic schema.

    ``table_input_ports`` narrows which of ``input_ports`` accept a table; when
    given, a column picker must name one of them. ``schema_input_ports`` does
    the same for an answer format (`json.schema@1`).
    """
    definitions = _mapping(schema.get("$defs"))
    visited_definitions: set[str] = set()
    errors: list[str] = []

    def resolve(
        current: Mapping[str, object], active_refs: frozenset[str]
    ) -> tuple[list[Mapping[str, object]], frozenset[str]]:
        # Draft 2020-12 applies both the referenced schema and its siblings.
        layers = [current]
        while isinstance(ref := current.get("$ref"), str) and ref.startswith(
            "#/$defs/"
        ):
            name = ref.removeprefix("#/$defs/").replace("~1", "/").replace("~0", "~")
            if name in active_refs or name not in definitions:
                break
            visited_definitions.add(name)
            active_refs = active_refs | {name}
            current = _mapping(definitions[name])
            layers.append(current)
        return layers, active_refs

    def enum_keys(
        layers: Sequence[Mapping[str, object]], active_refs: frozenset[str]
    ) -> set[str]:
        keys: set[str] = set()
        for layer in layers:
            keys.update(str(value) for value in _list(layer.get("enum")))
            discriminator = _mapping(layer.get("discriminator"))
            keys.update(_mapping(discriminator.get("mapping")))
            for variant in _list(layer.get("anyOf")):
                resolved, refs = resolve(_mapping(variant), active_refs)
                keys.update(enum_keys(resolved, refs))
        return keys

    def walk(
        current: Mapping[str, object],
        path: str,
        *,
        fields: Collection[str] = (),
        field: str | None = None,
        active_refs: frozenset[str] = frozenset(),
    ) -> None:
        layers, active_refs = resolve(current, active_refs)
        properties = {
            name for layer in layers for name in _mapping(layer.get("properties"))
        }
        for layer in layers:
            for key, value in layer.items():
                if key.startswith("x-grafy-"):
                    error = _extension_error(
                        key,
                        value,
                        fields=fields,
                        field=field,
                        input_ports=input_ports,
                        table_input_ports=table_input_ports,
                        schema_input_ports=schema_input_ports,
                        layers=layers,
                    )
                    if key == "x-grafy-enum-labels" and error is None:
                        unknown = _mapping(value).keys() - enum_keys(
                            layers, active_refs
                        )
                        if unknown:
                            error = f"labels reference unknown enum values {sorted(unknown)!r}"
                    if error:
                        errors.append(f"{path}: {key}: {error}")

            for name, prop in _mapping(layer.get("properties")).items():
                walk(
                    _mapping(prop),
                    f"{path}.{name}",
                    fields=properties,
                    field=name,
                    active_refs=active_refs,
                )
            for location, child in _schema_children(layer):
                walk(
                    child,
                    f"{path}.{location}",
                    fields=fields,
                    field=field,
                    active_refs=active_refs,
                )

    walk(schema, "$")
    for name, definition in definitions.items():
        if name not in visited_definitions:
            walk(_mapping(definition), f"#/$defs/{name}", active_refs=frozenset({name}))
    return errors


def _schema_children(
    schema: Mapping[str, object],
) -> Iterator[tuple[str, Mapping[str, object]]]:
    for keyword in ("anyOf", "oneOf", "allOf", "prefixItems"):
        for index, child in enumerate(_list(schema.get(keyword))):
            yield f"{keyword}[{index}]", _mapping(child)
    for keyword in (
        "items",
        "additionalProperties",
        "propertyNames",
        "not",
        "if",
        "then",
        "else",
        "contains",
    ):
        child = _mapping(schema.get(keyword))
        if child:
            yield keyword, child
    for keyword in ("patternProperties", "dependentSchemas"):
        for name, child in _mapping(schema.get(keyword)).items():
            yield f"{keyword}.{name}", _mapping(child)


def _extension_error(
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
    if key in _FLAG_KEYS:
        return None if isinstance(value, bool) else "expected a boolean"
    match key:
        case "x-grafy-widget":
            return None if _valid_widget(value) else f"unknown widget {value!r}"
        case "x-grafy-group":
            return None if _nonempty_string(value) else "expected a non-empty string"
        case "x-grafy-enum-labels":
            if not _valid_enum_labels(value) or not isinstance(value, dict):
                return "expected a non-empty object of strings to strings"
            return None
        case "x-grafy-visible-when":
            return _predicate_error(
                value, fields=fields, field=field, ports=input_ports
            )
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
    hint = _mapping(value)
    if "port" not in hint or hint.keys() - {"port", "valueTypes"}:
        return "expected an object with a port and optional valueTypes"
    port = hint["port"]
    if not _nonempty_string(port):
        return "port must be a non-empty string"
    if port not in input_ports:
        return f"unknown input port {port!r}"
    if table_input_ports is not None and port not in table_input_ports:
        return f"port {port!r} does not accept table.data@1"
    if "valueTypes" not in hint:
        return None
    value_types = _list(hint["valueTypes"])
    if not value_types:
        return "valueTypes must be a non-empty list"
    if not all(_is_table_value_type(item) for item in value_types):
        return "valueTypes must be table value types"
    return None


def _schema_field_from_port_error(
    value: object,
    *,
    input_ports: Collection[str],
    schema_input_ports: Collection[str] | None,
    layers: Sequence[Mapping[str, object]],
) -> str | None:
    hint = _mapping(value)
    if (
        "port" not in hint
        or "kind" not in hint
        or hint.keys() - {"port", "kind", "noneLabel"}
    ):
        return "expected an object with a port and a kind"
    port = hint["port"]
    if not _nonempty_string(port):
        return "port must be a non-empty string"
    if port not in input_ports:
        return f"unknown input port {port!r}"
    if schema_input_ports is not None and port not in schema_input_ports:
        return f"port {port!r} does not accept json.schema@1"
    kind = hint["kind"]
    if not isinstance(kind, str) or kind not in _SCHEMA_FIELD_KINDS:
        return f"unknown kind {kind!r}"
    if "noneLabel" in hint and (
        kind != "array" or not _nonempty_string(hint["noneLabel"])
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
        item_type = _mapping(layer.get("items")).get("type")
        if isinstance(item_type, str):
            items_type = item_type
    if kind == "array":
        if declared == ["string"]:
            return None
        return "kind 'array' requires a string field"
    if declared == ["array"] and items_type == "string":
        return None
    return "kind 'repeatable' requires an array of strings"
