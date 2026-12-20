"""Add and configure chat Agents on the canvas."""

from typing import Annotated, Any
from uuid import UUID

from fastmcp.exceptions import ToolError
from grafy_core.domain.graph_documents import AgentToolLink, GraphAgent, GraphDocument
from pydantic import Field

from grafy_api.adapters.mcp.context import ToolModel
from grafy_api.adapters.mcp.tools.authoring import point

from grafy_api.adapters.mcp.tools.canvas.editing import edit, free_point


class AgentToolSpec(ToolModel):
    node_id: str
    name: str = Field(description="What the model calls it: lower_snake_case")
    description: str = ""
    filled_ports: list[str] = Field(
        default_factory=list, description="Open inputs the model fills"
    )
    returned_ports: list[str] = Field(
        default_factory=list, description="Outputs returned; empty means all"
    )


async def add_agent(
    project_id: UUID,
    graph_id: str,
    agent_id: str,
    name: Annotated[str, Field(description="Shown on the canvas card")],
    instructions: Annotated[str, Field(max_length=100_000)] = "",
    tools: Annotated[
        list[AgentToolSpec] | None,
        Field(description="Nodes of this Graph the Agent may call"),
    ] = None,
    x: float | None = None,
    y: float | None = None,
) -> dict[str, Any]:
    """Put a chat Agent on the canvas (ADR 0021). It answers in its own
    conversations and calls the given nodes as tools; talk to it with
    `send_agent_message`."""

    def transform(document: GraphDocument) -> GraphDocument:
        agent = GraphAgent(
            id=agent_id,
            name=name,
            instructions=instructions,
            tools=tuple(
                AgentToolLink(
                    id=f"tool-{index + 1:04d}",
                    node_id=spec.node_id,
                    name=spec.name,
                    description=spec.description,
                    filled_ports=tuple(spec.filled_ports),
                    returned_ports=tuple(spec.returned_ports),
                )
                for index, spec in enumerate(tools or [])
            ),
            position=point(x, y) or free_point(document),
        )
        return document.with_topology(agents=(*document.agents, agent))

    return await edit(project_id, graph_id, transform)


async def configure_agent(
    project_id: UUID,
    graph_id: str,
    agent_id: str,
    name: str | None = None,
    instructions: Annotated[str | None, Field(max_length=100_000)] = None,
    tools: Annotated[
        list[AgentToolSpec] | None,
        Field(description="Replaces the Agent's tools when given"),
    ] = None,
) -> dict[str, Any]:
    """Rename an Agent, rewrite its instructions, or replace its tools."""

    def transform(document: GraphDocument) -> GraphDocument:
        agents: list[GraphAgent] = []
        found = False
        for agent in document.agents:
            if agent.id == agent_id:
                found = True
                update: dict[str, Any] = {}
                if name is not None:
                    update["name"] = name
                if instructions is not None:
                    update["instructions"] = instructions
                if tools is not None:
                    update["tools"] = [
                        {
                            "id": f"tool-{index + 1:04d}",
                            **spec.model_dump(),
                        }
                        for index, spec in enumerate(tools)
                    ]
                agent = GraphAgent.model_validate({**agent.model_dump(), **update})
            agents.append(agent)
        if not found:
            raise ToolError(f"No Agent {agent_id!r}; see get_canvas")
        return document.with_topology(agents=tuple(agents))

    return await edit(project_id, graph_id, transform)
