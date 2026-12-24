import json
from typing import cast
from uuid import UUID

import pytest
from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.nodes import NodeExecutionContext, PortShape
from grafy_core.plugins import PluginRegistry
from grafy_core.ports.storage import FileStoragePort
from grafy_core.runtime.artifact_values import ArtifactValues
from grafy_core.runtime.in_memory import InMemoryUnitOfWork
from grafy_core.runtime.materialization import (
    InputMaterializer,
    MaterializationProvenance,
)
from grafy_core.runtime.persistence import ArtifactWriteContext

from grafy_core.contracts.schema import (
    JSON_SCHEMA,
    json_schema_accepts,
    parse_json_schema,
    validate_json_schema_value,
)
from pydantic import ValidationError

from grafy_workbench.schema.plugin import SCHEMAS
from grafy_workbench.schema.values import JsonSchemaText
from grafy_workbench.schema.nodes import (
    JsonSchemaBuilderConfig,
    JsonSchemaBuilderInput,
    JsonSchemaBuilderNode,
    SchemaFieldKind,
    SchemaSequenceItemKind,
)

TEST_WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000000901")


def test_schema_plugin_declares_json_schema_text_and_builder_contract() -> None:
    registry = PluginRegistry()
    registry.install(SCHEMAS)
    registry.freeze()

    assert SCHEMAS.slug == "schema"
    assert SCHEMAS.title == "Schema"
    assert [artifact.key for artifact in SCHEMAS.artifact_types] == [
        ArtifactTypeKey("json.schema", 1),
        ArtifactTypeKey("json.data", 1),
    ]
    assert [registration.key for registration in SCHEMAS.nodes] == [
        ("schema.builder", 1),
        ("schema.import", 1),
    ]

    schemas_input = JsonSchemaBuilderNode.input_contract.ports["schemas"]
    assert schemas_input.accepts == JSON_SCHEMA.key
    assert schemas_input.shape is PortShape.ONE
    assert schemas_input.accepted_shapes == (PortShape.ONE,)
    assert schemas_input.variadic is True
    assert schemas_input.instance_plugs is True
    assert schemas_input.value_types == (JsonSchemaText,)
    assert schemas_input.preserves_ref_container is False
    assert schemas_input.required is False

    schema_output = JsonSchemaBuilderNode.output_contract.ports["json_schema"]
    assert schema_output.produces == JSON_SCHEMA.key
    assert schema_output.shape is PortShape.ONE


def test_schema_builder_config_validates_ordered_field_identity_and_item_kinds() -> (
    None
):
    config = JsonSchemaBuilderConfig.model_validate(
        {
            "fields": [
                {
                    "id": "number",
                    "name": "invoice_number",
                    "kind": "string",
                    "required": True,
                },
                {
                    "id": "lines",
                    "name": "line_items",
                    "kind": "sequence",
                    "item_kind": "schema",
                },
            ]
        }
    )

    assert config.title == ""
    assert config.description == ""
    assert config.additional_properties is False
    assert config.fields[0].kind is SchemaFieldKind.STRING
    assert config.fields[1].item_kind is SchemaSequenceItemKind.SCHEMA

    with pytest.raises(ValidationError, match="field ids must be unique"):
        JsonSchemaBuilderConfig.model_validate(
            {
                "fields": [
                    {"id": "same", "name": "first", "kind": "string"},
                    {"id": "same", "name": "second", "kind": "integer"},
                ]
            }
        )
    with pytest.raises(ValidationError, match="field names must be unique"):
        JsonSchemaBuilderConfig.model_validate(
            {
                "fields": [
                    {"id": "first", "name": "same", "kind": "string"},
                    {"id": "second", "name": "same", "kind": "integer"},
                ]
            }
        )
    with pytest.raises(ValidationError, match="must declare item_kind"):
        JsonSchemaBuilderConfig.model_validate(
            {"fields": [{"id": "lines", "name": "lines", "kind": "sequence"}]}
        )
    with pytest.raises(ValidationError, match="Only sequence"):
        JsonSchemaBuilderConfig.model_validate(
            {
                "fields": [
                    {
                        "id": "number",
                        "name": "number",
                        "kind": "string",
                        "item_kind": "string",
                    }
                ]
            }
        )


