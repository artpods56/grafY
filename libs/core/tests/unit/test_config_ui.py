from collections.abc import Mapping, Sequence
from enum import Enum
from typing import Annotated, Literal, cast

import pytest
from grafy_core.nodes.config_ui import (
    WidgetKind,
    field_ui,
    validate_config_ui_schema,
    when_all,
    when_any,
    when_field_eq,
    when_field_in,
    when_field_neq,
    when_field_truthy,
    when_not,
    when_port_artifact_type,
    when_port_connected,
)
from grafy_core.contracts.table import TableColumn, TableValueType
from pydantic import BaseModel, Field, JsonValue


def test_field_predicates() -> None:
    assert when_field_eq("scope", None) == {"field": "scope", "eq": None}
    assert when_field_neq("scope", "whole") == {"field": "scope", "neq": "whole"}
    assert when_field_in("scope", ("whole", "area")) == {
        "field": "scope",
        "in": ["whole", "area"],
    }
    assert when_field_truthy("scope") == {"field": "scope", "truthy": True}
    assert when_field_truthy("scope", False) == {"field": "scope", "truthy": False}


def test_port_predicates() -> None:
    assert when_port_connected("file") == {"portConnected": "file"}
    assert when_port_connected("file", False) == {"portConnected": "file", "is": False}
    assert when_port_artifact_type(
        "file",
        in_types=("file.csv@1",),
        not_in=("file.xlsx@2",),
        when_unconnected="hide",
    ) == {
        "portArtifactType": {
            "port": "file",
            "in": ["file.csv@1"],
            "notIn": ["file.xlsx@2"],
            "whenUnconnected": "hide",
        }
    }
    assert when_port_artifact_type("file", in_types=(), not_in=("file.csv@1",)) == {
        "portArtifactType": {"port": "file", "notIn": ["file.csv@1"]}
    }


def test_composite_predicates() -> None:
    assert when_all(when_port_connected("file"), when_field_eq("scope", "area")) == {
        "all": [{"portConnected": "file"}, {"field": "scope", "eq": "area"}]
    }
    assert when_any(when_not(when_field_truthy("scope"))) == {
        "any": [{"not": {"field": "scope", "truthy": True}}]
    }


def test_predicate_builders_reject_bad_arguments() -> None:
    with pytest.raises(ValueError, match="non-empty string"):
        when_field_eq("", True)
    with pytest.raises(ValueError, match="JSON value"):
        when_field_neq("scope", float("inf"))
    with pytest.raises(ValueError, match="sequence of JSON values"):
        when_field_in("scope", "area")
    with pytest.raises(ValueError, match="requires in or notIn"):
        when_port_artifact_type("file", in_types=(), not_in=())
    with pytest.raises(ValueError, match="id@version"):
        when_port_artifact_type("file", in_types=("file.csv@0",))
    with pytest.raises(ValueError, match="id@version"):
        when_port_artifact_type("file", not_in=("file.csv",))
    with pytest.raises(ValueError, match="whenUnconnected"):
        when_port_artifact_type(
            "file",
            in_types=("file.csv@1",),
            when_unconnected=cast("Literal['show', 'hide']", "yes"),
        )
    with pytest.raises(ValueError, match="non-empty list"):
        when_all()
    with pytest.raises(ValueError, match="non-empty list"):
        when_any()
    with pytest.raises(ValueError, match="predicate structure"):
        when_not({"unknown": "scope"})


def test_field_ui_emits_only_selected_extensions() -> None:
    assert field_ui() == {}
    assert field_ui(
        advanced=True,
        hidden=True,
        auto_id=True,
        widget="segmented",
        enum_labels={"whole": "Whole page"},
        group="Scan",
        visible_when=when_port_connected("file"),
    ) == {
        "x-grafy-advanced": True,
        "x-grafy-hidden": True,
        "x-grafy-auto-id": True,
        "x-grafy-widget": "segmented",
        "x-grafy-enum-labels": {"whole": "Whole page"},
        "x-grafy-group": "Scan",
        "x-grafy-visible-when": {"portConnected": "file"},
    }


