"""Named views: author a saved split layout, bind live tools, and call them.

A Named view is shared presentation in ``GraphPresentationDocument.views`` (ADR
0030, 0032). It adds no edge, caller or fingerprint input, so these tools never
touch the Graph itself, and a live call (``call_view_tool``) records no Run and
moves no instance pointer.

Every write replaces the Graph's presentation at the head sequence it was read at
(``replace_presentation`` is accepted only at the exact sequence), so a write
cannot overwrite an edit it did not see. The new presentation is the head's own
presentation with only ``views`` changed, so cards, links, bindings and
annotations survive untouched. Replacing or removing a view also needs the
``version`` the caller last read; a different version is a conflict to re-read,
not something to overwrite. An edit elsewhere in the Graph that moves the head
under a write is retried against the new head, and the version is checked again.
"""

import hashlib
import json
import math
from collections.abc import Callable
from dataclasses import dataclass
from typing import Annotated, Any, Final, Literal, Self
from uuid import UUID, uuid4

from fastmcp.exceptions import ToolError
from grafy_client import (
    CandidatePatch,
    CandidateRow,
    GrafyClientError,
    InlineToolArgument,
    NodeCatalog,
    PaneCandidates,
    ProjectHead,
    TableCell,
    TablePage,
    ToolCallArgument,
)
from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence
from grafy_core.domain.collaboration import InGraphCommand, ReplacePresentationCommand
from grafy_core.domain.graph_documents import (
    GRAPH_PRESENTATION_VIEW_MAX_PANES,
    GraphIdentifier,
    GraphPresentationDocument,
    GraphPresentationView,
    GraphPresentationViewColumnId,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSource,
    GraphPresentationViewPaneSourceLiveTool,
    GraphPresentationViewSplitBranch,
    GraphPresentationViewSplitLeaf,
    GraphPresentationViewSplitNode,
    GraphPresentationViewSyncMode,
)
from grafy_core.kernel.project import GraphDefinition
from mcp.types import ToolAnnotations
from pydantic import Field, ValidationError, model_validator

from grafy_api.adapters.mcp.context import (
    DESTRUCTIVE,
    EDIT,
    READ,
    ToolModel,
    dump,
    grafy,
    graph_of,
    tool,
    type_label,
)
from grafy_api.adapters.mcp.tools.authoring import (
    ArtifactSpec,
    artifact_value,
    needs_library_hashes,
)

_WRITE_ATTEMPTS: Final = 4
_TABLE_DATA: Final = "table.data"
_HEAD_MOVED_STATUS: Final = 409

CALL: Final = ToolAnnotations(
    read_only_hint=False,
    destructive_hint=False,
    # A provider behind the tool can reach a network service.
    open_world_hint=True,
)
"""Computes on temporary arguments; the Project is not edited."""

type Axis = Literal["row", "col"]


# --- the specs an agent writes -----------------------------------------------


class Split(ToolModel):
    """Two layouts side by side (`row`) or one above the other (`col`)."""

    axis: Axis = Field(description="'row': first | second; 'col': first above second")
    first: "Layout"
    second: "Layout"
    ratio: float = Field(
        default=0.5, ge=0.2, le=0.8, description="Share of the space `first` takes"
    )
    id: GraphIdentifier | None = Field(
        default=None, description="Keep a split's id when revising; omit to generate"
    )


type Layout = str | Split
"""A pane id places that pane; a Split places two layouts."""

Split.model_rebuild()


class CoordinatorSpec(ToolModel):
    """The step whose selection the view's panes follow."""

    kind: Literal["sequence-review", "decision-queue"]
    node_id: GraphIdentifier
    port: GraphIdentifier | None = Field(
        default=None, description="sequence-review only: the sequence output port"
    )


class ViewSpec(ToolModel):
    """A whole view. Panes are placed by `layout`; omit it for equal columns."""

    title: str = Field(min_length=1, max_length=120)
    panes: list[GraphPresentationViewPane] = Field(
        min_length=1, max_length=GRAPH_PRESENTATION_VIEW_MAX_PANES
    )
    layout: Layout | None = None
    coordinator: CoordinatorSpec | None = None
    id: str | None = Field(
        default=None,
        description="'view-...'. Omit to create a new view; name an existing one "
        "to replace it (then expected_version is required)",
    )


class LiveToolPatch(ToolModel):
    """Fields of a live-tool binding to change. Send null to clear one; leave out
    what stays. `paused` cannot be null."""

    graph_id: GraphIdentifier | None = None
    node_id: GraphIdentifier | None = None
    target_map_pane_ids: list[GraphIdentifier] | None = Field(
        default=None, description="Map panes that get overlays; [] means results only"
    )
    paused: bool = False
    query_name_column: GraphPresentationViewColumnId | None = None
    query_lon_column: GraphPresentationViewColumnId | None = None
    query_lat_column: GraphPresentationViewColumnId | None = None
    output_port: GraphIdentifier | None = None
    output_id_column: GraphPresentationViewColumnId | None = None
    output_label_column: GraphPresentationViewColumnId | None = None
    output_lon_column: GraphPresentationViewColumnId | None = None
    output_lat_column: GraphPresentationViewColumnId | None = None


class AddPane(ToolModel):
    """Split `beside` in two and put the new pane next to it."""

    op: Literal["add_pane"]
    pane: GraphPresentationViewPane
    beside: GraphIdentifier = Field(description="Id of the pane to split")
    axis: Axis = "row"
    place: Literal["after", "before"] = "after"
    ratio: float = Field(default=0.5, ge=0.2, le=0.8)