@pytest.mark.asyncio
async def test_schema_builder_compiles_inline_fields_to_canonical_object_schema() -> (
    None
):
    output = await JsonSchemaBuilderNode().run(
        NodeExecutionContext(workspace_id=TEST_WORKSPACE_ID, node_id="invoice-schema"),
        JsonSchemaBuilderConfig.model_validate(
            {
                "title": "Invoice",
                "description": "Extracted invoice fields",
                "additional_properties": False,
                "fields": [
                    {
                        "id": "number",
                        "name": "number",
                        "kind": "string",
                        "required": True,
                        "description": "Invoice number",
                    },
                    {
                        "id": "page_count",
                        "name": "page_count",
                        "kind": "integer",
                    },
                    {
                        "id": "confidence",
                        "name": "confidence",
                        "kind": "number",
                        "nullable": True,
                    },
                    {
                        "id": "reviewed",
                        "name": "reviewed",
                        "kind": "boolean",
                    },
                    {
                        "id": "tags",
                        "name": "tags",
                        "kind": "sequence",
                        "item_kind": "string",
                    },
                ],
            }
        ),
        JsonSchemaBuilderInput(),
    )

    assert output.json_schema.value == json.dumps(
        json.loads(output.json_schema.value),
        ensure_ascii=False,
        separators=(",", ":"),
    )
    assert json.loads(output.json_schema.value) == {
        "title": "Invoice",
        "description": "Extracted invoice fields",
        "type": "object",
        "properties": {
            "number": {
                "type": "string",
                "description": "Invoice number",
            },
            "page_count": {"type": "integer"},
            "confidence": {"anyOf": [{"type": "number"}, {"type": "null"}]},
            "reviewed": {"type": "boolean"},
            "tags": {"type": "array", "items": {"type": "string"}},
        },
        "additionalProperties": False,
        "required": ["number"],
    }
    assert list(json.loads(output.json_schema.value)["properties"]) == [
        "number",
        "page_count",
        "confidence",
        "reviewed",
        "tags",
    ]


@pytest.mark.asyncio
async def test_schema_builder_inserts_connected_object_and_sequence_item_schemas() -> (
    None
):
    customer_schema = (
        '{"type":"object","title":"Customer","properties":'
        '{"name":{"type":"string"}},"required":["name"]}'
    )
    line_schema = (
        '{"type":"object","title":"Line","properties":{"quantity":{"type":"integer"}}}'
    )
    config = JsonSchemaBuilderConfig.model_validate(
        {
            "title": "Invoice",
            "fields": [
                {
                    "id": "customer-plug",
                    "name": "customer",
                    "kind": "schema",
                    "required": True,
                },
                {
                    "id": "status",
                    "name": "status",
                    "kind": "string",
                },
                {
                    "id": "line-items-plug",
                    "name": "line_items",
                    "kind": "sequence",
                    "item_kind": "schema",
                    "description": "Invoice lines",
                },
            ],
        }
    )

    output = await JsonSchemaBuilderNode().run(
        NodeExecutionContext(workspace_id=TEST_WORKSPACE_ID, node_id="invoice-schema"),
        config,
        JsonSchemaBuilderInput(
            schemas=[
                JsonSchemaText(value=customer_schema),
                JsonSchemaText(value=line_schema),
            ]
        ),
    )

    schema = json.loads(output.json_schema.value)
    assert schema["properties"] == {
        "customer": json.loads(customer_schema),
        "status": {"type": "string"},
        "line_items": {
            "type": "array",
            "items": json.loads(line_schema),
            "description": "Invoice lines",
        },
    }
    assert schema["required"] == ["customer"]