def test_field_ui_rejects_bad_arguments() -> None:
    with pytest.raises(ValueError, match="boolean"):
        field_ui(advanced=cast(bool, 1))
    with pytest.raises(ValueError, match="unknown x-grafy-widget"):
        field_ui(widget=cast(WidgetKind, "textbox"))
    with pytest.raises(ValueError, match="non-empty string"):
        field_ui(group=" ")
    with pytest.raises(ValueError, match="mapping of strings to strings"):
        field_ui(enum_labels={})
    with pytest.raises(ValueError, match="mapping of strings to strings"):
        field_ui(enum_labels=cast(Mapping[str, str], {"small": 1}))
    with pytest.raises(ValueError, match="exactly one operator"):
        field_ui(visible_when={"field": "scope", "eq": "area", "truthy": True})


def test_field_ui_emits_a_column_picker_hint() -> None:
    assert field_ui(column_from_port="items") == {
        "x-grafy-column-from-port": {"port": "items"}
    }
    assert field_ui(
        advanced=True,
        column_from_port="items",
        column_types=("number", "integer", "decimal", "number"),
    ) == {
        "x-grafy-advanced": True,
        "x-grafy-column-from-port": {
            "port": "items",
            "valueTypes": ["number", "integer", "decimal"],
        },
    }


def test_field_ui_emits_an_alternate_column_schema() -> None:
    columns = [
        TableColumn(id="position", title="Position", value_type=TableValueType.INTEGER),
        TableColumn(id="filename", title="Filename", value_type=TableValueType.TEXT),
    ]

    result = field_ui(column_from_port="right", column_alternate=("scans", columns))

    assert result == {
        "x-grafy-column-from-port": {
            "port": "right",
            "alternate": {
                "port": "scans",
                "columns": [
                    {
                        "id": "position",
                        "title": "Position",
                        "value_type": "integer",
                    },
                    {"id": "filename", "title": "Filename", "value_type": "text"},
                ],
            },
        }
    }
    assert (
        validate_config_ui_schema(
            {"properties": {"column": result}},
            input_ports=("right", "scans"),
            table_input_ports=("right",),
        )
        == []
    )


def test_field_ui_rejects_bad_column_picker_arguments() -> None:
    with pytest.raises(ValueError, match="column_types requires column_from_port"):
        field_ui(column_types=("text",))
    with pytest.raises(ValueError, match="port must be a non-empty string"):
        field_ui(column_from_port=" ")
    with pytest.raises(ValueError, match="non-empty sequence"):
        field_ui(column_from_port="items", column_types=())
    with pytest.raises(ValueError, match="non-empty sequence"):
        field_ui(column_from_port="items", column_types=cast(Sequence[str], "text"))
    with pytest.raises(ValueError, match="unknown table value type 'string'"):
        field_ui(column_from_port="items", column_types=("string",))
    with pytest.raises(ValueError, match="column_alternate requires column_from_port"):
        field_ui(
            column_alternate=(
                "scans",
                [TableColumn(id="position", title="Position")],
            )
        )
    with pytest.raises(ValueError, match="alternate port must differ"):
        field_ui(
            column_from_port="items",
            column_alternate=(
                "items",
                [TableColumn(id="position", title="Position")],
            ),
        )
    with pytest.raises(ValueError, match="alternate columns must be a non-empty list"):
        field_ui(column_from_port="items", column_alternate=("scans", []))
    with pytest.raises(ValueError, match="alternate column ids must be unique"):
        field_ui(
            column_from_port="items",
            column_alternate=(
                "scans",
                [
                    TableColumn(id="position", title="Position"),
                    TableColumn(id="position", title="Position again"),
                ],
            ),
        )


