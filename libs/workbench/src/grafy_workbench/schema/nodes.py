from enum import StrEnum
from typing import Annotated, Self, cast, final, override
from urllib.parse import quote

from jsonschema import Draft202012Validator
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictFloat,
    StrictInt,
    StrictStr,
    WithJsonSchema,
    model_validator,
)

from referencing.jsonschema import DRAFT202012

from grafy_core.artifacts import (
    NodeConfig,
    NodeInput,
    NodeOutput,
)
from grafy_core.nodes.config_ui import field_ui
from grafy_core.nodes import Node, NodeExecutionContext, Plugs
from grafy_core.plugins import NodeCachePolicy
from grafy_core.contracts.schema import parse_json_schema

from grafy_workbench.schema.declaration import SCHEMAS
from grafy_workbench.schema.values import (
    JsonSchemaText,
    canonical_schema_text,
    json_data_artifact,
    json_schema_artifact,
)


SCHEMAS.register(json_schema_artifact())
SCHEMAS.register(json_data_artifact())


class SchemaFieldKind(StrEnum):
    STRING = "string"
    INTEGER = "integer"
    NUMBER = "number"
    BOOLEAN = "boolean"
    SEQUENCE = "sequence"
    SCHEMA = "schema"
    ENUM = "enum"
    OBJECT = "object"
    REF = "ref"


class SchemaSequenceItemKind(StrEnum):
    STRING = "string"
    INTEGER = "integer"
    NUMBER = "number"
    BOOLEAN = "boolean"
    SCHEMA = "schema"
    ENUM = "enum"
    OBJECT = "object"
    REF = "ref"


type Count = Annotated[StrictInt, Field(ge=0)]
type Bound = Annotated[
    StrictInt | StrictFloat,
    Field(allow_inf_nan=False),
    WithJsonSchema({"type": "number"}),
]


class SchemaValueOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    nullable: StrictBool | None = Field(
        default=None,
        description="When unset, only optional legacy primitive fields allow null.",
    )
    title: StrictStr = ""
    description: StrictStr = ""
    min_length: Count | None = None
    max_length: Count | None = None
    minimum: Bound | None = None
    maximum: Bound | None = None
    min_items: Count | None = None
    max_items: Count | None = None

    def check_bounds(self, kind: SchemaFieldKind) -> None:
        for lower, upper, allowed, label in (
            (
                self.min_length,
                self.max_length,
                kind in ("string", "enum"),
                "length",
            ),
            (self.minimum, self.maximum, kind in ("integer", "number"), "numeric"),
            (self.min_items, self.max_items, kind == "sequence", "item count"),
        ):
            if lower is None and upper is None:
                continue
            if not allowed:
                raise ValueError(f"{kind} cannot have {label} bounds")
            if lower is not None and upper is not None and lower > upper:
                raise ValueError(f"Minimum {label} exceeds maximum")


class JsonSchemaBuilderField(SchemaValueOptions):
    id: StrictStr = Field(
        min_length=1,
        max_length=255,
        description="Stable field identifier.",
    )
    name: StrictStr = Field(
        min_length=1,
        description="Property name emitted in the object schema.",
    )
    kind: SchemaFieldKind
    required: bool = False
    item_kind: SchemaSequenceItemKind | None = None
    item_options: SchemaValueOptions | None = None
    enum_values: list[StrictStr] | None = None
    ref: StrictStr | None = None
    fields: list["JsonSchemaBuilderField"] | None = None
    additional_properties: StrictBool | None = None

    @property
    def value_kind(self) -> SchemaFieldKind:
        return SchemaFieldKind(self.item_kind) if self.item_kind else self.kind

    @model_validator(mode="after")
    def validate_field(self) -> Self:
        if self.id != self.id.strip():
            raise ValueError("Schema field id must not have surrounding whitespace")
        if self.kind is SchemaFieldKind.SEQUENCE and self.item_kind is None:
            raise ValueError("Sequence schema fields must declare item_kind")
        if self.kind is not SchemaFieldKind.SEQUENCE and self.item_kind is not None:
            raise ValueError("Only sequence schema fields may declare item_kind")
        kind = self.value_kind
        if kind is SchemaFieldKind.ENUM:
            if not self.enum_values or len(set(self.enum_values)) != len(
                self.enum_values
            ):
                raise ValueError("An enum needs a non-empty list of unique strings")
        elif self.enum_values is not None:
            raise ValueError("Only enums may declare enum_values")
        if kind is SchemaFieldKind.REF:
            if not self.ref:
                raise ValueError("A reference needs a definition name")
        elif self.ref is not None:
            raise ValueError("Only references may declare ref")
        if kind is SchemaFieldKind.OBJECT:
            _check_unique(self.fields or [])
        elif self.fields is not None or self.additional_properties is not None:
            raise ValueError("Only objects may declare fields or additional_properties")

        self.check_bounds(self.kind)
        if self.item_options is not None:
            if self.item_kind is None:
                raise ValueError("Only sequences may declare item_options")
            self.item_options.check_bounds(kind)
        return self


