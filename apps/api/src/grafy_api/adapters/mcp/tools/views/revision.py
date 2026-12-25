"""Apply ordered, all-or-nothing revisions to a Named view."""

from typing import Annotated, Any
from uuid import UUID

from fastmcp.exceptions import ToolError
from grafy_client import NodeCatalog, ProjectHead
from grafy_core.domain.graph_documents import (
    GraphPresentationView,
    GraphPresentationViewPane,
    GraphPresentationViewPaneSource,
    GraphPresentationViewPaneSourceLiveTool,
    GraphPresentationViewSplitBranch,
    GraphPresentationViewSplitLeaf,
    GraphPresentationViewSplitNode,
)
from grafy_core.kernel.project import GraphDefinition
from pydantic import Field, ValidationError

from grafy_api.adapters.mcp.tools.views.inspection import (
    pane_or_raise,
    view_or_raise,
    view_problems,
)
from grafy_api.adapters.mcp.tools.views.layout import (
    build_root,
    revalidated,
    validation_message,
    view_version,
)
from grafy_api.adapters.mcp.tools.views.models import (
    AddPane,
    LiveToolPatch,
    RemovePane,
    Revision,
    SetCoordinator,
    SetLayout,
    SetSplit,
    SetTitle,
    UpdatePane,
)
from grafy_api.adapters.mcp.tools.views.mutations import (
    replacing,
    stale,
    write_views,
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
        if name == "query_ignore_coordinates" and value is None:
            value = False
        fields[name] = (
            tuple(value) if name == "target_map_pane_ids" and value else value
        )
    try:
        return GraphPresentationViewPaneSourceLiveTool.model_validate(fields)
    except ValidationError as exc:
        raise ToolError(f"That binding is invalid: {validation_message(exc)}") from exc


def _revised(view: GraphPresentationView, operation: Revision) -> GraphPresentationView:
    match operation:
        case AddPane():
            _ = pane_or_raise(view, operation.beside)
            taken = _split_id_set(view.root) | {pane.id for pane in view.panes}
            counter = 1
            while f"split-{counter}" in taken:
                counter += 1
            split_id = f"split-{counter}"
            return revalidated(
                view,
                panes=(*view.panes, operation.pane),
                root=_place_beside(view.root, operation, split_id),
            )
        case UpdatePane():
            pane = pane_or_raise(view, operation.pane_id)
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
                    f"That pane is invalid: {validation_message(exc)}"
                ) from exc
            return revalidated(
                view,
                panes=tuple(
                    updated if item.id == pane.id else item for item in view.panes
                ),
            )
        case RemovePane():
            _ = pane_or_raise(view, operation.pane_id)
            if len(view.panes) == 1:
                raise ToolError(
                    f"Pane {operation.pane_id!r} is the last one; delete_view removes "
                    "the view"
                )
            root = _without_pane(view.root, operation.pane_id)
            assert root is not None
            return revalidated(
                view,
                root=root,
                panes=tuple(
                    _without_target(pane, operation.pane_id)
                    for pane in view.panes
                    if pane.id != operation.pane_id
                ),
            )
        case SetLayout():
            return revalidated(
                view,
                root=build_root(operation.layout, {pane.id for pane in view.panes}),
            )
        case SetSplit():
            if operation.split_id not in _split_id_set(view.root):
                raise ToolError(
                    f"View {view.id!r} has no split {operation.split_id!r}; its "
                    f"splits are {sorted(_split_id_set(view.root))}"
                )
            if operation.axis is None and operation.ratio is None:
                raise ToolError("set_split needs an axis or a ratio")
            return revalidated(view, root=_resplit(view.root, operation))
        case SetCoordinator():
            spec = operation.coordinator
            return revalidated(
                view,
                coordinator_kind="none" if spec is None else spec.kind,
                coordinator_node_id=None if spec is None else spec.node_id,
                coordinator_port=None if spec is None else spec.port,
            )
        case SetTitle():
            return revalidated(view, title=operation.title)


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
        current = view_or_raise(graph, view_id)
        if expected_version != view_version(current):
            raise stale(current, expected_version)
        revised = current
        for operation in operations:
            revised = _revised(revised, operation)
        problems = view_problems(head, graph.id, revised, catalog)
        if problems:
            raise ToolError(
                "That revision does not fit the Project: " + "; ".join(problems)
            )
        return replacing(views, revised), revised

    return await write_views(project_id, graph_id, change)
