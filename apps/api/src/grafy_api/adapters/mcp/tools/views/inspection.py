"""List, describe, and resolve Named views and their live targets."""

from dataclasses import dataclass
from typing import Any
from uuid import UUID

from fastmcp.exceptions import ToolError
from grafy_client import NodeCatalog, callability_issues, graph_interface
from grafy_client.graph_ports import resolve_catalog_ports
from grafy_core.domain.graph_documents import (
    CanvasNode,
    ProjectView,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSourceLiveTool,
)
from grafy_core.kernel.project import CanvasDocument

from grafy_api.adapters.mcp.context import grafy, type_label

from grafy_api.adapters.mcp.tools.views.layout import (
    coordinator_json,
    render_view,
    view_version,
)


@dataclass(frozen=True, slots=True)
class ToolTarget:
    """What a live-tool pane computes: one node, or a whole Graph as one step."""

    graph_id: str | None
    node_id: str | None


def resolve_target(source: GraphPresentationViewPaneSourceLiveTool) -> ToolTarget:
    """A node id says everything, whatever Graph the pane also names."""
    if source.node_id is not None:
        return ToolTarget(None, source.node_id)
    return ToolTarget(source.graph_id, None)


def _catalog_outputs(
    catalog: NodeCatalog, instance: CanvasNode
) -> tuple[list[str], bool, list[str], list[str]] | None:
    for node in catalog.nodes:
        if (node.operator_id, node.operator_version) == (
            instance.operator_id,
            instance.operator_version,
        ):
            ports = resolve_catalog_ports(instance, node)
            return (
                [port.name for port in ports.outputs],
                node.has_http_egress,
                [f"{port.name}{'' if port.required else '?'}" for port in ports.inputs],
                [port.config_field or port.name for port in node.config_input_ports],
            )
    return None


def _describe_target(
    canvas: CanvasDocument,
    source: GraphPresentationViewPaneSourceLiveTool,
    catalog: NodeCatalog,
) -> tuple[dict[str, Any], list[str]]:
    """How to call a binding, and what is wrong with it now."""
    target = resolve_target(source)
    problems: list[str] = []
    described: dict[str, Any] = {
        "scope": "graph" if target.node_id is None else "node",
        "graph_id": target.graph_id,
        "node_id": target.node_id,
        "has_http_egress": None,
    }
    if target.graph_id is not None:
        graph = next(
            (item for item in canvas.graphs if item.id == target.graph_id), None
        )
        if graph is None:
            problems.append(f"Graph {target.graph_id!r} is not on this canvas")
            return described, problems
        problems += [
            f"Graph {graph.id!r} cannot run as one step: {issue.reason} "
            f"(node {issue.node_id!r})"
            for issue in callability_issues(canvas, graph.id, catalog)
        ]
        interface = graph_interface(canvas, graph.id, catalog)
        inputs: list[str] = []
        for port in interface.inputs:
            contract = port.contract
            # A call supplies artifacts only; an engine socket takes no argument.
            if contract.kind == "service":
                continue
            optional = "" if contract.required else "?"
            artifact_type = contract.artifact_type
            label = "any" if artifact_type is None else type_label(artifact_type)
            inputs.append(f"{port.name}{optional}: {label}")
        described["inputs"] = inputs
        outputs = [
            port.name for port in interface.outputs if port.contract.kind == "artifact"
        ]
        described["outputs"] = outputs
        if not outputs:
            problems.append(f"Graph {graph.id!r} publishes no output")
        if source.output_port is not None and source.output_port not in outputs:
            problems.append(
                f"Graph {graph.id!r} has no output {source.output_port!r}; "
                f"its outputs are {outputs}"
            )
        return described, problems
    node = next((item for item in canvas.nodes if item.id == target.node_id), None)
    if node is None:
        problems.append(f"The canvas has no node {target.node_id!r}")
        return described, problems
    listed = _catalog_outputs(catalog, node)
    if listed is None:
        return described, problems
    outputs, egress, inputs, config_inputs = listed
    described.update(
        operator=f"{node.operator_id}@{node.operator_version}",
        inputs=inputs,
        config_inputs=config_inputs,
        outputs=outputs,
        has_http_egress=egress,
    )
    if source.output_port is not None and source.output_port not in outputs:
        problems.append(
            f"Node {node.id!r} has no output {source.output_port!r}; "
            f"its outputs are {outputs}"
        )
    return described, problems