def _check_unique(fields: list[JsonSchemaBuilderField]) -> None:
    if len({field.id for field in fields}) != len(fields):
        raise ValueError("Schema field ids must be unique")
    if len({field.name for field in fields}) != len(fields):
        raise ValueError("Schema field names must be unique")


def _check_references(
    fields: list[JsonSchemaBuilderField], names: set[str], *, root: bool = False
) -> None:
    for field in fields:
        if field.ref is not None and field.ref not in names:
            raise ValueError(f"Unknown schema definition {field.ref!r}")
        if not root and field.value_kind is SchemaFieldKind.SCHEMA:
            raise ValueError("Only top-level properties can take a connected format")
        if field.fields:
            _check_references(field.fields, names)


class JsonSchemaBuilderConfig(NodeConfig):
    title: StrictStr = Field(
        default="",
        title="Format name",
        description="What this format is called.",
    )
    description: StrictStr = Field(
        default="",
        title="Format description",
        description="What the whole format is for. The model reads it.",
        json_schema_extra=field_ui(advanced=True),
    )
    additional_properties: bool = Field(
        default=False,
        title="Allow extra fields",
        description="Whether an answer may hold fields that are not listed here.",
        json_schema_extra=field_ui(advanced=True, widget="switch"),
    )
    fields: list[JsonSchemaBuilderField] = Field(
        default_factory=list,
        title="Fields",
        description="The fields of the format, in order.",
        json_schema_extra=field_ui(widget="schema-fields"),
    )

    # The fields widget edits both lists together so references and their targets
    # are committed in one change, without a second generic list on the card.
    definitions: list[JsonSchemaBuilderField] = Field(
        default_factory=list, json_schema_extra=field_ui(hidden=True)
    )
    declare_dialect: StrictBool = Field(
        default=False,
        title="Include Draft 2020-12 declaration",
        json_schema_extra=field_ui(advanced=True, widget="switch"),
    )

    @model_validator(mode="after")
    def validate_fields(self) -> Self:
        _check_unique(self.fields)
        _check_unique(self.definitions)
        names = {definition.name for definition in self.definitions}
        for definition in self.definitions:
            if definition.kind not in (SchemaFieldKind.OBJECT, SchemaFieldKind.ENUM):
                raise ValueError("A definition must be an object or enum")
            if definition.required or definition.nullable:
                raise ValueError("Set required and nullable on the reference")
        _check_references(self.fields, names, root=True)
        _check_references(self.definitions, names)
        return self


class JsonSchemaBuilderInput(NodeInput):
    schemas: Annotated[
        list[JsonSchemaText],
        Plugs(variadic=True, instance=True),
    ] = Field(
        default_factory=list,
        title="Answer format",
        description=(
            "Connected child schemas in the order of schema-consuming fields."
        ),
    )


class JsonSchemaBuilderOutput(NodeOutput):
    json_schema: Annotated[
        JsonSchemaText,
        Field(
            title="Answer format",
            description="Canonical Draft 2020-12 object JSON Schema text.",
        ),
    ]


def _pointer_token(name: str) -> str:
    return quote(name.replace("~", "~0").replace("/", "~1"), safe="")


def _rebase_child_refs(schema: dict[str, object], path: str) -> None:
    """A child with its own definitions no longer sits at the document root."""
    if "$id" in schema:
        return
    ref = schema.get("$ref")
    if isinstance(ref, str) and (ref == "#" or ref.startswith("#/")):
        schema["$ref"] = path + ref[1:]
    for subschema in DRAFT202012.subresources_of(schema):
        if isinstance(subschema, dict):
            _rebase_child_refs(cast(dict[str, object], subschema), path)


def _annotations(schema: dict[str, object], title: str, description: str) -> None:
    if title:
        schema["title"] = title
    if description:
        schema["description"] = description