@pytest.mark.asyncio
async def test_schema_builder_reports_missing_connected_schema_field_ids() -> None:
    config = JsonSchemaBuilderConfig.model_validate(
        {
            "fields": [
                {"id": "customer-plug", "name": "customer", "kind": "schema"},
                {
                    "id": "lines-plug",
                    "name": "lines",
                    "kind": "sequence",
                    "item_kind": "schema",
                },
            ]
        }
    )

    with pytest.raises(ValueError) as exc_info:
        await JsonSchemaBuilderNode().run(
            NodeExecutionContext(workspace_id=TEST_WORKSPACE_ID, node_id="schema"),
            config,
            JsonSchemaBuilderInput(
                schemas=[JsonSchemaText(value='{"type":"object","properties":{}}')]
            ),
        )

    message = str(exc_info.value)
    assert "expected 2 connected schema(s)" in message
    assert "'customer' (customer-plug)" in message
    assert "'lines' (lines-plug)" in message
    assert "got 1" in message


@pytest.mark.parametrize(
    ("schema", "message"),
    [
        ("not JSON", "not valid JSON"),
        ("[]", "must be a JSON object"),
        ('{"type":"array"}', "must declare type='object'"),
        ('{"type":"object","required":"value"}', "Draft 2020-12"),
    ],
)
def test_parse_json_schema_rejects_invalid_object_schema(
    schema: str,
    message: str,
) -> None:
    with pytest.raises(ValueError, match=message):
        parse_json_schema(schema)


def test_validate_json_schema_value_returns_matching_object_with_error_path() -> None:
    schema = (
        '{"type":"object","properties":{"count":{"type":"integer"}},'
        '"required":["count"],"additionalProperties":false}'
    )
    value: dict[str, object] = {"count": 3}

    assert validate_json_schema_value(schema, value) is value
    with pytest.raises(ValueError) as exc_info:
        validate_json_schema_value(schema, {"count": "three"})

    message = str(exc_info.value)
    assert "$.count" in message
    assert "is not of type 'integer'" in message


@pytest.mark.asyncio
async def test_schema_artifact_factories_and_typed_instance_plugs_round_trip() -> None:
    uow = InMemoryUnitOfWork()
    values = ArtifactValues(
        SCHEMAS.artifacts,
        uow=uow,
        storage=cast(FileStoragePort, object()),
        bucket="artifacts",
        storage_backend="local",
    )
    write_context = ArtifactWriteContext(
        node_context=NodeExecutionContext(
            workspace_id=TEST_WORKSPACE_ID,
            node_id="child-schema",
        ),
        provenance=MaterializationProvenance(refs_by_input={}),
    )
    child_schema = '{ "properties": {}, "type": "object" }'
    canonical_child_schema = '{"properties":{},"type":"object"}'
    child_ref = await values.write(
        JSON_SCHEMA.key,
        JsonSchemaText(value=child_schema),
        write_context,
    )

    inputs, provenance = await InputMaterializer(values).materialize(
        JsonSchemaBuilderNode.input_contract,
        {"schemas": [child_ref]},
        TEST_WORKSPACE_ID,
    )

    assert inputs.schemas == [JsonSchemaText(value=canonical_child_schema)]
    assert provenance.refs_for("schemas") == (child_ref,)
    output = await JsonSchemaBuilderNode().run(
        NodeExecutionContext(workspace_id=TEST_WORKSPACE_ID, node_id="parent-schema"),
        JsonSchemaBuilderConfig.model_validate(
            {"fields": [{"id": "child", "name": "child", "kind": "schema"}]}
        ),
        inputs,
    )
    parent_ref = await values.write(
        JSON_SCHEMA.key,
        output.json_schema,
        ArtifactWriteContext(
            node_context=NodeExecutionContext(
                workspace_id=TEST_WORKSPACE_ID,
                node_id="parent-schema",
            ),
            provenance=provenance,
        ),
    )

    assert await values.resolve(parent_ref, TEST_WORKSPACE_ID) == output.json_schema
    async with uow as entered:
        artifact = await entered.artifacts.get(
            TEST_WORKSPACE_ID, parent_ref.artifact_id
        )
    assert artifact is not None
    assert artifact.inline_payload == {"value": output.json_schema.value}
    assert artifact.metadata["provenance"] == {
        "schemas": [
            {
                "artifact_id": str(child_ref.artifact_id),
                "artifact_type": JSON_SCHEMA.key.id,
                "schema_version": JSON_SCHEMA.key.schema_version,
            }
        ]
    }


