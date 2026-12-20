"""Geometry shared by every headless render: split-tree layout and world bounds.

``layout_split_tree`` mirrors ``SplitTreeRenderer.tsx``'s ``layoutSplitTree``:
an axis ``row`` split gives its first child ``width * ratio`` on the left and the
second child the remainder on the right; an axis ``col`` split gives the first
child ``height * ratio`` on top and the second the remainder below. The renderer
paints the divider colour behind the panes and each pane gives up a hairline at
a cut; here the ``gap`` pixels between the two children are that hairline. Ratios
are clamped to the same ``[0.2, 0.8]`` range the web clamps to.

``canvas_world_bounds`` is the exact bounding box of everything drawn on a
canvas: nodes (position plus their saved layout), presentation viewers/cards and
annotations, padded so chrome is not clipped. With ``focus_node_ids`` only the
named nodes and the cards linked from them count.
"""

from collections.abc import Collection

from grafy_core.domain.graph_documents import (
    GRAPH_PRESENTATION_VIEW_MAX_RATIO,
    GRAPH_PRESENTATION_VIEW_MIN_RATIO,
    GraphDocument,
    GraphNode,
    GraphPresentationViewer,
    GraphPresentationViewSplitNode,
)

from grafy_api.features.renders.models import RenderRect, WorldBoundsResponse

#: Bounds of an empty canvas, matching the Workbench's initial viewport.
EMPTY_WORLD_BOUNDS = (0.0, 0.0, 800.0, 500.0)

#: Padding around the drawn content, in world units.
WORLD_BOUNDS_PADDING = 48.0

# Default chrome sizes when a saved layout leaves a dimension unset. Node floors
# come from GraphNodeLayout (260/96/120); card defaults from the web's
# DEFAULT_ARTIFACT_CARD_WIDTH / GENERIC_CARD_BODY_HEIGHT.
DEFAULT_NODE_WIDTH = 320.0
DEFAULT_NODE_BODY_HEIGHT = 120.0
DEFAULT_NODE_APPENDIX_HEIGHT = 160.0
DEFAULT_CARD_WIDTH = 250.0
DEFAULT_CARD_BODY_HEIGHT = 150.0
DEFAULT_CARD_APPENDIX_HEIGHT = 150.0


def _clamp_ratio(ratio: float) -> float:
    if ratio != ratio:  # NaN
        return 0.5
    return min(
        GRAPH_PRESENTATION_VIEW_MAX_RATIO, max(GRAPH_PRESENTATION_VIEW_MIN_RATIO, ratio)
    )


def _split_size(size: int, ratio: float, gap: int) -> tuple[int, int]:
    """``(first, second)`` pixel sizes of one cut: first keeps ``size * ratio``."""
    first = int(size * _clamp_ratio(ratio) + 0.5)
    first = max(0, min(size, first))
    return first, max(0, size - first - gap)


def layout_split_tree(
    root: GraphPresentationViewSplitNode,
    bounds: RenderRect,
    gap: int = 4,
) -> dict[str, RenderRect]:
    """Where every leaf pane of ``root`` sits inside ``bounds``, in pixels.

    A ``row`` split cuts left from right, a ``col`` split cuts top from bottom;
    the second child starts after the ``gap``-wide divider strip and gives up
    its leading pixels to it, like the web's hairline rule.
    """
    rects: dict[str, RenderRect] = {}

    def walk(node: GraphPresentationViewSplitNode, rect: RenderRect) -> None:
        if node.kind == "leaf":
            rects[node.pane_id] = rect
            return
        if node.axis == "row":
            first_w, second_w = _split_size(rect.width, node.ratio, gap)
            walk(
                node.first,
                RenderRect(x=rect.x, y=rect.y, width=first_w, height=rect.height),
            )
            walk(
                node.second,
                RenderRect(
                    x=rect.x + first_w + gap,
                    y=rect.y,
                    width=second_w,
                    height=rect.height,
                ),
            )
        else:
            first_h, second_h = _split_size(rect.height, node.ratio, gap)
            walk(
                node.first,
                RenderRect(x=rect.x, y=rect.y, width=rect.width, height=first_h),
            )
            walk(
                node.second,
                RenderRect(
                    x=rect.x,
                    y=rect.y + first_h + gap,
                    width=rect.width,
                    height=second_h,
                ),
            )

    walk(root, bounds)
    return rects