def _object_schema(
    fields: list[JsonSchemaBuilderField],
    additional: bool,
    children: dict[str, JsonSchemaText],
    title: str = "",
    description: str = "",
) -> dict[str, object]:
    result: dict[str, object] = {
        "type": "object",
        "properties": {
            field.name: _field_schema(field, children.get(field.id)) for field in fields
        },
        "additionalProperties": additional,
    }
    _annotations(result, title, description)
    required = [field.name for field in fields if field.required]
    if required:
        result["required"] = required
    return result


def _field_schema(
    field: JsonSchemaBuilderField, child: JsonSchemaText | None = None
) -> dict[str, object]:
    kind = field.value_kind
    schema: dict[str, object]
    if child is not None:
        schema = parse_json_schema(
            child.value, context=f"field {field.name!r} ({field.id})"
        )
        if "$defs" in schema:
            path = "#/properties/" + _pointer_token(field.name)
            if field.nullable:
                path += "/anyOf/0"
            if field.item_kind:
                path += "/items"
                if field.item_options and field.item_options.nullable:
                    path += "/anyOf/0"
            _rebase_child_refs(schema, path)
    elif kind is SchemaFieldKind.OBJECT:
        schema = _object_schema(
            field.fields or [], bool(field.additional_properties), {}
        )
    elif kind is SchemaFieldKind.REF:
        schema = {"$ref": f"#/$defs/{_pointer_token(field.ref or '')}"}
    elif kind is SchemaFieldKind.ENUM:
        schema = {"type": "string", "enum": field.enum_values}
    else:
        schema = {"type": kind.value}
        if field.nullable is None and not field.required and not field.item_kind:
            # Preserve the exact type array emitted by saved @1 primitive fields.
            schema["type"] = [kind.value, "null"]

    if field.item_kind:
        if field.item_options:
            schema = _apply_options(schema, field.item_options)
        schema = {"type": "array", "items": schema}
    return _apply_options(schema, field)


def _apply_options(
    schema: dict[str, object], options: SchemaValueOptions
) -> dict[str, object]:
    for keyword, bound in (
        ("minLength", options.min_length),
        ("maxLength", options.max_length),
        ("minimum", options.minimum),
        ("maximum", options.maximum),
        ("minItems", options.min_items),
        ("maxItems", options.max_items),
    ):
        if bound is not None:
            schema[keyword] = bound
    if options.nullable:
        schema = {"anyOf": [schema, {"type": "null"}]}
    _annotations(schema, options.title, options.description)
    return schema


@SCHEMAS.node(
    operator_id="schema.builder",
    version=1,
    title="Schema Builder",
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class JsonSchemaBuilderNode(
    Node[JsonSchemaBuilderConfig, JsonSchemaBuilderInput, JsonSchemaBuilderOutput]
):
    """Describes the fields a later step should fill in."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        config: JsonSchemaBuilderConfig,
        inputs: JsonSchemaBuilderInput,
        /,
    ) -> JsonSchemaBuilderOutput:
        schema_fields = [
            field
            for field in config.fields
            if field.value_kind is SchemaFieldKind.SCHEMA
        ]
        if len(inputs.schemas) != len(schema_fields):
            expected_fields = ", ".join(
                f"{field.name!r} ({field.id})" for field in schema_fields
            )
            raise ValueError(
                "Schema Builder expected "
                f"{len(schema_fields)} connected schema(s) for fields "
                f"[{expected_fields}], got {len(inputs.schemas)}"
            )

        children = {
            field.id: child
            for field, child in zip(schema_fields, inputs.schemas, strict=True)
        }
        schema_definition = _object_schema(
            config.fields,
            config.additional_properties,
            children,
            config.title,
            config.description,
        )
        if config.definitions:
            schema_definition["$defs"] = {
                definition.name: _field_schema(definition)
                for definition in config.definitions
            }
        if config.declare_dialect:
            schema_definition["$schema"] = (
                "https://json-schema.org/draft/2020-12/schema"
            )
        Draft202012Validator.check_schema(schema_definition)
        return JsonSchemaBuilderOutput(
            json_schema=JsonSchemaText(value=canonical_schema_text(schema_definition))
        )


__all__ = [
    "SCHEMAS",
    "JsonSchemaBuilderConfig",
    "JsonSchemaBuilderField",
    "JsonSchemaBuilderInput",
    "JsonSchemaBuilderNode",
    "JsonSchemaBuilderOutput",
    "SchemaFieldKind",
    "SchemaSequenceItemKind",
]