def test_field_ui_emits_a_schema_field_hint() -> None:
    assert field_ui(
        schema_field_from_port="json_schema", schema_field_kind="array"
    ) == {"x-grafy-schema-field-from-port": {"port": "json_schema", "kind": "array"}}
    assert field_ui(
        schema_field_from_port="json_schema", schema_field_kind="repeatable"
    ) == {
        "x-grafy-schema-field-from-port": {
            "port": "json_schema",
            "kind": "repeatable",
        }
    }
    assert field_ui(
        schema_field_from_port="json_schema",
        schema_field_kind="array",
        schema_field_none_label="Document",
    ) == {
        "x-grafy-schema-field-from-port": {
            "port": "json_schema",
            "kind": "array",
            "noneLabel": "Document",
        }
    }


def test_field_ui_rejects_bad_schema_field_arguments() -> None:
    with pytest.raises(ValueError, match="schema_field_kind requires"):
        field_ui(schema_field_kind="array")
    with pytest.raises(ValueError, match="port must be a non-empty string"):
        field_ui(schema_field_from_port=" ", schema_field_kind="array")
    with pytest.raises(ValueError, match="unknown kind None"):
        field_ui(schema_field_from_port="json_schema")
    with pytest.raises(ValueError, match="unknown kind 'object'"):
        field_ui(
            schema_field_from_port="json_schema",
            schema_field_kind=cast(Literal["array", "repeatable"], "object"),
        )
    with pytest.raises(ValueError, match="none_label requires schema_field_from_port"):
        field_ui(schema_field_none_label="Document")
    with pytest.raises(
        ValueError, match="noneLabel must be a non-empty string on kind 'array'"
    ):
        field_ui(
            schema_field_from_port="json_schema",
            schema_field_kind="repeatable",
            schema_field_none_label="Source row",
        )
    for blank in ("", "   "):
        with pytest.raises(
            ValueError, match="noneLabel must be a non-empty string on kind 'array'"
        ):
            field_ui(
                schema_field_from_port="json_schema",
                schema_field_kind="array",
                schema_field_none_label=blank,
            )


@pytest.mark.parametrize(
    ("key", "value", "error"),
    [
        ("x-grafy-other", True, "unknown extension"),
        (
            "x-grafy-enum-from-option",
            {"field": "missing", "fallback": ["area"]},
            "expected another config field as option source",
        ),
        (
            "x-grafy-enum-from-option",
            {"field": "mode", "fallback": ["bad"]},
            "fallback must use declared enum values",
        ),
        ("x-grafy-advanced", 1, "expected a boolean"),
        ("x-grafy-hidden", "false", "expected a boolean"),
        ("x-grafy-auto-id", None, "expected a boolean"),
        ("x-grafy-widget", "textbox", "unknown widget 'textbox'"),
        ("x-grafy-group", "", "expected a non-empty string"),
        (
            "x-grafy-enum-labels",
            {"area": True},
            "expected a non-empty object of strings to strings",
        ),
        (
            "x-grafy-enum-labels",
            {"unknown": "Unknown"},
            "labels reference unknown enum values ['unknown']",
        ),
        (
            "x-grafy-visible-when",
            {"field": "missing", "eq": None},
            "unknown sibling field 'missing'",
        ),
        (
            "x-grafy-visible-when",
            {"field": "scope", "truthy": True},
            "field 'scope' references itself",
        ),
        (
            "x-grafy-visible-when",
            {"portConnected": "wrong"},
            "unknown input port 'wrong'",
        ),
        (
            "x-grafy-visible-when",
            {"portArtifactType": {"port": "wrong", "in": ["file.csv@1"]}},
            "unknown input port 'wrong'",
        ),
        (
            "x-grafy-visible-when",
            {"portConnected": "file", "is": 0},
            "portConnected.is must be a boolean",
        ),
        (
            "x-grafy-visible-when",
            {"any": []},
            "any must be a non-empty list of predicates",
        ),
        (
            "x-grafy-visible-when",
            {"not": {"field": "mode", "truthy": "yes"}},
            "truthy must be a boolean",
        ),
    ],
)
def test_schema_reports_bad_ui_extension(
    key: str, value: JsonValue, error: str
) -> None:
    schema = {
        "properties": {"mode": {}, "scope": {"enum": ["area", "whole"], key: value}}
    }
    assert validate_config_ui_schema(schema, input_ports=("file",)) == [
        f"$.scope: {key}: {error}"
    ]