def _pane_problems(
    canvas: CanvasDocument,
    pane: GraphPresentationViewPane,
    catalog: NodeCatalog,
) -> list[str]:
    """What does not resolve for a pane against the live Project, as readable lines."""
    source = pane.source
    nodes = {node.id: node for node in canvas.nodes}
    label = f"pane {pane.id}"
    if source.kind == "live-tool":
        _, problems = _describe_target(canvas, source, catalog)
        return [f"{label}: {problem}" for problem in problems]
    if (
        source.kind == "output"
        or source.kind == "node"
        or source.kind == "decision-queue"
    ):
        node = nodes.get(source.node_id)
        if node is None:
            return [f"{label}: no node {source.node_id!r} on this canvas"]
        if source.kind == "output":
            listed = _catalog_outputs(catalog, node)
            if listed is not None and source.port not in listed[0]:
                return [
                    f"{label}: node {node.id!r} has no output {source.port!r}; "
                    f"its outputs are {listed[0]}"
                ]
    if source.kind == "card":
        cards = {card.id for card in canvas.cards}
        if source.card_id not in cards:
            return [f"{label}: no card {source.card_id!r} on this canvas"]
    return []


def view_problems(
    canvas: CanvasDocument,
    view: ProjectView,
    catalog: NodeCatalog,
) -> list[str]:
    problems: list[str] = []
    if view.coordinator_node_id is not None and view.coordinator_node_id not in {
        node.id for node in canvas.nodes
    }:
        problems.append(f"coordinator: no node {view.coordinator_node_id!r}")
    for pane in view.panes:
        problems.extend(_pane_problems(canvas, pane, catalog))
    return problems


def view_or_raise(canvas: CanvasDocument, view_id: str) -> ProjectView:
    for view in canvas.views:
        if view.id == view_id:
            return view
    known = ", ".join(repr(view.id) for view in canvas.views)
    raise ToolError(
        f"The canvas has no view {view_id!r}; "
        f"its views are {known or 'none'} (list_views)"
    )


def pane_or_raise(view: ProjectView, pane_id: str) -> GraphPresentationViewPane:
    for pane in view.panes:
        if pane.id == pane_id:
            return pane
    raise ToolError(
        f"View {view.id!r} has no pane {pane_id!r}; its panes are "
        f"{[pane.id for pane in view.panes]}"
    )


async def list_views(project_id: UUID) -> dict[str, Any]:
    """The Named views saved in a Project: id, title, version, panes, bound tools.

    Pass a view's `version` back as `expected_version` to replace, revise or delete
    it. describe_view shows the full layout and each bound tool's inputs."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
    return {
        "collaboration_sequence": head.collaboration_sequence,
        "views": [
            {
                "id": view.id,
                "version": view_version(view),
                "title": view.title,
                "panes": [pane.id for pane in view.panes],
                "live_tools": [
                    pane.id for pane in view.panes if pane.source.kind == "live-tool"
                ],
                "coordinator": coordinator_json(view),
            }
            for view in head.document.views
        ],
    }


async def describe_view(project_id: UUID, view_id: str) -> dict[str, Any]:
    """Pass the returned `view` to save_view with `expected_version=version`.
    `tools` maps each live pane id to inputs, outputs and binding problems.
    `has_http_egress` describes the direct operator only. A null value means
    unknown. Graphs and providers may contact a network service."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        catalog = await client.catalog.get(workspace_id)
    view = view_or_raise(head.document, view_id)
    rendered = render_view(view)
    tools: dict[str, Any] = {}
    for pane in view.panes:
        if pane.source.kind == "live-tool":
            target, problems = _describe_target(head.document, pane.source, catalog)
            tools[pane.id] = {**target, "problems": problems}
    return {
        "collaboration_sequence": head.collaboration_sequence,
        "version": rendered.pop("version"),
        "view": rendered,
        "tools": tools,
    }