class UpdatePane(ToolModel):
    """Change one pane. Only the fields you send change; null clears `mode`,
    `sync_mode` or `visible_columns`."""

    op: Literal["update_pane"]
    pane_id: GraphIdentifier
    source: GraphPresentationViewPaneSource | None = Field(
        default=None, description="Replace what the pane shows"
    )
    mode: str | None = None
    sync_mode: GraphPresentationViewSyncMode | None = None
    visible_columns: list[GraphPresentationViewColumnId] | None = None
    tool: LiveToolPatch | None = Field(
        default=None, description="Patch a live-tool pane's binding"
    )

    @model_validator(mode="after")
    def validate_source_not_null(self) -> Self:
        if "source" in self.model_fields_set and self.source is None:
            raise ValueError("A pane's source cannot be cleared; remove the pane")
        return self


class RemovePane(ToolModel):
    """Drop a pane; its split collapses. A view's last pane goes with delete_view."""

    op: Literal["remove_pane"]
    pane_id: GraphIdentifier


class SetLayout(ToolModel):
    """Re-place every existing pane."""

    op: Literal["set_layout"]
    layout: Layout


class SetSplit(ToolModel):
    """Resize or turn one split."""

    op: Literal["set_split"]
    split_id: GraphIdentifier
    axis: Axis | None = None
    ratio: float | None = Field(default=None, ge=0.2, le=0.8)


class SetCoordinator(ToolModel):
    """Name the coordinating step, or send null for none."""

    op: Literal["set_coordinator"]
    coordinator: CoordinatorSpec | None


class SetTitle(ToolModel):
    op: Literal["set_title"]
    title: str = Field(min_length=1, max_length=120)


type Revision = Annotated[
    AddPane
    | UpdatePane
    | RemovePane
    | SetLayout
    | SetSplit
    | SetCoordinator
    | SetTitle,
    Field(discriminator="op"),
]


class InlineValue(ToolModel):
    """One typed JSON value, for example a place name to look up."""

    artifact_type: str = Field(description="Bare type id, for example 'scalar.text'")
    schema_version: int = Field(default=1, ge=1)
    payload: dict[str, Any]


class CallArgument(ToolModel):
    """One input of the bound tool. Send exactly one of artifact, sequence, inline."""

    port: GraphIdentifier = Field(
        description="A node's input port, or a Graph's public input name"
    )
    plug: GraphIdentifier | None = None
    artifact: ArtifactSpec | None = None
    sequence: list[ArtifactSpec] | None = Field(default=None, min_length=1)
    inline: InlineValue | None = None

    @model_validator(mode="after")
    def validate_one_source(self) -> Self:
        given = [self.artifact, self.sequence, self.inline]
        if sum(value is not None for value in given) != 1:
            raise ValueError("Send exactly one of artifact, sequence or inline")
        return self


# --- layout and versions -----------------------------------------------------


def view_version(view: GraphPresentationView) -> str:
    """A short digest of the whole view; any change to it changes the version."""
    canonical = json.dumps(
        view.model_dump(mode="json"), sort_keys=True, separators=(",", ":")
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:16]


def _split_ids(layout: Layout) -> list[str]:
    if isinstance(layout, str):
        return []
    own = [] if layout.id is None else [layout.id]
    return [*own, *_split_ids(layout.first), *_split_ids(layout.second)]


def _build_root(layout: Layout, reserved: set[str]) -> GraphPresentationViewSplitNode:
    """The stored split tree; split ids the caller did not name are generated."""
    taken = {*reserved, *_split_ids(layout)}
    counter = 0

    def fresh() -> str:
        nonlocal counter
        while True:
            counter += 1
            if f"split-{counter}" not in taken:
                taken.add(f"split-{counter}")
                return f"split-{counter}"

    def build(node: Layout) -> GraphPresentationViewSplitNode:
        if isinstance(node, str):
            return GraphPresentationViewSplitLeaf(pane_id=node)
        return GraphPresentationViewSplitBranch(
            id=node.id or fresh(),
            axis=node.axis,
            ratio=node.ratio,
            first=build(node.first),
            second=build(node.second),
        )

    return build(layout)


def _balanced(pane_ids: list[str]) -> Layout:
    if len(pane_ids) == 1:
        return pane_ids[0]
    half = len(pane_ids) // 2
    return Split(
        axis="row",
        ratio=min(0.8, max(0.2, half / len(pane_ids))),
        first=_balanced(pane_ids[:half]),
        second=_balanced(pane_ids[half:]),
    )


def _layout_json(node: GraphPresentationViewSplitNode) -> Any:
    if node.kind == "leaf":
        return node.pane_id
    return {
        "id": node.id,
        "axis": node.axis,
        "ratio": node.ratio,
        "first": _layout_json(node.first),
        "second": _layout_json(node.second),
    }


def _validation_message(exc: ValidationError) -> str:
    return "; ".join(
        error["msg"].removeprefix("Value error, ") for error in exc.errors()
    )


