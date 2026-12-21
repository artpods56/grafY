"""Read an answer format without rebuilding its constraints."""

from typing import Annotated, final, override

from pydantic import Field, StrictStr

from grafy_core.artifacts import NodeConfig, NodeInput, NodeOutput
from grafy_core.artifacts.documents import JsonFile
from grafy_core.contracts.artifacts import TEXT_VALUE
from grafy_core.contracts.files import JSON_FILE
from grafy_core.contracts.schema import parse_json_schema
from grafy_core.nodes import (
    MAX_NODE_ERROR_MESSAGE_LENGTH,
    ExclusiveGroup,
    Node,
    NodeExecutionContext,
    UserFacingNodeError,
)
from grafy_core.nodes.config_ui import field_ui
from grafy_core.plugins import NodeCachePolicy
import grafy_workbench.text.nodes as _text_nodes
from grafy_workbench.schema.declaration import SCHEMAS
from grafy_workbench.schema.values import JsonSchemaText, canonical_schema_text

_ = _text_nodes.__name__
SCHEMAS.register_artifact_type_dependency(TEXT_VALUE)
SCHEMAS.register_artifact_type_dependency(JSON_FILE)


class ImportSchemaConfig(NodeConfig):
    schema_text: StrictStr = Field(
        default="",
        title="JSON Schema",
        json_schema_extra=field_ui(widget="textarea"),
        description="Paste a Draft 2020-12 object schema here or connect a file or text.",
    )


class ImportSchemaInput(NodeInput):
    file: Annotated[JsonFile | None, ExclusiveGroup("source")] = Field(
        default=None, title="JSON file"
    )
    text: Annotated[StrictStr | None, ExclusiveGroup("source")] = Field(
        default=None, title="Schema text"
    )


class ImportSchemaOutput(NodeOutput):
    json_schema: JsonSchemaText = Field(title="Answer format")


@SCHEMAS.node(
    operator_id="schema.import",
    version=1,
    title="Import schema",
    cache_policy=NodeCachePolicy.EXACT,
)
@final
class ImportSchemaNode(Node[ImportSchemaConfig, ImportSchemaInput, ImportSchemaOutput]):
    """Validate a JSON Schema from a Library file, connected text or pasted JSON."""

    @override
    async def run(
        self,
        _context: NodeExecutionContext,
        config: ImportSchemaConfig,
        inputs: ImportSchemaInput,
        /,
    ) -> ImportSchemaOutput:
        if inputs.file is not None and inputs.text is not None:
            raise UserFacingNodeError("Connect either a JSON file or text.")
        text = inputs.text if inputs.text is not None else config.schema_text
        try:
            if inputs.file is not None:
                text = (await inputs.file.read(max_bytes=16 * 1024 * 1024)).decode(
                    "utf-8-sig"
                )
            schema = parse_json_schema(text, context="answer format")
            return ImportSchemaOutput(
                json_schema=JsonSchemaText(value=canonical_schema_text(schema))
            )
        except ValueError as exc:
            raise UserFacingNodeError(str(exc)[:MAX_NODE_ERROR_MESSAGE_LENGTH]) from exc
