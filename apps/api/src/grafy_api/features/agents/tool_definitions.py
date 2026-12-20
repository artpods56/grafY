"""Describe available tools, validate port bindings and expose model schemas."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Literal, Protocol
from uuid import UUID

from grafy_core.contracts.artifacts import (
    HTML_PAGE_SOURCE_NAME,
    MAX_HTML_PAGE_SOURCES,
)
from grafy_core.artifacts import (
    ArtifactObject,
    ArtifactRef,
    ArtifactRefSequence,
    ArtifactTypeKey,
)
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.graph_documents import (
    AgentToolLink,
    GraphNode,
    GraphOrigin,
)
from pydantic import JsonValue

from grafy_api.features.runs.contracts import (
    ToolCallResult,
)

type JsonType = Literal["string", "integer"]

CREATE_ARTIFACT_TOOL = "create_artifact"
CREATE_ARTIFACT_DESCRIPTION = (
    "Save something you wrote as an artifact the person can drag from this conversation "
    "onto the canvas. Do not repeat that content in your reply. To render artifacts, "
    "pass content as an HTML document with Mustache placeholders and sources, and never "
    "retype their values. sources maps a name you choose to an artifact id. Each source "
    "is available under its name: {{name.field}}, {{#name}}...{{/name}} for a list or a "
    "condition, and {{.}} for the current item. A text source is a string. A table "
    "source is a list of its first 100 rows, as objects keyed by column id. You may "
    "name only artifacts "
    "connected to you or returned by a tool in this conversation. With no sources, "
    "content is saved as text: a complete HTML document is rendered as a page, and "
    "Markdown can be read as Markdown. No scripts run and nothing loads from the "
    "network, so keep CSS in a style element and embed any image as a data: URL."
)
CREATE_ARTIFACT_SCHEMA: dict[str, JsonValue] = {
    "type": "object",
    "properties": {
        "content": {
            "type": "string",
            "description": (
                "The whole text to save, or an HTML document with Mustache "
                "placeholders when sources is set."
            ),
        },
        "sources": {
            "type": "object",
            "description": (
                "Names for artifacts this page reads. Each name is an identifier "
                "and maps to an artifact id. At most 16. Omit it to save text."
            ),
            "additionalProperties": {"type": "string"},
            "propertyNames": {"pattern": HTML_PAGE_SOURCE_NAME.pattern},
            "maxProperties": MAX_HTML_PAGE_SOURCES,
        },
    },
    "required": ["content"],
    "additionalProperties": False,
}
MAX_CREATED_ARTIFACT_CHARS = 200_000
"""Stays well inside what a card reads, so a created page is always read whole."""


@dataclass(frozen=True, slots=True)
class PortFacts:
    """What the toolbox needs to know of one port of a node's contract."""

    name: str
    artifact_type: ArtifactTypeKey | None
    required: bool = True
    title: str | None = None
    description: str | None = None


class NodePorts(Protocol):
    """The ports of a node's operator, or ``None`` when this build does not know it."""

    def input_ports(self, node: GraphNode) -> Sequence[PortFacts] | None: ...

    def output_ports(self, node: GraphNode) -> Sequence[PortFacts] | None: ...

    def title(self, node: GraphNode) -> str: ...


class ArgumentArtifacts(Protocol):
    """Where a model-written value becomes an artifact, addressed by its content."""

    def json_type(self, key: ArtifactTypeKey) -> JsonType | None:
        """The JSON type a model writes for this artifact type, or ``None`` if none."""
        ...

    async def ref_for(
        self,
        *,
        workspace_id: UUID,
        key: ArtifactTypeKey,
        value: str | int,
    ) -> ArtifactRef:
        """The artifact holding ``value``: the same one every time for equal content."""
        ...

    async def page_for(
        self,
        *,
        workspace_id: UUID,
        html: str,
        sources: Mapping[str, ArtifactRef],
    ) -> ArtifactRef:
        """The page holding this template and these sources.

        Equal HTML and equal sources are the same artifact. The sources are the
        stored refs, so the type and version are the database's.
        """
        ...

    async def get_artifact(
        self, *, workspace_id: UUID, artifact_id: UUID
    ) -> ArtifactObject | None:
        """The artifact this Workspace holds, or ``None`` when it has none."""
        ...


class ToolComputation(Protocol):
    """``RunService.call_tool``, with the Project already chosen."""

    async def __call__(
        self,
        *,
        graph_id: str,
        node_id: str,
        arguments: Sequence[GraphOrigin],
    ) -> ToolCallResult: ...


class ModelViews(Protocol):
    """How outputs read to a model: text for text, a preview for a table, and so on."""

    async def render(
        self,
        *,
        outputs: Mapping[str, ArtifactOutputValue],
    ) -> str: ...


@dataclass(frozen=True, slots=True)
class ToolParameter:
    port: str
    artifact_type: ArtifactTypeKey
    json_type: JsonType
    required: bool
    description: str


@dataclass(frozen=True, slots=True)
class PreparedTool:
    """One tool link resolved against the document: ready to show and ready to call."""

    link: AgentToolLink
    node: GraphNode
    parameters: tuple[ToolParameter, ...]
    description: str

    @property
    def json_schema(self) -> dict[str, JsonValue]:
        properties: dict[str, JsonValue] = {
            parameter.port: {
                "type": parameter.json_type,
                "description": parameter.description,
            }
            for parameter in self.parameters
        }
        return {
            "type": "object",
            "properties": properties,
            "required": [p.port for p in self.parameters if p.required],
            "additionalProperties": False,
        }


@dataclass(frozen=True, slots=True)
class UnavailableTool:
    """A link the toolbox could not offer, and the reason a person can act on."""

    tool_id: str
    name: str
    reason: str


def prepare_tool(
    link: AgentToolLink,
    node: GraphNode | None,
    node_ports: NodePorts,
    artifacts: ArgumentArtifacts,
) -> PreparedTool | str:
    """The tool a link makes, or the reason it makes none."""
    if node is None:
        return "its node is no longer on this Graph"
    inputs = node_ports.input_ports(node)
    outputs = node_ports.output_ports(node)
    if inputs is None or outputs is None:
        return "this deployment does not have the node's operator"
    by_name = {port.name: port for port in inputs}
    parameters: list[ToolParameter] = []
    for name in link.filled_ports:
        port = by_name.get(name)
        if port is None:
            return f"the node has no input {name!r}"
        json_type = (
            None
            if port.artifact_type is None
            else artifacts.json_type(port.artifact_type)
        )
        if port.artifact_type is None or json_type is None:
            return f"input {name!r} takes something a model cannot write in a call"
        parameters.append(
            ToolParameter(
                port=name,
                artifact_type=port.artifact_type,
                json_type=json_type,
                required=port.required,
                description=port.description or port.title or name,
            )
        )
    output_names = {port.name for port in outputs}
    missing = [name for name in link.returned_ports if name not in output_names]
    if missing:
        return f"the node has no output {missing[0]!r}"
    description = link.description or node_ports.title(node)
    return PreparedTool(
        link=link, node=node, parameters=tuple(parameters), description=description
    )


def output_artifact_refs(value: ArtifactOutputValue) -> tuple[ArtifactRef, ...]:
    """The artifacts one output names. A sequence contributes each item."""

    if isinstance(value, ArtifactRefSequence):
        return tuple(value.item_refs)
    return (value,)


def json_media_type(content_type: str) -> bool:
    media = content_type.split(";", 1)[0].strip().lower()
    return media == "application/json" or media.endswith("+json")
