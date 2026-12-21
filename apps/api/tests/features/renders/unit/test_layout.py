"""Split-tree geometry and canvas world bounds."""

from grafy_api.features.renders import layout
from grafy_api.features.renders.models import RenderRect
from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphPresentationViewSplitBranch,
    GraphPresentationViewSplitLeaf,
)

from apps.api.tests.features.renders.render_documents import make_document


def test_split_tree_row_and_col_exact_geometry() -> None:
    root = GraphPresentationViewSplitBranch(
        kind="split",
        id="s",
        axis="row",
        ratio=0.5,
        first=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="left"),
        second=GraphPresentationViewSplitBranch(
            kind="split",
            id="inner",
            axis="col",
            ratio=0.25,
            first=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="top"),
            second=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="bottom"),
        ),
    )
    rects = layout.layout_split_tree(root, RenderRect(x=0, y=0, width=1000, height=600))
    assert rects["left"] == RenderRect(x=0, y=0, width=500, height=600)
    # The right child starts after the 4px divider strip.
    assert rects["top"] == RenderRect(x=504, y=0, width=496, height=150)
    assert rects["bottom"] == RenderRect(x=504, y=154, width=496, height=446)


def test_split_tree_arbitrary_ratio_and_clamping() -> None:
    root = GraphPresentationViewSplitBranch(
        kind="split",
        id="s",
        axis="row",
        ratio=0.3,
        first=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="a"),
        second=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="b"),
    )
    rects = layout.layout_split_tree(
        root, RenderRect(x=10, y=20, width=1000, height=400)
    )
    assert rects["a"] == RenderRect(x=10, y=20, width=300, height=400)
    assert rects["b"] == RenderRect(x=314, y=20, width=696, height=400)
    # model_construct bypasses the model's own [0.2, 0.8] validation so the
    # layout's defensive clamp is what is under test here.
    clamped = layout.layout_split_tree(
        GraphPresentationViewSplitBranch.model_construct(
            kind="split",
            id="s",
            axis="col",
            ratio=0.95,
            first=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="a"),
            second=GraphPresentationViewSplitLeaf(kind="leaf", pane_id="b"),
        ),
        RenderRect(x=0, y=0, width=800, height=500),
    )
    assert clamped["a"].height == int(500 * 0.8 + 0.5)
    assert clamped["b"] == RenderRect(x=0, y=404, width=800, height=500 - 400 - 4)


def test_canvas_world_bounds_covers_nodes_cards_and_annotations() -> None:
    document = make_document()
    bounds = layout.canvas_world_bounds(document)
    # Annotation zone spans -100..1700 x -100..900, cards reach 1700 x 800.
    assert bounds.min_x == -100.0 - layout.WORLD_BOUNDS_PADDING
    assert bounds.min_y == -100.0 - layout.WORLD_BOUNDS_PADDING
    assert bounds.max_x == 1700.0 + layout.WORLD_BOUNDS_PADDING
    assert bounds.max_y == 900.0 + layout.WORLD_BOUNDS_PADDING


def test_canvas_world_bounds_empty_graph_and_focus() -> None:
    empty = layout.canvas_world_bounds(GraphDocument())
    assert (empty.min_x, empty.min_y, empty.max_x, empty.max_y) == (
        -48.0,
        -48.0,
        848.0,
        548.0,
    )
    focused = layout.canvas_world_bounds(make_document(), focus_node_ids=["a"])
    # Node a is 0,0 320x280; no cards are linked from it in the focus set... the
    # plain viewer is linked from "a", so it counts too.
    assert focused.min_x == 0.0 - layout.WORLD_BOUNDS_PADDING
    assert focused.max_x == 1700.0 + layout.WORLD_BOUNDS_PADDING
    # The plain viewer linked from "a" sits at (1400, 500) and is 300x320.
    assert focused.max_y == 820.0 + layout.WORLD_BOUNDS_PADDING