@pytest.mark.parametrize(
    ("hint", "error"),
    [
        (True, "expected an object with a port and optional valueTypes"),
        ({}, "expected an object with a port and optional valueTypes"),
        (
            {"valueTypes": ["text"]},
            "expected an object with a port and optional valueTypes",
        ),
        (
            {"port": "table", "value_types": ["text"]},
            "expected an object with a port and optional valueTypes",
        ),
        ({"port": " "}, "port must be a non-empty string"),
        ({"port": "wrong"}, "unknown input port 'wrong'"),
        ({"port": "table", "valueTypes": []}, "valueTypes must be a non-empty list"),
        (
            {"port": "table", "valueTypes": "text"},
            "valueTypes must be a non-empty list",
        ),
        (
            {"port": "table", "valueTypes": ["text", "string"]},
            "valueTypes must be table value types",
        ),
    ],
)
def test_schema_reports_bad_column_picker_hint(hint: JsonValue, error: str) -> None:
    schema = {"properties": {"column": {"x-grafy-column-from-port": hint}}}
    assert validate_config_ui_schema(schema, input_ports=("table",)) == [
        f"$.column: x-grafy-column-from-port: {error}"
    ]


def test_column_picker_port_must_accept_a_table() -> None:
    class Config(BaseModel):
        column: str = Field(
            json_schema_extra=field_ui(column_from_port="file", column_types=("text",))
        )

    schema = Config.model_json_schema()
    assert validate_config_ui_schema(schema, input_ports=("file", "table")) == []
    assert validate_config_ui_schema(
        schema,
        input_ports=("file", "table"),
        table_input_ports=("table",),
    ) == [
        "$.column: x-grafy-column-from-port: port 'file' does not accept table.data@1"
    ]


@pytest.mark.parametrize(
    ("alternate", "error"),
    [
        ({}, "alternate must be an object with a port and columns"),
        (
            {"port": "missing", "columns": []},
            "unknown alternate input port 'missing'",
        ),
        (
            {
                "port": "scans",
                "columns": [
                    {"id": " position", "title": "Position", "value_type": "integer"}
                ],
            },
            "alternate columns must be valid table columns",
        ),
        (
            {
                "port": "scans",
                "columns": [
                    {"id": "position", "title": "Position", "value_type": "integer"},
                    {"id": "position", "title": "Again", "value_type": "integer"},
                ],
            },
            "alternate column ids must be unique",
        ),
    ],
)
def test_schema_reports_bad_alternate_column_schema(
    alternate: JsonValue, error: str
) -> None:
    schema = {
        "properties": {
            "column": {
                "x-grafy-column-from-port": {
                    "port": "right",
                    "alternate": alternate,
                }
            }
        }
    }

    result = validate_config_ui_schema(
        schema,
        input_ports=("right", "scans"),
        table_input_ports=("right",),
    )

    assert result == [f"$.column: x-grafy-column-from-port: {error}"]


