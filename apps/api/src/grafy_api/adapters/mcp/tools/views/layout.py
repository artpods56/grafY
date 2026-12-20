"""Build, validate, version, and render Named view layouts."""

import hashlib
import json
from typing import Any

from fastmcp.exceptions import ToolError
from grafy_core.domain.graph_documents import (
    GraphPresentationView,
    GraphPresentationViewSplitBranch,
    GraphPresentationViewSplitLeaf,
    GraphPresentationViewSplitNode,
)
from pydantic import ValidationError

from grafy_api.adapters.mcp.tools.views.models import Layout, Split, ViewSpec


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


def build_root(layout: Layout, reserved: set[str]) -> GraphPresentationViewSplitNode:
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


def validation_message(exc: ValidationError) -> str:
    return "; ".join(
        error["msg"].removeprefix("Value error, ") for error in exc.errors()
    )


def make_view(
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
            root=build_root(layout, set(pane_ids)),
            panes=tuple(spec.panes),
            coordinator_kind="none" if coordinator is None else coordinator.kind,
            coordinator_node_id=None if coordinator is None else coordinator.node_id,
            coordinator_port=None if coordinator is None else coordinator.port,
        )
    except ValidationError as exc:
        raise ToolError(f"That view is invalid: {validation_message(exc)}") from exc


def revalidated(view: GraphPresentationView, **changes: Any) -> GraphPresentationView:
    """The view with the changes, run through the model's own validation."""
    fields = {**{name: getattr(view, name) for name in type(view).model_fields}}
    fields.update(changes)
    try:
        return GraphPresentationView(**fields)
    except ValidationError as exc:
        raise ToolError(
            f"That revision leaves view {view.id} invalid: {validation_message(exc)}"
        ) from exc


def coordinator_json(view: GraphPresentationView) -> dict[str, Any] | None:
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
        "coordinator": coordinator_json(view),
    }
