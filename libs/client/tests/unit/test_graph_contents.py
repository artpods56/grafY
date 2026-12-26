"""One Graph is rewritten and the canvas around it stays as it was (ADR 0041)."""

import pytest
from grafy_client import GraphBuilderError, replace_graph_contents
from grafy_core.domain.graph_documents import (
    CanvasCard,
    CanvasEdge,
    CanvasGraph,
    CanvasNode,
    CanvasNote,
    CardSourceOutput,
    GraphAnnotationLayout,
    GraphInputPlug,
    GraphNodeLayout,
    GraphPoint,
)
from grafy_core.kernel.project import CanvasDocument


def _node(node_id: str, *, graph_id: str | None = None, x: float = 0) -> CanvasNode:
    return CanvasNode(
        kind="builtin",
        id=node_id,
        graph_id=graph_id,
        operator_id="demo.step",
        operator_version=1,
        position=GraphPoint(x=x, y=0),
    )


def _edge(source: str, target: str, *, plug: str | None = None) -> CanvasEdge:
    return CanvasEdge(
        id=f"{source}-{target}",
        from_node=source,
        from_port="table",
        to_node=target,
        to_port="table",
        to_plug=plug,
    )


READ = CanvasGraph(id="read", name="Read")


def test_a_graph_that_is_not_there_yet_is_added_beside_the_loose_steps() -> None:
    canvas = CanvasDocument(nodes=(_node("loose"),))
    contents = CanvasDocument(nodes=(_node("step"),))

    after = replace_graph_contents(canvas, "read", contents, name="Read")

    assert [(graph.id, graph.name) for graph in after.graphs] == [("read", "Read")]
    assert after.get_node("loose") == canvas.get_node("loose")
    assert after.get_node("step").graph_id == "read"


def test_only_the_named_graph_changes() -> None:
    note = CanvasNote(
        id="note-1",
        graph_id="read",
        position=GraphPoint(x=0, y=400),
        layout=GraphAnnotationLayout(width=200, height=80),
        text="Keep",
    )
    canvas = CanvasDocument(
        graphs=(READ, CanvasGraph(id="other", name="Other")),
        nodes=(
            _node("old", graph_id="read"),
            _node("neighbour", graph_id="other", x=900),
            _node("loose", x=1800),
        ),
        notes=(note,),
    )
    contents = CanvasDocument(nodes=(_node("new"),))

    after = replace_graph_contents(canvas, "read", contents)

    assert [node.id for node in after.members_of("read").nodes] == ["new"]
    assert after.get_node("neighbour") == canvas.get_node("neighbour")
    assert after.get_node("loose") == canvas.get_node("loose")
    assert after.graphs == canvas.graphs
    assert after.notes == (note,)


def test_a_step_that_stays_keeps_its_wires_to_the_outside() -> None:
    canvas = CanvasDocument(
        graphs=(READ,),
        nodes=(
            _node("source"),
            _node("kept", graph_id="read"),
            _node("gone", graph_id="read"),
            _node("reader"),
        ),
        edges=(
            _edge("source", "kept"),
            _edge("kept", "reader"),
            _edge("source", "gone"),
        ),
    )
    contents = CanvasDocument(nodes=(_node("kept"),))

    after = replace_graph_contents(canvas, "read", contents)

    assert [edge.id for edge in after.edges] == ["source-kept", "kept-reader"]


def test_an_input_the_new_contents_fill_drops_the_wire_from_outside() -> None:
    canvas = CanvasDocument(
        graphs=(READ,),
        nodes=(_node("source"), _node("step", graph_id="read")),
        edges=(_edge("source", "step"),),
    )
    contents = CanvasDocument(
        nodes=(_node("first"), _node("step")), edges=(_edge("first", "step"),)
    )

    after = replace_graph_contents(canvas, "read", contents)

    assert [edge.from_node for edge in after.edges] == ["first"]


def test_a_wire_from_outside_gets_a_plug_of_its_own() -> None:
    plug = GraphInputPlug(id="plug-0001", port="table")
    step = _node("step").model_copy(update={"input_plugs": (plug,)})
    canvas = CanvasDocument(
        graphs=(READ,),
        nodes=(_node("source"), step.model_copy(update={"graph_id": "read"})),
        edges=(_edge("source", "step", plug="plug-0001"),),
    )
    contents = CanvasDocument(
        nodes=(_node("first"), step),
        edges=(_edge("first", "step", plug="plug-0001"),),
    )

    after = replace_graph_contents(canvas, "read", contents)

    plugs = {edge.from_node: edge.to_plug for edge in after.edges}
    assert plugs == {"source": "plug-0002", "first": "plug-0001"}
    assert [item.id for item in after.get_node("step").input_plugs] == [
        "plug-0001",
        "plug-0002",
    ]


def test_writing_the_same_contents_twice_changes_nothing() -> None:
    contents = CanvasDocument(
        nodes=(_node("a"), _node("b")),
        edges=(_edge("a", "b"),),
        cards=(
            CanvasCard(
                id="card-1",
                position=GraphPoint(x=400, y=0),
                source=CardSourceOutput(node_id="b", port="table"),
            ),
        ),
    )
    once = replace_graph_contents(CanvasDocument(), "read", contents, name="Read")

    twice = replace_graph_contents(once, "read", contents, name="Read")

    assert twice == once


def test_a_step_that_stays_keeps_its_size_generation_and_place() -> None:
    standing = _node("step", graph_id="read", x=700).model_copy(
        update={"layout": GraphNodeLayout(width=420), "refresh_generation": 3}
    )
    canvas = CanvasDocument(graphs=(READ,), nodes=(standing,))
    contents = CanvasDocument(nodes=(_node("step"),))

    after = replace_graph_contents(
        canvas, "read", contents, keep_place_of=frozenset({"step"})
    )

    assert after.get_node("step") == standing


def test_an_id_used_elsewhere_on_the_canvas_is_refused() -> None:
    canvas = CanvasDocument(graphs=(READ,), nodes=(_node("step"),))
    contents = CanvasDocument(nodes=(_node("step"),))

    with pytest.raises(GraphBuilderError, match="'step' is already used outside"):
        replace_graph_contents(canvas, "read", contents)