@pytest.mark.parametrize(
    ("hint", "error"),
    [
        (True, "expected an object with a port and a kind"),
        ({}, "expected an object with a port and a kind"),
        ({"port": "json_schema"}, "expected an object with a port and a kind"),
        (
            {"port": "json_schema", "kind": "array", "valueTypes": ["text"]},
            "expected an object with a port and a kind",
        ),
        ({"port": " ", "kind": "array"}, "port must be a non-empty string"),
        ({"port": "wrong", "kind": "array"}, "unknown input port 'wrong'"),
        ({"port": "json_schema", "kind": "object"}, "unknown kind 'object'"),
        ({"port": "json_schema", "kind": 1}, "unknown kind 1"),
        (
            {"port": "json_schema", "kind": "array", "noneLabel": ""},
            "noneLabel must be a non-empty string on kind 'array'",
        ),
        (
            {"port": "json_schema", "kind": "array", "noneLabel": " "},
            "noneLabel must be a non-empty string on kind 'array'",
        ),
        (
            {"port": "json_schema", "kind": "array", "noneLabel": 5},
            "noneLabel must be a non-empty string on kind 'array'",
        ),
        (
            {"port": "json_schema", "kind": "array", "noneLabel": None},
            "noneLabel must be a non-empty string on kind 'array'",
        ),
        (
            {
                "port": "json_schema",
                "kind": "repeatable",
                "noneLabel": "Document",
            },
            "noneLabel must be a non-empty string on kind 'array'",
        ),
    ],
)
def test_schema_reports_bad_schema_field_hint(hint: JsonValue, error: str) -> None:
    schema = {
        "type": "object",
        "properties": {
            "explode_field": {
                "type": "string",
                "x-grafy-schema-field-from-port": hint,
            }
        },
    }
    assert validate_config_ui_schema(schema, input_ports=("json_schema",)) == [
        f"$.explode_field: x-grafy-schema-field-from-port: {error}"
    ]


def test_schema_field_hint_accepts_a_none_label() -> None:
    schema = {
        "type": "object",
        "properties": {
            "explode_field": {
                "type": "string",
                "x-grafy-schema-field-from-port": {
                    "port": "json_schema",
                    "kind": "array",
                    "noneLabel": "Document",
                },
            }
        },
    }
    assert (
        validate_config_ui_schema(
            schema,
            input_ports=("json_schema",),
            schema_input_ports=("json_schema",),
        )
        == []
    )


def test_schema_field_port_must_accept_an_answer_format() -> None:
    class Config(BaseModel):
        explode_field: str = Field(
            json_schema_extra=field_ui(
                schema_field_from_port="table", schema_field_kind="array"
            )
        )
        repeat_fields: list[str] = Field(
            default_factory=list,
            json_schema_extra=field_ui(
                schema_field_from_port="json_schema", schema_field_kind="repeatable"
            ),
        )

    schema = Config.model_json_schema()
    assert validate_config_ui_schema(schema, input_ports=("table", "json_schema")) == []
    assert validate_config_ui_schema(
        schema,
        input_ports=("table", "json_schema"),
        schema_input_ports=("json_schema",),
    ) == [
        "$.explode_field: x-grafy-schema-field-from-port: "
        "port 'table' does not accept json.schema@1"
    ]


def test_schema_field_kind_must_fit_the_field_type() -> None:
    class NamesOnAString(BaseModel):
        repeat_fields: str = Field(
            json_schema_extra=field_ui(
                schema_field_from_port="json_schema", schema_field_kind="repeatable"
            )
        )

    class OneListOnAnArray(BaseModel):
        explode_field: list[str] = Field(
            default_factory=list,
            json_schema_extra=field_ui(
                schema_field_from_port="json_schema", schema_field_kind="array"
            ),
        )

    assert validate_config_ui_schema(
        NamesOnAString.model_json_schema(),
        input_ports=("json_schema",),
        schema_input_ports=("json_schema",),
    ) == [
        "$.repeat_fields: x-grafy-schema-field-from-port: "
        "kind 'repeatable' requires an array of strings"
    ]
    assert validate_config_ui_schema(
        OneListOnAnArray.model_json_schema(),
        input_ports=("json_schema",),
        schema_input_ports=("json_schema",),
    ) == [
        "$.explode_field: x-grafy-schema-field-from-port: "
        "kind 'array' requires a string field"
    ]


def test_column_picker_hint_on_a_table_port_is_accepted() -> None:
    class Config(BaseModel):
        column: str = Field(
            json_schema_extra=field_ui(
                column_from_port="table", column_types=tuple(TableValueType)
            )
        )

    schema = Config.model_json_schema()
    assert (
        validate_config_ui_schema(
            schema,
            input_ports=("file", "table"),
            table_input_ports=("table",),
        )
        == []
    )
    assert schema["properties"]["column"]["x-grafy-column-from-port"]["valueTypes"] == [
        value_type.value for value_type in TableValueType
    ]


