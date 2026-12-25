"""Split-tree geometry and canvas world bounds."""

from grafy_api.features.renders import layout
from grafy_api.features.renders.models import RenderRect
from grafy_core.domain.graph_documents import (
    GraphPresentationViewSplitBranch,
    GraphPresentationViewSplitLeaf,
)
from grafy_core.kernel.project import CanvasDocument

from apps.api.tests.features.renders.render_documents import GRAPH_ID, make_document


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


def test_canvas_world_bounds_covers_frames_nodes_cards_and_notes() -> None:
    bounds = layout.canvas_world_bounds(layout.whole_canvas(make_document()))

    # The frame pads its members by 50 and has a header of 25. The note reaches 880.
    assert bounds.min_x == -50.0 - layout.WORLD_BOUNDS_PADDING
    assert bounds.min_y == -75.0 - layout.WORLD_BOUNDS_PADDING
    assert bounds.max_x == 1750.0 + layout.WORLD_BOUNDS_PADDING
    assert bounds.max_y == 880.0 + layout.WORLD_BOUNDS_PADDING


def test_canvas_world_bounds_of_an_empty_canvas() -> None:
    empty = layout.canvas_world_bounds(layout.whole_canvas(CanvasDocument()))

    assert (empty.min_x, empty.min_y, empty.max_x, empty.max_y) == (
        -48.0,
        -48.0,
        848.0,
        548.0,
    )


def test_world_bounds_around_a_node_include_the_cards_it_feeds() -> None:
    part = layout.around_nodes(make_document(), ["a"])

    focused = layout.canvas_world_bounds(part)

    # Node a is 320x280 at 0,0. The plain card shows its output: 300x320 at 1400,500.
    assert focused.min_x == 0.0 - layout.WORLD_BOUNDS_PADDING
    assert focused.max_x == 1700.0 + layout.WORLD_BOUNDS_PADDING
    assert focused.max_y == 820.0 + layout.WORLD_BOUNDS_PADDING


def test_world_bounds_of_one_graph_are_its_frame() -> None:
    part = layout.one_graph(make_document(), GRAPH_ID)

    bounds = layout.canvas_world_bounds(part)

    assert bounds.min_x == -50.0 - layout.WORLD_BOUNDS_PADDING
    assert bounds.max_x == 1750.0 + layout.WORLD_BOUNDS_PADDING
    assert bounds.max_y == 870.0 + layout.WORLD_BOUNDS_PADDING