def _make_view(
    view_id: str,
    spec: ViewSpec,
) -> GraphPresentationView:
    pane_ids = [pane.id for pane in spec.panes]
    layout = spec.layout if spec.layout is not None else _balanced(pane_ids)
    coordinator = spec.coordinator
    try:
        return GraphPresentationView(
            id=view_id,
            title=spec.title,
            root=_build_root(layout, set(pane_ids)),
            panes=tuple(spec.panes),
            coordinator_kind="none" if coordinator is None else coordinator.kind,
            coordinator_node_id=None if coordinator is None else coordinator.node_id,
            coordinator_port=None if coordinator is None else coordinator.port,
        )
    except ValidationError as exc:
        raise ToolError(f"That view is invalid: {_validation_message(exc)}") from exc


def _revalidated(view: GraphPresentationView, **changes: Any) -> GraphPresentationView:
    """The view with the changes, run through the model's own validation."""
    fields = {**{name: getattr(view, name) for name in type(view).model_fields}}
    fields.update(changes)
    try:
        return GraphPresentationView(**fields)
    except ValidationError as exc:
        raise ToolError(
            f"That revision leaves view {view.id} invalid: {_validation_message(exc)}"
        ) from exc


# --- reading -----------------------------------------------------------------


def _coordinator_json(view: GraphPresentationView) -> dict[str, Any] | None:
    if view.coordinator_kind == "none":
        return None
    return {
        "kind": view.coordinator_kind,
        "node_id": view.coordinator_node_id,
        **({} if view.coordinator_port is None else {"port": view.coordinator_port}),
    }


def render_view(view: GraphPresentationView) -> dict[str, Any]:
    """A view in the shape save_view accepts back, plus its version."""
    return {
        "id": view.id,
        "version": view_version(view),
        "title": view.title,
        "layout": _layout_json(view.root),
        "panes": [pane.model_dump(mode="json") for pane in view.panes],
        "coordinator": _coordinator_json(view),
    }


@dataclass(frozen=True, slots=True)
class ToolTarget:
    """What a live-tool pane computes: one node of some Graph, or a Graph's interface."""

    graph_id: str
    node_id: str | None
    sibling: bool


def resolve_target(
    hosting_graph_id: str, source: GraphPresentationViewPaneSourceLiveTool
) -> ToolTarget:
    if source.graph_id is None:
        assert source.node_id is not None
        return ToolTarget(hosting_graph_id, source.node_id, sibling=False)
    return ToolTarget(
        source.graph_id,
        source.node_id,
        sibling=source.graph_id != hosting_graph_id,
    )


def _catalog_outputs(
    catalog: NodeCatalog, operator_id: str, operator_version: int
) -> tuple[list[str], bool, list[str], list[str]] | None:
    for node in catalog.nodes:
        if (node.operator_id, node.operator_version) == (
            operator_id,
            operator_version,
        ):
            return (
                [port.name for port in node.outputs],
                node.has_http_egress,
                [f"{port.name}{'' if port.required else '?'}" for port in node.inputs],
                [port.config_field or port.name for port in node.config_input_ports],
            )
    return None


def _describe_target(
    head: ProjectHead,
    hosting_graph_id: str,
    source: GraphPresentationViewPaneSourceLiveTool,
    catalog: NodeCatalog,
) -> tuple[dict[str, Any], list[str]]:
    """How to call a binding, and what is wrong with it now."""
    target = resolve_target(hosting_graph_id, source)
    problems: list[str] = []
    graph = next(
        (item for item in head.document.graphs if item.id == target.graph_id), None
    )
    described: dict[str, Any] = {
        "scope": "sibling" if target.sibling else "local",
        "graph_id": target.graph_id,
        "node_id": target.node_id,
        "has_http_egress": None,
    }
    if graph is None:
        problems.append(f"Graph {target.graph_id!r} is not in this Project")
        return described, problems
    if target.node_id is None:
        if not target.sibling:
            problems.append(
                "A live tool cannot call its own Graph's interface; bind a node or "
                "a sibling Graph"
            )
        interface = graph.interface
        described["inputs"] = [
            f"{port.name}{'' if port.required else '?'}: "
            f"{'any' if port.artifact_type is None else type_label(port.artifact_type)}"
            for port in interface.inputs
        ]
        outputs = [port.name for port in interface.outputs]
        described["outputs"] = outputs
        if not outputs:
            problems.append(f"Graph {graph.id!r} publishes no output")
        if source.output_port is not None and source.output_port not in outputs:
            problems.append(
                f"Graph {graph.id!r} has no output {source.output_port!r}; "
                f"its outputs are {outputs}"
            )
        return described, problems
    node = next(
        (item for item in graph.document.nodes if item.id == target.node_id), None
    )
    if node is None:
        problems.append(f"Graph {graph.id!r} has no node {target.node_id!r}")
        return described, problems
    listed = _catalog_outputs(catalog, node.operator_id, node.operator_version)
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
    head: ProjectHead,
    graph_id: str,
    pane: GraphPresentationViewPane,
    catalog: NodeCatalog,
) -> list[str]:
    """What does not resolve for a pane against the live Project, as readable lines."""
    source = pane.source
    document = graph_of(head, graph_id).document
    nodes = {node.id: node for node in document.nodes}
    label = f"pane {pane.id}"
    if source.kind == "live-tool":
        _, problems = _describe_target(head, graph_id, source, catalog)
        return [f"{label}: {problem}" for problem in problems]
    if (
        source.kind == "output"
        or source.kind == "node"
        or source.kind == "decision-queue"
    ):
        node = nodes.get(source.node_id)
        if node is None:
            return [f"{label}: no node {source.node_id!r} in this Graph"]
        if source.kind == "output":
            listed = _catalog_outputs(catalog, node.operator_id, node.operator_version)
            if listed is not None and source.port not in listed[0]:
                return [
                    f"{label}: node {node.id!r} has no output {source.port!r}; "
                    f"its outputs are {listed[0]}"
                ]
    if source.kind == "card":
        cards = {viewer.id for viewer in document.presentation.viewers}
        if source.card_id not in cards:
            return [f"{label}: no card {source.card_id!r} in this Graph"]
    return []


