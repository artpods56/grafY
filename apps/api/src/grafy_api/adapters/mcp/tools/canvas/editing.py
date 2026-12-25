"""Validate canvas transforms, commit their commands, and remove selections."""

import json
from collections.abc import Callable, Sequence
from typing import Annotated, Any
from uuid import UUID

from fastmcp.exceptions import ToolError
from grafy_client import (
    GrafyClient,
    NodeCatalog,
    ProjectHead,
    graph_commands,
    place_new_items,
)
from grafy_core.domain.collaboration import InGraphCommand, ProjectCommand
from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphNode,
    GraphPoint,
    GraphPresentationDocument,
)
from grafy_core.contracts.schema import validate_json_schema_value
from pydantic import Field, ValidationError

from grafy_api.adapters.mcp.context import grafy, graph_of

type Transform = Callable[[GraphDocument], GraphDocument]


async def commit(
    client: GrafyClient,
    workspace_id: UUID,
    project_id: UUID,
    graph_id: str,
    head: ProjectHead,
    after: GraphDocument,
    *,
    extra: Sequence[ProjectCommand] = (),
) -> dict[str, Any]:
    before = graph_of(head, graph_id).document
    commands: list[ProjectCommand] = [
        InGraphCommand(graph_id=graph_id, command=command)
        for command in graph_commands(before, after)
    ]
    commands.extend(extra)
    if not commands:
        return {
            "changed": False,
            "collaboration_sequence": head.collaboration_sequence,
        }
    submitted = await client.projects.submit_commands(
        workspace_id, project_id, head=head, commands=commands
    )
    return {
        "changed": True,
        "commands": [
            command.command.kind.value
            if isinstance(command, InGraphCommand)
            else command.kind.value
            for command in commands
        ],
        "collaboration_sequence": submitted.head.collaboration_sequence,
    }


async def edit(
    project_id: UUID,
    graph_id: str,
    transform: Transform,
    *,
    place: Sequence[str] = (),
) -> dict[str, Any]:
    """Read the head, transform one Graph, and submit the difference.

    ``place`` names what ``transform`` adds without a position of its own. It is
    read after the transform, so it may be a list the transform fills.
    """
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        after = validated(transform, graph_of(head, graph_id).document)
        if place:
            catalog = await client.catalog.get(workspace_id)
            after = place_new_items(after, place, catalog, project=head.document)
        return await commit(client, workspace_id, project_id, graph_id, head, after)


def validated(transform: Transform, document: GraphDocument) -> GraphDocument:
    """The transformed Graph, or the broken rules as an error the caller reads."""
    try:
        return transform(document)
    except ValidationError as exc:
        violations = "; ".join(
            error["msg"].removeprefix("Value error, ") for error in exc.errors()
        )
        raise ToolError(f"That edit would leave the Graph invalid: {violations}")


def node_or_raise(document: GraphDocument, node_id: str) -> GraphNode:
    for node in document.nodes:
        if node.id == node_id:
            return node
    raise ToolError(f"No node {node_id!r} in this Graph; see get_canvas")


def replace_node(document: GraphDocument, updated: GraphNode) -> GraphDocument:
    return document.with_topology(
        nodes=tuple(
            updated if node.id == updated.id else node for node in document.nodes
        )
    )


def free_point(document: GraphDocument) -> GraphPoint:
    """Right of everything on the canvas, level with its top.

    Only Agents still use it, and it goes with them (ADR 0041). Anything else
    is placed by ``place_new_items``, which knows the sizes.
    """
    xs = [node.position.x for node in document.nodes] + [
        card.position.x for card in document.presentation.cards
    ]
    ys = [node.position.y for node in document.nodes]
    if not xs:
        return GraphPoint(x=0, y=0)
    return GraphPoint(x=max(xs) + 380.0, y=min(ys) if ys else 0.0)


def validate_config(
    catalog: NodeCatalog, node: GraphNode, config: dict[str, Any]
) -> None:
    if node.kind != "builtin":
        return
    for candidate in catalog.nodes:
        if (
            candidate.operator_id == node.operator_id
            and candidate.operator_version == node.operator_version
        ):
            try:
                validate_json_schema_value(
                    json.dumps(candidate.config_schema, ensure_ascii=False), config
                )
            except ValueError as exc:
                raise ToolError(
                    f"Invalid configuration for {node.operator_id}@"
                    f"{node.operator_version}: {exc}"
                ) from exc
            return


async def remove_items(
    project_id: UUID,
    graph_id: str,
    ids: Annotated[
        list[str],
        Field(
            min_length=1,
            description=(
                "Ids from get_canvas: nodes, connections, placed artifacts, cards, "
                "card bindings, annotations, Agents"
            ),
        ),
    ],
) -> dict[str, Any]:
    """Delete a selection from the canvas, the Delete key. A removed node takes
    its wires, placed artifacts and the cards' links to it along; a removed card
    takes its bindings. A checkpoint restore brings anything back."""
    wanted = set(ids)

    def transform(document: GraphDocument) -> GraphDocument:
        presentation = document.presentation
        known = (
            {node.id for node in document.nodes}
            | {edge.id for edge in document.edges}
            | {origin.id for origin in document.origins}
            | {card.id for card in presentation.cards}
            | {binding.id for binding in presentation.bindings}
            | {annotation.id for annotation in presentation.annotations}
            | {agent.id for agent in document.agents}
        )
        unknown = sorted(wanted - known)
        if unknown:
            raise ToolError(f"Nothing to remove with id {', '.join(unknown)}")
        nodes = {node.id for node in document.nodes} & wanted
        removed_cards = {card.id for card in presentation.cards} & wanted
        # A saved view loses the panes pointing at what was deleted, and goes
        # once no pane survives it.
        surviving_views = (
            presentation.prune_for_removed_nodes(nodes)
            .prune_for_removed_cards(removed_cards)
            .views
        )
        return document.with_topology(
            nodes=tuple(node for node in document.nodes if node.id not in wanted),
            edges=tuple(
                edge
                for edge in document.edges
                if edge.id not in wanted
                and edge.from_node not in nodes
                and edge.to_node not in nodes
            ),
            origins=tuple(
                origin
                for origin in document.origins
                if origin.id not in wanted and origin.to_node not in nodes
            ),
            agents=tuple(
                agent.without_nodes(nodes)
                for agent in document.agents
                if agent.id not in wanted
            ),
            presentation=GraphPresentationDocument(
                cards=tuple(
                    card for card in presentation.cards if card.id not in removed_cards
                ),
                links=tuple(
                    link
                    for link in presentation.links
                    if link.source_node_id not in nodes
                    and link.target_card_id not in removed_cards
                ),
                bindings=tuple(
                    binding
                    for binding in presentation.bindings
                    if binding.id not in wanted
                    and binding.source_card_id not in removed_cards
                    and binding.target_card_id not in removed_cards
                ),
                annotations=tuple(
                    annotation
                    for annotation in presentation.annotations
                    if annotation.id not in wanted
                ),
                views=surviving_views,
            ),
        )

    return await edit(project_id, graph_id, transform)