def node_world_rect(node: GraphNode) -> tuple[float, float, float, float]:
    """``(min_x, min_y, max_x, max_y)`` of one canvas node, layout included."""
    layout = node.layout
    width = (
        layout.width
        if layout is not None and layout.width is not None
        else DEFAULT_NODE_WIDTH
    )
    body = (
        layout.body_height
        if layout is not None and layout.body_height is not None
        else DEFAULT_NODE_BODY_HEIGHT
    )
    appendix = (
        layout.appendix_height
        if layout is not None and layout.appendix_height is not None
        else DEFAULT_NODE_APPENDIX_HEIGHT
    )
    return (
        node.position.x,
        node.position.y,
        node.position.x + width,
        node.position.y + body + appendix,
    )


def card_world_rect(
    viewer: GraphPresentationViewer,
) -> tuple[float, float, float, float]:
    """``(min_x, min_y, max_x, max_y)`` of one canvas artifact card."""
    layout = viewer.layout
    width = (
        layout.width
        if layout is not None and layout.width is not None
        else DEFAULT_CARD_WIDTH
    )
    body = (
        layout.body_height
        if layout is not None and layout.body_height is not None
        else DEFAULT_CARD_BODY_HEIGHT
    )
    appendix = (
        layout.appendix_height
        if layout is not None and layout.appendix_height is not None
        else DEFAULT_CARD_APPENDIX_HEIGHT
    )
    return (
        viewer.position.x,
        viewer.position.y,
        viewer.position.x + width,
        viewer.position.y + body + appendix,
    )


def canvas_world_bounds(
    graph: GraphDocument,
    focus_node_ids: Collection[str] | None = None,
) -> WorldBoundsResponse:
    """The exact bounding box of the canvas content, padded.

    With ``focus_node_ids`` only those nodes and the cards their presentation
    links target are measured; without it every node, card and annotation is.
    An empty selection (or an empty graph) falls back to ``EMPTY_WORLD_BOUNDS``.
    """
    focus = None if focus_node_ids is None else set(focus_node_ids)
    rects: list[tuple[float, float, float, float]] = []
    for node in graph.nodes:
        if focus is None or node.id in focus:
            rects.append(node_world_rect(node))
    for viewer in graph.presentation.viewers:
        if focus is not None:
            linked = any(
                link.source_node_id in focus and link.target_viewer_id == viewer.id
                for link in graph.presentation.links
            )
            if not linked:
                continue
        rects.append(card_world_rect(viewer))
    if focus is None:
        for annotation in graph.presentation.annotations:
            rects.append(
                (
                    annotation.position.x,
                    annotation.position.y,
                    annotation.position.x + annotation.layout.width,
                    annotation.position.y + annotation.layout.height,
                )
            )
    if not rects:
        min_x, min_y, max_x, max_y = EMPTY_WORLD_BOUNDS
    else:
        min_x = min(rect[0] for rect in rects)
        min_y = min(rect[1] for rect in rects)
        max_x = max(rect[2] for rect in rects)
        max_y = max(rect[3] for rect in rects)
    return WorldBoundsResponse(
        min_x=min_x - WORLD_BOUNDS_PADDING,
        min_y=min_y - WORLD_BOUNDS_PADDING,
        max_x=max_x + WORLD_BOUNDS_PADDING,
        max_y=max_y + WORLD_BOUNDS_PADDING,
    )


__all__ = [
    "EMPTY_WORLD_BOUNDS",
    "WORLD_BOUNDS_PADDING",
    "DEFAULT_NODE_WIDTH",
    "DEFAULT_NODE_BODY_HEIGHT",
    "DEFAULT_NODE_APPENDIX_HEIGHT",
    "DEFAULT_CARD_WIDTH",
    "DEFAULT_CARD_BODY_HEIGHT",
    "DEFAULT_CARD_APPENDIX_HEIGHT",
    "layout_split_tree",
    "node_world_rect",
    "card_world_rect",
    "canvas_world_bounds",
]