@pytest.mark.parametrize(
    ("required", "nullable", "missing_ok", "null_ok"),
    [
        (True, True, False, True),
        (True, False, False, False),
        (False, True, True, True),
        (False, False, True, False),
    ],
)
async def test_schema_builder_presence_and_nullability_are_independent(
    required: bool, nullable: bool, missing_ok: bool, null_ok: bool
) -> None:
    config = JsonSchemaBuilderConfig.model_validate(
        {
            "fields": [
                {
                    "id": "status",
                    "name": "status",
                    "kind": "enum",
                    "enum_values": ["open", "closed"],
                    "required": required,
                    "nullable": nullable,
                }
            ]
        }
    )

    output = await JsonSchemaBuilderNode().run(
        NodeExecutionContext(workspace_id=TEST_WORKSPACE_ID),
        config,
        JsonSchemaBuilderInput(),
    )

    schema = parse_json_schema(output.json_schema.value)
    assert json_schema_accepts(schema, {}, root=schema) is missing_ok
    assert json_schema_accepts(schema, {"status": None}, root=schema) is null_ok
    assert json_schema_accepts(schema, {"status": "closed"}, root=schema)
    assert not json_schema_accepts(schema, {"status": "other"}, root=schema)


@pytest.mark.parametrize(
    "settings",
    [
        {"kind": "integer", "min_length": 1},
        {"kind": "number", "minimum": 2, "maximum": 1},
        {"kind": "number", "minimum": "2"},
        {"kind": "number", "maximum": True},
        {"kind": "number", "minimum": float("inf")},
        {"kind": "string", "min_length": 2, "max_length": 1},
        {"kind": "string", "min_length": -1},
        {"kind": "string", "nullable": "false"},
        {"kind": "string", "nullable": None},
        {"kind": "sequence", "item_kind": "string", "max_length": 2},
        {"kind": "sequence", "item_kind": "integer", "max_items": 1.5},
        {"kind": "sequence", "item_kind": "integer", "min_items": 4, "max_items": 3},
        {"kind": "sequence", "item_kind": "boolean", "min_items": False},
        {"kind": "enum", "enum_values": []},
        {"kind": "enum", "enum_values": ["x", "x"]},
        {"kind": "enum", "enum_values": [1]},
        {"kind": "string", "enum_values": ["x"]},
        {"kind": "ref", "ref": "missing"},
        {"kind": "object", "fields": [{"id": "a", "name": "a", "kind": "schema"}]},
        {
            "kind": "object",
            "fields": [
                {"id": "a", "name": "a", "kind": "string"},
                {"id": "b", "name": "a", "kind": "boolean"},
            ],
        },
    ],
)
def test_schema_builder_rejects_invalid_settings(settings: dict[str, object]) -> None:
    field = {"id": "field", "name": "field", **settings}

    with pytest.raises(ValidationError):
        JsonSchemaBuilderConfig.model_validate({"fields": [field]})