def _view_problems(
    head: ProjectHead,
    graph_id: str,
    view: GraphPresentationView,
    catalog: NodeCatalog,
) -> list[str]:
    document = graph_of(head, graph_id).document
    problems: list[str] = []
    if view.coordinator_node_id is not None and view.coordinator_node_id not in {
        node.id for node in document.nodes
    }:
        problems.append(f"coordinator: no node {view.coordinator_node_id!r}")
    for pane in view.panes:
        problems.extend(_pane_problems(head, graph_id, pane, catalog))
    return problems


def _view_or_raise(graph: GraphDefinition, view_id: str) -> GraphPresentationView:
    for view in graph.document.presentation.views:
        if view.id == view_id:
            return view
    known = ", ".join(repr(view.id) for view in graph.document.presentation.views)
    raise ToolError(
        f"Graph {graph.id!r} has no view {view_id!r}; "
        f"its views are {known or 'none'} (list_views)"
    )


async def list_views(
    project_id: UUID,
    graph_id: Annotated[
        str | None, Field(description="Only this Graph's views; default every Graph")
    ] = None,
) -> dict[str, Any]:
    """The Named views saved in a Project: id, title, version, panes, bound tools.

    Pass a view's `version` back as `expected_version` to replace, revise or delete
    it. describe_view shows the full layout and each bound tool's inputs."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
    graphs = [graph_of(head, graph_id)] if graph_id else list(head.document.graphs)
    return {
        "collaboration_sequence": head.collaboration_sequence,
        "views": [
            {
                "graph_id": graph.id,
                "id": view.id,
                "version": view_version(view),
                "title": view.title,
                "panes": [pane.id for pane in view.panes],
                "live_tools": [
                    pane.id for pane in view.panes if pane.source.kind == "live-tool"
                ],
                "coordinator": _coordinator_json(view),
            }
            for graph in graphs
            for view in graph.document.presentation.views
        ],
    }


async def describe_view(
    project_id: UUID, graph_id: str, view_id: str
) -> dict[str, Any]:
    """Pass the returned `view` to save_view with `expected_version=version`.
    `tools` maps each live pane id to inputs, outputs and binding problems.
    `has_http_egress` describes the direct operator only. A null value means
    unknown. Graphs and providers may contact a network service."""
    async with grafy() as (client, workspace_id):
        head = await client.projects.head(workspace_id, project_id)
        catalog = await client.catalog.get(workspace_id)
    view = _view_or_raise(graph_of(head, graph_id), view_id)
    rendered = render_view(view)
    tools: dict[str, Any] = {}
    for pane in view.panes:
        if pane.source.kind == "live-tool":
            target, problems = _describe_target(head, graph_id, pane.source, catalog)
            tools[pane.id] = {**target, "problems": problems}
    return {
        "graph_id": graph_id,
        "collaboration_sequence": head.collaboration_sequence,
        "version": rendered.pop("version"),
        "view": rendered,
        "tools": tools,
    }


# --- writing -----------------------------------------------------------------

type Change = Callable[
    [ProjectHead, GraphDefinition, NodeCatalog],
    tuple[tuple[GraphPresentationView, ...], GraphPresentationView | None],
]


def _is_head_moved(exc: GrafyClientError) -> bool:
    return exc.status_code == _HEAD_MOVED_STATUS


async def _write_views(
    project_id: UUID, graph_id: str, change: Change
) -> dict[str, Any]:
    """Read the head, change only ``views`` and submit it at that exact sequence.

    ``change`` runs again on each fresh head, so a version it checks is checked
    against what is live, never against what an earlier attempt read.
    """
    async with grafy() as (client, workspace_id):
        # The route decides what a write may do. Asking first only keeps a token
        # that cannot edit from hearing "unchanged" about an edit it was never
        # allowed to make.
        workspace = await client.workspaces.current()
        if "edit_project" not in workspace.capabilities:
            raise ToolError(
                "Editing a view failed with HTTP 403: this token lacks edit_project"
            )
        catalog = await client.catalog.get(workspace_id)
        for attempt in range(_WRITE_ATTEMPTS):
            head = await client.projects.head(workspace_id, project_id)
            graph = graph_of(head, graph_id)
            views, written = change(head, graph, catalog)
            presentation = graph.document.presentation
            try:
                replaced = GraphPresentationDocument.model_validate(
                    {**presentation.model_dump(), "views": views}
                )
                _ = graph.document.with_topology(presentation=replaced)
            except ValidationError as exc:
                raise ToolError(
                    f"That edit would leave the Graph invalid: {_validation_message(exc)}"
                ) from exc
            if replaced == presentation:
                return {
                    "changed": False,
                    "collaboration_sequence": head.collaboration_sequence,
                    "view": None if written is None else render_view(written),
                }
            try:
                submitted = await client.projects.submit_commands(
                    workspace_id,
                    project_id,
                    head=head,
                    commands=[
                        InGraphCommand(
                            graph_id=graph_id,
                            command=ReplacePresentationCommand(presentation=replaced),
                        )
                    ],
                )
            except GrafyClientError as exc:
                if _is_head_moved(exc) and attempt + 1 < _WRITE_ATTEMPTS:
                    continue
                if _is_head_moved(exc):
                    raise ToolError(
                        "The Project kept changing while this edit was submitted; "
                        "call describe_view and retry"
                    ) from exc
                raise
            return {
                "changed": True,
                "collaboration_sequence": submitted.head.collaboration_sequence,
                "view": None if written is None else render_view(written),
            }
    raise AssertionError("unreachable")


def _stale(view: GraphPresentationView, expected: str) -> ToolError:
    return ToolError(
        f"View {view.id!r} is at version {view_version(view)}, not {expected}: "
        "someone changed it since you read it. Call describe_view and apply "
        "your change to what is there"
    )


def _check_version(view: GraphPresentationView, expected: str | None) -> None:
    if expected is None:
        raise ToolError(
            f"View {view.id!r} exists; pass expected_version={view_version(view)} "
            "to change it (describe_view shows what you would replace)"
        )
    if expected != view_version(view):
        raise _stale(view, expected)


def _replacing(
    views: tuple[GraphPresentationView, ...], view: GraphPresentationView
) -> tuple[GraphPresentationView, ...]:
    return tuple(view if item.id == view.id else item for item in views)


async def save_view(
    project_id: UUID,
    graph_id: str,
    view: ViewSpec,
    expected_version: Annotated[
        str | None,
        Field(
            description="Required to replace an existing view: the `version` you "
            "read. Omit it to create"
        ),
    ] = None,
) -> dict[str, Any]:
    """Create a Named view, or replace one whole. Shared with everyone in the Project.

    Panes (up to 8) show a node output, card, node, decision queue, review slot,
    `live-tool` or `flow`. `layout` nests `{axis, first, second, ratio}` splits
    around pane ids; omit it for equal columns. A `live-tool` pane binds a local
    node (`node_id`), a node of a sibling Graph (`graph_id` + `node_id`) or a sibling
    Graph's public interface (`graph_id` alone), then call_view_tool computes it.
    Only the views change: cards, links, bindings and annotations stay as they are.
    Use revise_view for a small change to an existing view."""
    graph_view_id = view.id

    def change(
        head: ProjectHead, graph: GraphDefinition, catalog: NodeCatalog
    ) -> tuple[tuple[GraphPresentationView, ...], GraphPresentationView | None]:
        views = graph.document.presentation.views
        existing = next((item for item in views if item.id == graph_view_id), None)
        if graph_view_id is None:
            if expected_version is not None:
                raise ToolError("expected_version only applies to an existing view")
            created = _make_view(f"view-{uuid4().hex[:8]}", view)
        elif existing is None:
            if expected_version is not None:
                raise ToolError(
                    f"Graph {graph.id!r} has no view {graph_view_id!r} to replace; "
                    "leave expected_version out to create it"
                )
            created = _make_view(graph_view_id, view)
        else:
            _check_version(existing, expected_version)
            created = _make_view(existing.id, view)
        problems = _view_problems(head, graph.id, created, catalog)
        if problems:
            raise ToolError(
                "That view does not fit the Project: " + "; ".join(problems)
            )
        if existing is None:
            return (*views, created), created
        return _replacing(views, created), created

    return await _write_views(project_id, graph_id, change)


def _pane_or_raise(
    view: GraphPresentationView, pane_id: str
) -> GraphPresentationViewPane:
    for pane in view.panes:
        if pane.id == pane_id:
            return pane
    raise ToolError(
        f"View {view.id!r} has no pane {pane_id!r}; its panes are "
        f"{[pane.id for pane in view.panes]}"
    )


def _place_beside(
    node: GraphPresentationViewSplitNode,
    operation: AddPane,
    split_id: str,
) -> GraphPresentationViewSplitNode:
    if node.kind == "leaf":
        if node.pane_id != operation.beside:
            return node
        added = GraphPresentationViewSplitLeaf(pane_id=operation.pane.id)
        first, second = (node, added) if operation.place == "after" else (added, node)
        return GraphPresentationViewSplitBranch(
            id=split_id,
            axis=operation.axis,
            ratio=operation.ratio,
            first=first,
            second=second,
        )
    return node.model_copy(
        update={
            "first": _place_beside(node.first, operation, split_id),
            "second": _place_beside(node.second, operation, split_id),
        }
    )


def _without_pane(
    node: GraphPresentationViewSplitNode, pane_id: str
) -> GraphPresentationViewSplitNode | None:
    if node.kind == "leaf":
        return None if node.pane_id == pane_id else node
    first = _without_pane(node.first, pane_id)
    second = _without_pane(node.second, pane_id)
    if first is None or second is None:
        return first or second
    return node.model_copy(update={"first": first, "second": second})


def _resplit(
    node: GraphPresentationViewSplitNode, operation: SetSplit
) -> GraphPresentationViewSplitNode:
    if node.kind == "leaf":
        return node
    first = _resplit(node.first, operation)
    second = _resplit(node.second, operation)
    updates: dict[str, Any] = {"first": first, "second": second}
    if node.id == operation.split_id:
        if operation.axis is not None:
            updates["axis"] = operation.axis
        if operation.ratio is not None:
            updates["ratio"] = operation.ratio
    return node.model_copy(update=updates)


def _split_id_set(node: GraphPresentationViewSplitNode) -> set[str]:
    if node.kind == "leaf":
        return set()
    return {node.id, *_split_id_set(node.first), *_split_id_set(node.second)}


def _patched_tool(
    pane: GraphPresentationViewPane, patch: LiveToolPatch
) -> GraphPresentationViewPaneSource:
    source = pane.source
    if source.kind != "live-tool":
        raise ToolError(f"Pane {pane.id!r} is a {source.kind} pane, not a live tool")
    fields = source.model_dump()
    for name in patch.model_fields_set:
        value = getattr(patch, name)
        fields[name] = (
            tuple(value) if name == "target_map_pane_ids" and value else value
        )
    try:
        return GraphPresentationViewPaneSourceLiveTool.model_validate(fields)
    except ValidationError as exc:
        raise ToolError(f"That binding is invalid: {_validation_message(exc)}") from exc


def _revised(view: GraphPresentationView, operation: Revision) -> GraphPresentationView:
    match operation:
        case AddPane():
            _ = _pane_or_raise(view, operation.beside)
            taken = _split_id_set(view.root) | {pane.id for pane in view.panes}
            counter = 1
            while f"split-{counter}" in taken:
                counter += 1
            split_id = f"split-{counter}"
            return _revalidated(
                view,
                panes=(*view.panes, operation.pane),
                root=_place_beside(view.root, operation, split_id),
            )
        case UpdatePane():
            pane = _pane_or_raise(view, operation.pane_id)
            changes: dict[str, Any] = {}
            if operation.source is not None:
                changes["source"] = operation.source
            if operation.tool is not None:
                changes["source"] = _patched_tool(
                    pane.model_copy(update=changes), operation.tool
                )
            for name in ("mode", "sync_mode", "visible_columns"):
                if name in operation.model_fields_set:
                    value = getattr(operation, name)
                    changes[name] = (
                        tuple(value) if name == "visible_columns" and value else value
                    )
            if not changes:
                raise ToolError(
                    "update_pane changed nothing; send source, tool, mode, "
                    "sync_mode or visible_columns"
                )
            try:
                updated = GraphPresentationViewPane.model_validate(
                    {**pane.model_dump(), **{k: _plain(v) for k, v in changes.items()}}
                )
            except ValidationError as exc:
                raise ToolError(
                    f"That pane is invalid: {_validation_message(exc)}"
                ) from exc
            return _revalidated(
                view,
                panes=tuple(
                    updated if item.id == pane.id else item for item in view.panes
                ),
            )
        case RemovePane():
            _ = _pane_or_raise(view, operation.pane_id)
            if len(view.panes) == 1:
                raise ToolError(
                    f"Pane {operation.pane_id!r} is the last one; delete_view removes "
                    "the view"
                )
            root = _without_pane(view.root, operation.pane_id)
            assert root is not None
            return _revalidated(
                view,
                root=root,
                panes=tuple(
                    _without_target(pane, operation.pane_id)
                    for pane in view.panes
                    if pane.id != operation.pane_id
                ),
            )
        case SetLayout():
            return _revalidated(
                view,
                root=_build_root(operation.layout, {pane.id for pane in view.panes}),
            )
        case SetSplit():
            if operation.split_id not in _split_id_set(view.root):
                raise ToolError(
                    f"View {view.id!r} has no split {operation.split_id!r}; its "
                    f"splits are {sorted(_split_id_set(view.root))}"
                )
            if operation.axis is None and operation.ratio is None:
                raise ToolError("set_split needs an axis or a ratio")
            return _revalidated(view, root=_resplit(view.root, operation))
        case SetCoordinator():
            spec = operation.coordinator
            return _revalidated(
                view,
                coordinator_kind="none" if spec is None else spec.kind,
                coordinator_node_id=None if spec is None else spec.node_id,
                coordinator_port=None if spec is None else spec.port,
            )
        case SetTitle():
            return _revalidated(view, title=operation.title)


def _plain(value: Any) -> Any:
    """A model or tuple as plain data, so a pane can be rebuilt from a dict."""
    if hasattr(value, "model_dump"):
        return value.model_dump()
    return value


def _without_target(
    pane: GraphPresentationViewPane, removed_pane_id: str
) -> GraphPresentationViewPane:
    source = pane.source
    if source.kind != "live-tool" or not source.target_map_pane_ids:
        return pane
    # An empty list keeps the pane at results only; None would target automatically.
    targets = tuple(
        target for target in source.target_map_pane_ids if target != removed_pane_id
    )
    return pane.model_copy(
        update={"source": source.model_copy(update={"target_map_pane_ids": targets})}
    )


async def revise_view(
    project_id: UUID,
    graph_id: str,
    view_id: str,
    expected_version: Annotated[
        str, Field(description="The `version` of the view you read")
    ],
    operations: Annotated[list[Revision], Field(min_length=1, max_length=20)],
) -> dict[str, Any]:
    """Change part of a view and keep the rest: add, update or remove a pane, patch a
    live tool's binding, re-place the layout, resize a split, set the coordinator or
    the title. Operations apply in order and all-or-nothing. Needs the view's current
    `version`; if someone changed it, you get a conflict and nothing is written."""

    def change(
        head: ProjectHead, graph: GraphDefinition, catalog: NodeCatalog
    ) -> tuple[tuple[GraphPresentationView, ...], GraphPresentationView | None]:
        views = graph.document.presentation.views
        current = _view_or_raise(graph, view_id)
        if expected_version != view_version(current):
            raise _stale(current, expected_version)
        revised = current
        for operation in operations:
            revised = _revised(revised, operation)
        problems = _view_problems(head, graph.id, revised, catalog)
        if problems:
            raise ToolError(
                "That revision does not fit the Project: " + "; ".join(problems)
            )
        return _replacing(views, revised), revised

    return await _write_views(project_id, graph_id, change)


async def delete_view(
    project_id: UUID,
    graph_id: str,
    view_id: str,
    expected_version: Annotated[
        str, Field(description="The `version` of the view you mean to remove")
    ],
) -> dict[str, Any]:
    """Remove a Named view for everyone. Nodes, cards and results are untouched;
    restore_checkpoint brings the view back from an earlier checkpoint."""

    def change(
        head: ProjectHead, graph: GraphDefinition, catalog: NodeCatalog
    ) -> tuple[tuple[GraphPresentationView, ...], GraphPresentationView | None]:
        del head, catalog
        current = _view_or_raise(graph, view_id)
        if expected_version != view_version(current):
            raise _stale(current, expected_version)
        return (
            tuple(
                item for item in graph.document.presentation.views if item.id != view_id
            ),
            None,
        )

    result = await _write_views(project_id, graph_id, change)
    return {**result, "deleted": view_id}


# --- calling -----------------------------------------------------------------


def _ref_json(value: ArtifactRef | ArtifactRefSequence) -> dict[str, Any]:
    if isinstance(value, ArtifactRefSequence):
        return {
            "sequence_id": str(value.sequence_id),
            "artifact_type": f"{value.artifact_type}@{value.schema_version}",
            "items": [_ref_json(item) for item in value.item_refs],
        }
    return {
        "artifact_id": str(value.artifact_id),
        "artifact_type": f"{value.artifact_type}@{value.schema_version}",
        "content_hash": value.content_hash,
    }


def _specs(argument: CallArgument) -> list[ArtifactSpec]:
    if argument.artifact is not None:
        return [argument.artifact]
    return argument.sequence or []


def _call_argument(
    argument: CallArgument, hashes: dict[UUID, str | None]
) -> ToolCallArgument:
    if argument.inline is not None:
        return ToolCallArgument(
            to_port=argument.port,
            to_plug=argument.plug,
            inline=InlineToolArgument(
                artifact_type=argument.inline.artifact_type,
                schema_version=argument.inline.schema_version,
                payload=argument.inline.payload,
            ),
        )
    specs = _specs(argument)
    return ToolCallArgument(
        to_port=argument.port,
        to_plug=argument.plug,
        value=artifact_value(
            specs,
            hashes,
            as_sequence=argument.sequence is not None,
        ),
    )


def _cell_text(cell: TableCell | None) -> str:
    if cell is None or cell.display is None:
        return ""
    return str(cell.display).strip()


def _coordinate(cell: TableCell | None, bound: int) -> float | None:
    if cell is None or cell.truncated or isinstance(cell.display, bool):
        return None
    try:
        value = float(_cell_text(cell))
    except ValueError:
        return None
    return value if math.isfinite(value) and abs(value) <= bound else None


def _session_rows(
    page: TablePage, source: GraphPresentationViewPaneSourceLiveTool
) -> tuple[CandidateRow, ...]:
    """Only share bounded display fields, never arbitrary table columns or errors."""
    rows: list[CandidateRow] = []
    for index, row in enumerate(page.rows):
        name = _cell_text(row.get(source.output_label_column or "label"))
        key = _cell_text(row.get(source.output_id_column or "id"))
        if not key or len(key) > 255:
            key = f"row-{page.offset + index}"
        lon = _coordinate(row.get(source.output_lon_column or "lon"), 180)
        lat = _coordinate(row.get(source.output_lat_column or "lat"), 90)
        if lon is None or lat is None:
            lon = lat = None
        rows.append(CandidateRow(id=key, label=(name or key)[:1024], lon=lon, lat=lat))
    return tuple(rows)


async def call_view_tool(
    project_id: UUID,
    graph_id: str,
    view_id: str,
    pane_id: str,
    arguments: Annotated[
        list[CallArgument] | None,
        Field(description="Inputs; describe_view lists the bound tool's input names"),
    ] = None,
    config_overrides: Annotated[
        dict[str, Any] | None,
        Field(
            description="Node targets only: scalar config the node publishes as input"
        ),
    ] = None,
    preview_rows: Annotated[
        int, Field(ge=0, le=100, description="Candidate rows to include; 0 for none")
    ] = 25,
    session_id: UUID | None = None,
    expected_revision: Annotated[int | None, Field(ge=1)] = None,
) -> dict[str, Any]:
    """Compute a view's live-tool pane on temporary arguments: the pane's local node,
    sibling Graph's node, or sibling Graph's public interface. Records no Run, edits
    nothing and moves no node's result, so it needs `view_project` and `start_run`
    but not `edit_project`. Unchanged computations can reuse cached results.

    A table output (a lookup's candidates) comes back as `candidates` rows, shaped by
    the pane's id, label and coordinate columns; read more rows of any output with
    read_table_page on its artifact id. A Graph, provider or operator may
    contact a network service. Calling it here is an explicit request.

    Pass session_id and expected_revision together to show temporary candidates in
    that session. The response includes the updated session. A stale
    expected_revision is rejected with HTTP 409, exactly as update_view_session
    rejects one, and a late result cannot overwrite a newer selection."""
    if (session_id is None) != (expected_revision is None):
        raise ToolError("Pass session_id and expected_revision together")
    async with grafy() as (client, workspace_id):
        if session_id is not None:
            session = await client.view_sessions.get(
                workspace_id, project_id, session_id
            )
            if (session.graph_id, session.view_id) != (graph_id, view_id):
                raise ToolError("The session is inspecting a different Graph or View")
            # The revision is not checked here: the PATCH below is the same gate
            # update_view_session uses, so a stale expected_revision — passed stale
            # or made stale by a concurrent update while this call ran — comes
            # back as the route's own HTTP 409, never as attached candidates.
        head = await client.projects.head(workspace_id, project_id)
        graph = graph_of(head, graph_id)
        view = _view_or_raise(graph, view_id)
        pane = _pane_or_raise(view, pane_id)
        source = pane.source
        if source.kind != "live-tool":
            raise ToolError(
                f"Pane {pane_id!r} is a {source.kind} pane; only a live-tool pane "
                "can be called"
            )
        target = resolve_target(graph_id, source)
        if target.node_id is None and config_overrides:
            raise ToolError("config_overrides apply to a node, not a Graph interface")
        hashes: dict[UUID, str | None] = {}
        specs = [spec for argument in arguments or [] for spec in _specs(argument)]
        if needs_library_hashes(specs):
            for item in await client.library.list(workspace_id):
                hashes[item.artifact.artifact_id] = item.artifact.sha256
        call_arguments = [
            _call_argument(argument, hashes) for argument in arguments or []
        ]
        if target.node_id is None:
            result = await client.runs.call_graph(
                workspace_id,
                project_id,
                graph_id=target.graph_id,
                arguments=call_arguments,
            )
        else:
            result = await client.runs.call_node(
                workspace_id,
                project_id,
                graph_id=target.graph_id,
                node_id=target.node_id,
                arguments=call_arguments,
                config_overrides=config_overrides,
            )
        selected = source.output_port
        if selected is None and len(result.outputs) == 1:
            selected = next(iter(result.outputs))
        response: dict[str, Any] = {
            "target": {
                "scope": "sibling" if target.sibling else "local",
                "graph_id": target.graph_id,
                "node_id": target.node_id,
            },
            "fingerprint": result.fingerprint,
            "output_fingerprints": result.output_fingerprints,
            "outputs": {
                port: _ref_json(value) for port, value in result.outputs.items()
            },
            "selected_output": selected,
        }
        session_rows: tuple[CandidateRow, ...] = ()
        chosen = None if selected is None else result.outputs.get(selected)
        if selected is not None and chosen is None:
            response["note"] = (
                f"The tool has no output {selected!r}; its outputs are "
                f"{sorted(result.outputs)}"
            )
        if (
            isinstance(chosen, ArtifactRef)
            and chosen.artifact_type == _TABLE_DATA
            and preview_rows > 0
        ):
            roles = {
                role: getattr(source, f"output_{role}_column")
                for role in ("id", "label", "lon", "lat")
                if getattr(source, f"output_{role}_column") is not None
            }
            try:
                page = await client.artifacts.table_page(
                    workspace_id, chosen.artifact_id, offset=0, limit=preview_rows
                )
            except GrafyClientError as exc:
                response["candidates_error"] = str(exc)
            else:
                if session_id is not None:
                    session_rows = _session_rows(page, source)
                response["candidates"] = {
                    "output": selected,
                    "artifact_id": str(chosen.artifact_id),
                    "columns": [
                        {
                            "id": column.id,
                            "title": column.title,
                            "value_type": column.value_type,
                            "identity_hint": column.identity_hint,
                        }
                        for column in page.columns
                    ],
                    "roles": roles,
                    "total_rows": page.total_rows,
                    "rows": [
                        {name: cell.display for name, cell in row.items()}
                        for row in page.rows
                    ],
                }
        if session_id is not None and expected_revision is not None:
            # Compare again on the server after the potentially slow call. Never
            # retry this PATCH at a newer revision: its rows belong to the old one.
            selected_hash = (result.output_fingerprints or {}).get(selected or "")
            temporary = PaneCandidates(
                status="ready",
                rows=session_rows,
                artifact_id=chosen.artifact_id
                if isinstance(chosen, ArtifactRef)
                else None,
                output_port=selected,
                fingerprint=selected_hash or result.fingerprint,
            )
            updated = await client.view_sessions.update(
                workspace_id,
                project_id,
                session_id,
                expected_revision=expected_revision,
                active_pane_id=pane_id,
                panes=[CandidatePatch(pane_id=pane_id, candidates=temporary)],
            )
            response["session"] = dump(updated)
    return response


TOOLS: Final = (
    tool(list_views, READ, tags={"views"}),
    tool(describe_view, READ, tags={"views"}),
    tool(save_view, EDIT, tags={"views"}),
    tool(revise_view, EDIT, tags={"views"}),
    tool(delete_view, DESTRUCTIVE, tags={"views"}),
    tool(call_view_tool, CALL, tags={"views", "runs"}),
)
