from uuid import uuid4
import json

import pytest

from grafy_core.artifacts.documents import JsonFile
from grafy_core.nodes import NodeExecutionContext, UserFacingNodeError
from grafy_workbench.schema.import_schema import (
    ImportSchemaConfig,
    ImportSchemaInput,
    ImportSchemaNode,
)


@pytest.mark.parametrize("source", ["paste", "file", "text"])
async def test_schema_round_trip(source: str) -> None:
    schema = {
        "type": "object",
        "$defs": {"place": {"type": "string", "enum": ["Łódź"], "minLength": 1}},
        "properties": {
            "places": {
                "type": "array",
                "maxItems": 2,
                "items": {"anyOf": [{"$ref": "#/$defs/place"}, {"type": "null"}]},
            }
        },
    }
    text = json.dumps(schema, indent=2)
    config = ImportSchemaConfig(schema_text=text if source == "paste" else "")
    inputs = ImportSchemaInput(
        text=text if source == "text" else None,
        file=JsonFile.from_content(
            text.encode(), content_type="application/json", filename="schema.json"
        )
        if source == "file"
        else None,
    )

    result = await ImportSchemaNode().run(
        NodeExecutionContext(workspace_id=uuid4()), config, inputs
    )

    assert result.json_schema.value == json.dumps(
        schema, ensure_ascii=False, separators=(",", ":")
    )


@pytest.mark.parametrize(
    "text", ["{", "[]", '{"type":"object","properties":{"x":{"type":"bogus"}}}']
)
async def test_invalid_schema(text: str) -> None:
    with pytest.raises(UserFacingNodeError, match="JSON Schema"):
        await ImportSchemaNode().run(
            NodeExecutionContext(workspace_id=uuid4()),
            ImportSchemaConfig(schema_text=text),
            ImportSchemaInput(),
        )


async def test_two_connected_sources_are_rejected() -> None:
    text = '{"type":"object"}'
    inputs = ImportSchemaInput(
        text=text,
        file=JsonFile.from_content(
            text.encode(), content_type="application/json", filename="schema.json"
        ),
    )

    with pytest.raises(UserFacingNodeError, match="either a JSON file or text"):
        await ImportSchemaNode().run(
            NodeExecutionContext(workspace_id=uuid4()),
            ImportSchemaConfig(),
            inputs,
        )