class ScanMode(Enum):
    AREA = 1
    WHOLE = 2


class ScanWindow(BaseModel):
    mode: ScanMode | None = Field(
        default=None, json_schema_extra=field_ui(enum_labels={"1": "Selected area"})
    )
    width: int = Field(
        json_schema_extra=field_ui(visible_when=when_field_eq("mode", 1))
    )


class InvalidWindow(BaseModel):
    width: int = Field(
        json_schema_extra=field_ui(
            visible_when=when_all(
                when_field_truthy("mode"), when_port_connected("file")
            )
        )
    )


def test_schema_resolves_nullable_enum_refs_and_nested_array_fields() -> None:
    class Config(BaseModel):
        windows: list[ScanWindow]

    assert validate_config_ui_schema(Config.model_json_schema(), input_ports=()) == []


def test_nested_fields_only_see_siblings_inside_their_object() -> None:
    class Config(BaseModel):
        mode: str
        windows: list[InvalidWindow]

    assert validate_config_ui_schema(
        Config.model_json_schema(), input_ports=("file",)
    ) == [
        "$.windows.items.width: x-grafy-visible-when: all[0]: unknown sibling field 'mode'"
    ]


class UniformStyle(BaseModel):
    kind: Literal["uniform"]


class CategorizedStyle(BaseModel):
    kind: Literal["categorized"]
    category: str = Field(
        json_schema_extra=field_ui(visible_when=when_field_eq("kind", "categorized"))
    )


def test_schema_checks_discriminator_mapping_and_variants() -> None:
    class Layer(BaseModel):
        style: Annotated[
            UniformStyle | CategorizedStyle, Field(discriminator="kind")
        ] = Field(
            json_schema_extra=field_ui(
                enum_labels={"uniform": "Uniform", "categorized": "Categories"}
            )
        )

    schema = Layer.model_json_schema()
    assert validate_config_ui_schema(schema, input_ports=()) == []
    schema["properties"]["style"]["x-grafy-enum-labels"]["other"] = "Other"
    schema["$defs"]["CategorizedStyle"]["properties"]["category"][
        "x-grafy-visible-when"
    ] = {"field": "style", "truthy": True}
    assert validate_config_ui_schema(schema, input_ports=()) == [
        "$.style: x-grafy-enum-labels: labels reference unknown enum values ['other']",
        "$.style.oneOf[1].category: x-grafy-visible-when: unknown sibling field 'style'",
    ]


def test_schema_checks_ref_siblings_in_each_enclosing_object() -> None:
    schema = {
        "$defs": {"scope/mode": {"enum": ["area", "whole"]}},
        "properties": {
            "enabled": {"type": "boolean"},
            "scope": {
                "$ref": "#/$defs/scope~1mode",
                "x-grafy-enum-labels": {"area": "Selected area"},
                "x-grafy-visible-when": {"field": "enabled", "eq": True},
            },
            "nested": {
                "properties": {
                    "scope": {
                        "$ref": "#/$defs/scope~1mode",
                        "x-grafy-visible-when": {"field": "enabled", "eq": True},
                    }
                }
            },
        },
    }
    assert validate_config_ui_schema(schema, input_ports=()) == [
        "$.nested.scope: x-grafy-visible-when: unknown sibling field 'enabled'"
    ]


def test_schema_terminates_on_recursive_refs_and_checks_siblings() -> None:
    schema = {
        "$ref": "#/$defs/Tree",
        "$defs": {
            "Tree": {
                "properties": {
                    "children": {
                        "items": {"$ref": "#/$defs/Tree", "x-grafy-widget": "invalid"}
                    }
                }
            }
        },
    }
    assert validate_config_ui_schema(schema, input_ports=()) == [
        "$.children.items: x-grafy-widget: unknown widget 'invalid'"
    ]