async def test_builder_inlines_objects_and_constrains_nullable_arrays() -> None:
    config = JsonSchemaBuilderConfig.model_validate(
        {
            "declare_dialect": True,
            "fields": [
                {
                    "id": "a",
                    "name": "values",
                    "kind": "sequence",
                    "item_kind": "object",
                    "min_items": 1,
                    "max_items": 3,
                    "required": True,
                    "nullable": True,
                    "fields": [
                        {
                            "id": "b",
                            "name": "title",
                            "kind": "string",
                            "required": True,
                            "min_length": 1,
                            "max_length": 10,
                        },
                        {
                            "id": "c",
                            "name": "price",
                            "kind": "number",
                            "nullable": False,
                            "minimum": -1.25,
                            "maximum": 0,
                        },
                        {
                            "id": "d",
                            "name": "part",
                            "kind": "object",
                            "fields": [
                                {
                                    "id": "e",
                                    "name": "key",
                                    "kind": "integer",
                                    "nullable": False,
                                }
                            ],
                        },
                    ],
                }
            ],
        }
    )

    result = await JsonSchemaBuilderNode().run(
        NodeExecutionContext(workspace_id=TEST_WORKSPACE_ID),
        config,
        JsonSchemaBuilderInput(),
    )

    assert json.loads(result.json_schema.value) == {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "type": "object",
        "additionalProperties": False,
        "required": ["values"],
        "properties": {
            "values": {
                "anyOf": [
                    {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 3,
                        "items": {
                            "type": "object",
                            "additionalProperties": False,
                            "required": ["title"],
                            "properties": {
                                "title": {
                                    "type": "string",
                                    "minLength": 1,
                                    "maxLength": 10,
                                },
                                "price": {
                                    "type": "number",
                                    "minimum": -1.25,
                                    "maximum": 0,
                                },
                                "part": {
                                    "type": "object",
                                    "additionalProperties": False,
                                    "properties": {"key": {"type": "integer"}},
                                },
                            },
                        },
                    },
                    {"type": "null"},
                ]
            }
        },
    }


async def test_connected_builder_definitions_stay_local_to_their_child() -> None:
    child = JsonSchemaText(
        value=json.dumps(
            {
                "type": "object",
                "$defs": {"Color": {"type": "string", "enum": ["red"]}},
                "properties": {"color": {"$ref": "#/$defs/Color"}},
            }
        )
    )
    config = JsonSchemaBuilderConfig.model_validate(
        {
            "definitions": [
                {"id": "a", "name": "Color", "kind": "enum", "enum_values": ["blue"]}
            ],
            "fields": [
                {"id": "color", "name": "color", "kind": "ref", "ref": "Color"},
                {
                    "id": "rows",
                    "name": "child/rows",
                    "kind": "sequence",
                    "item_kind": "schema",
                    "nullable": True,
                },
            ],
        }
    )

    output = await JsonSchemaBuilderNode().run(
        NodeExecutionContext(workspace_id=TEST_WORKSPACE_ID),
        config,
        JsonSchemaBuilderInput(schemas=[child]),
    )

    schema = parse_json_schema(output.json_schema.value)
    valid = {"color": "blue", "child/rows": [{"color": "red"}]}
    invalid = {"color": "blue", "child/rows": [{"color": "blue"}]}
    assert json_schema_accepts(schema, valid, root=schema)
    assert not json_schema_accepts(schema, invalid, root=schema)


async def test_builder_keeps_item_bounds_and_nullability_inside_the_list() -> None:
    config = JsonSchemaBuilderConfig.model_validate(
        {
            "fields": [
                {
                    "id": "scores",
                    "name": "scores",
                    "kind": "sequence",
                    "item_kind": "number",
                    "min_items": 1,
                    "item_options": {"maximum": 3.5, "nullable": True},
                }
            ]
        }
    )

    result = await JsonSchemaBuilderNode().run(
        NodeExecutionContext(workspace_id=TEST_WORKSPACE_ID),
        config,
        JsonSchemaBuilderInput(),
    )

    schema = parse_json_schema(result.json_schema.value)
    assert json_schema_accepts(schema, {"scores": [None, 3.5]}, root=schema)
    assert not json_schema_accepts(schema, {"scores": [4]}, root=schema)
    assert not json_schema_accepts(schema, {"scores": None}, root=schema)
    assert not json_schema_accepts(schema, {"scores": []}, root=schema)
