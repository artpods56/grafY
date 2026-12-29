"""UI hints for node config schemas. These hints do not validate config values."""

from collections.abc import Collection, Iterator, Mapping, Sequence
from typing import Literal

from pydantic import JsonValue

from grafy_core.contracts.table import TableColumn
from grafy_core.nodes.config_extensions import (
    COLUMN_FROM_PORT,
    FLAG_KEYS,
    SCHEMA_FIELD_FROM_PORT,
    SCHEMA_FIELD_KINDS,
    SchemaFieldKind,
    WidgetKind,
    column_alternate_error,
    extension_error,
    is_table_value_type,
    valid_enum_labels,
    valid_widget,
)
from grafy_core.nodes.config_predicates import (
    as_list,
    as_mapping,
    checked_predicate,
    is_boolean,
    is_sequence,
    nonempty_string,
)


def when_field_eq(field: str, value: JsonValue) -> dict[str, JsonValue]:
    return checked_predicate({"field": field, "eq": value})


def when_field_neq(field: str, value: JsonValue) -> dict[str, JsonValue]:
    return checked_predicate({"field": field, "neq": value})


def when_field_in(field: str, values: Sequence[JsonValue]) -> dict[str, JsonValue]:
    if not is_sequence(values):
        raise ValueError("in must be a sequence of JSON values")
    return checked_predicate({"field": field, "in": list(values)})


def when_field_truthy(field: str, expected: bool = True) -> dict[str, JsonValue]:
    return checked_predicate({"field": field, "truthy": expected})


def when_port_connected(port: str, connected: bool = True) -> dict[str, JsonValue]:
    if not is_boolean(connected):
        raise ValueError("connected must be a boolean")
    if connected:
        return checked_predicate({"portConnected": port})
    return checked_predicate({"portConnected": port, "is": False})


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
        if not is_sequence(types):
            raise ValueError(f"{key} must be a sequence of artifact type keys")
        if types:
            predicate[key] = list(types)
    if when_unconnected is not None:
        predicate["whenUnconnected"] = when_unconnected
    return checked_predicate({"portArtifactType": predicate})


def when_all(*predicates: Mapping[str, JsonValue]) -> dict[str, JsonValue]:
    return checked_predicate({"all": [checked_predicate(p) for p in predicates]})


def when_any(*predicates: Mapping[str, JsonValue]) -> dict[str, JsonValue]:
    return checked_predicate({"any": [checked_predicate(p) for p in predicates]})


def when_not(predicate: Mapping[str, JsonValue]) -> dict[str, JsonValue]:
    return {"not": checked_predicate(predicate)}


def field_ui(
    *,
    advanced: bool = False,
    hidden: bool = False,
    auto_id: bool = False,
    dynamic_options: bool = False,
    enum_from_option: tuple[str, Sequence[str]] | None = None,
    widget: WidgetKind | None = None,
    enum_labels: Mapping[str, str] | None = None,
    group: str | None = None,
    visible_when: Mapping[str, JsonValue] | None = None,
    column_from_port: str | None = None,
    column_types: Sequence[str] | None = None,
    column_alternate: tuple[str, Sequence[TableColumn]] | None = None,
    schema_field_from_port: str | None = None,
    schema_field_kind: SchemaFieldKind | None = None,
    schema_field_none_label: str | None = None,
) -> dict[str, JsonValue]:
    """Build schema extensions for a Pydantic field."""
    extra: dict[str, JsonValue] = {}
    for key, value in zip(
        FLAG_KEYS,
        (advanced, hidden, auto_id, dynamic_options),
        strict=True,
    ):
        if not is_boolean(value):
            raise ValueError(f"{key} must be a boolean")
        if value:
            extra[key] = True
    if enum_from_option is not None:
        source, fallback = enum_from_option
        if (
            not nonempty_string(source)
            or not is_sequence(fallback)
            or not fallback
            or not all(map(nonempty_string, fallback))
        ):
            raise ValueError("Expected an option source and fallback choices")
        extra["x-grafy-enum-from-option"] = {
            "field": source,
            "fallback": list(fallback),
        }
    if widget is not None:
        if not valid_widget(widget):
            raise ValueError(f"unknown x-grafy-widget {widget!r}")
        extra["x-grafy-widget"] = widget
    if enum_labels is not None:
        if not valid_enum_labels(enum_labels):
            raise ValueError(
                "x-grafy-enum-labels must be a non-empty mapping of strings to strings"
            )
        extra["x-grafy-enum-labels"] = dict(enum_labels)
    if group is not None:
        if not nonempty_string(group):
            raise ValueError("x-grafy-group must be a non-empty string")
        extra["x-grafy-group"] = group
    if visible_when is not None:
        extra["x-grafy-visible-when"] = checked_predicate(visible_when)
    if column_types is not None and column_from_port is None:
        raise ValueError(f"{COLUMN_FROM_PORT} column_types requires column_from_port")
    if column_alternate is not None and column_from_port is None:
        raise ValueError(
            f"{COLUMN_FROM_PORT} column_alternate requires column_from_port"
        )
    if column_from_port is not None:
        extra[COLUMN_FROM_PORT] = _column_from_port_hint(
            column_from_port, column_types, column_alternate
        )
    if schema_field_kind is not None and schema_field_from_port is None:
        raise ValueError(
            f"{SCHEMA_FIELD_FROM_PORT} schema_field_kind requires "
            "schema_field_from_port"
        )
    if schema_field_none_label is not None and schema_field_from_port is None:
        raise ValueError(
            f"{SCHEMA_FIELD_FROM_PORT} schema_field_none_label requires "
            "schema_field_from_port"
        )
    if schema_field_from_port is not None:
        extra[SCHEMA_FIELD_FROM_PORT] = _schema_field_from_port_hint(
            schema_field_from_port, schema_field_kind, schema_field_none_label
        )
    return extra


def _column_from_port_hint(
    port: str,
    column_types: Sequence[str] | None,
    alternate: tuple[str, Sequence[TableColumn]] | None,
) -> dict[str, JsonValue]:
    """Build the column picker hint naming the table input port to read columns from."""

    if not nonempty_string(port):
        raise ValueError(f"{COLUMN_FROM_PORT} port must be a non-empty string")
    hint: dict[str, JsonValue] = {"port": port}
    if column_types is not None:
        if not is_sequence(column_types) or not column_types:
            raise ValueError(
                f"{COLUMN_FROM_PORT} column_types must be a non-empty sequence "
                "of table value types"
            )
        value_types: list[JsonValue] = []
        for value_type in column_types:
            if not is_table_value_type(value_type):
                raise ValueError(f"unknown table value type {value_type!r}")
            # A TableValueType member is a str; store the plain value.
            name = str(value_type)
            if name not in value_types:
                value_types.append(name)
        hint["valueTypes"] = value_types
    if alternate is not None:
        hint["alternate"] = _column_alternate_hint(port, alternate)
    return hint


def _column_alternate_hint(
    primary_port: str,
    alternate: tuple[str, Sequence[TableColumn]],
) -> dict[str, JsonValue]:
    port, columns = alternate
    hint: dict[str, JsonValue] = {
        "port": port,
        "columns": [
            {
                "id": column.id,
                "title": column.title,
                "value_type": column.value_type.value,
            }
            for column in columns
        ],
    }
    if error := column_alternate_error(
        hint, primary_port=primary_port, input_ports=None
    ):
        raise ValueError(f"{COLUMN_FROM_PORT} {error}")
    return hint


def _schema_field_from_port_hint(
    port: str, kind: object, none_label: str | None
) -> dict[str, JsonValue]:
    """Build the hint that names one list, or several non-list fields, on a format."""

    if not nonempty_string(port):
        raise ValueError(f"{SCHEMA_FIELD_FROM_PORT} port must be a non-empty string")
    if not isinstance(kind, str) or kind not in SCHEMA_FIELD_KINDS:
        raise ValueError(f"{SCHEMA_FIELD_FROM_PORT} unknown kind {kind!r}")
    hint: dict[str, JsonValue] = {"port": port, "kind": kind}
    if none_label is None:
        return hint
    if kind != "array" or not nonempty_string(none_label):
        raise ValueError(
            f"{SCHEMA_FIELD_FROM_PORT} noneLabel must be a non-empty string "
            "on kind 'array'"
        )
    hint["noneLabel"] = none_label
    return hint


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
    definitions = as_mapping(schema.get("$defs"))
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
            current = as_mapping(definitions[name])
            layers.append(current)
        return layers, active_refs

    def enum_keys(
        layers: Sequence[Mapping[str, object]], active_refs: frozenset[str]
    ) -> set[str]:
        keys: set[str] = set()
        for layer in layers:
            keys.update(str(value) for value in as_list(layer.get("enum")))
            discriminator = as_mapping(layer.get("discriminator"))
            keys.update(as_mapping(discriminator.get("mapping")))
            for variant in as_list(layer.get("anyOf")):
                resolved, refs = resolve(as_mapping(variant), active_refs)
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
            name for layer in layers for name in as_mapping(layer.get("properties"))
        }
        for layer in layers:
            for key, value in layer.items():
                if key.startswith("x-grafy-"):
                    error = extension_error(
                        key,
                        value,
                        fields=fields,
                        field=field,
                        input_ports=input_ports,
                        table_input_ports=table_input_ports,
                        schema_input_ports=schema_input_ports,
                        layers=layers,
                    )
                    if key == "x-grafy-enum-from-option" and error is None:
                        fallback = as_list(as_mapping(value)["fallback"])
                        declared = enum_keys(layers, active_refs)
                        if any(option not in declared for option in fallback):
                            error = "fallback must use declared enum values"
                    if key == "x-grafy-enum-labels" and error is None:
                        unknown = as_mapping(value).keys() - enum_keys(
                            layers, active_refs
                        )
                        if unknown:
                            error = f"labels reference unknown enum values {sorted(unknown)!r}"
                    if error:
                        errors.append(f"{path}: {key}: {error}")

            for name, prop in as_mapping(layer.get("properties")).items():
                walk(
                    as_mapping(prop),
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
            walk(
                as_mapping(definition), f"#/$defs/{name}", active_refs=frozenset({name})
            )
    return errors


def _schema_children(
    schema: Mapping[str, object],
) -> Iterator[tuple[str, Mapping[str, object]]]:
    for keyword in ("anyOf", "oneOf", "allOf", "prefixItems"):
        for index, child in enumerate(as_list(schema.get(keyword))):
            yield f"{keyword}[{index}]", as_mapping(child)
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
        child = as_mapping(schema.get(keyword))
        if child:
            yield keyword, child
    for keyword in ("patternProperties", "dependentSchemas"):
        for name, child in as_mapping(schema.get(keyword)).items():
            yield f"{keyword}.{name}", as_mapping(child)
