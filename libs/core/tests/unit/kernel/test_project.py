"""The canvas document: Graphs, their members and the calls between them.

Every document here is hand-built so a test moves exactly one thing: one call node,
one name, one membership. The rules under test are those of ADR 0020 and ADR 0041:
the call relation is acyclic, a Graph with callers cannot be removed, and an emptied
Graph keeps its frame. What a Graph exposes to its callers is derived, and tested in
``test_interface.py``. No I/O, no clocks, no sleeps.
"""

import pytest
from pydantic import ValidationError

from grafy_core.domain.graph_documents import (
    CanvasCard,
    CanvasEdge,
    CanvasNode,
    CanvasNote,
    CanvasOrigin,
    CardSourceOutput,
    GraphNodeKind,
    GraphPoint,
    GraphPresentationBinding,
    GraphPresentationBindingMapping,
    GraphPresentationCardLayout,
    GraphAnnotationLayout,
    ProjectView,
)
from grafy_core.kernel.project import (
    CALL_NODE_KIND,
    CanvasDocument,
    DuplicateGraphError,
    GraphCallCycleError,
    GraphHasCallersError,
    MissingCalleeError,
    ProjectDocumentError,
    UnknownGraphError,
    UnknownNodeError,
)
from grafy_testkit.kernel.builders import make_edge, make_node, make_origin
from libs.core.tests.unit.kernel.canvas_builders import (
    in_graph,
    make_call,
    make_graph,
)


def make_card(
    card_id: str,
    *,
    graph_id: str | None = None,
    source_node_id: str | None = None,
    position: tuple[float, float] = (0.0, 0.0),
) -> CanvasCard:
    return CanvasCard(
        id=card_id,
        graph_id=graph_id,
        position=GraphPoint(x=position[0], y=position[1]),
        layout=GraphPresentationCardLayout(width=300),
        source=(
            None
            if source_node_id is None
            else CardSourceOutput(node_id=source_node_id, port="result")
        ),
    )


def make_note(
    note_id: str,
    *,
    graph_id: str | None = None,
    position: tuple[float, float] = (0.0, 0.0),
) -> CanvasNote:
    return CanvasNote(
        id=note_id,
        graph_id=graph_id,
        position=GraphPoint(x=position[0], y=position[1]),
        layout=GraphAnnotationLayout(width=300, height=200),
        text="note",
        color="#4A7DFF",
    )


def chain_of_calls() -> CanvasDocument:
    """``a`` calls ``b``, which calls ``c``."""
    return CanvasDocument(
        graphs=(make_graph("a"), make_graph("b"), make_graph("c")),
        nodes=(
            *in_graph("a", make_call("call-b", "b")),
            *in_graph("b", make_call("call-c", "c")),
            *in_graph("c", make_node("leaf")),
        ),
    )


# Graphs


def test_graph_name_is_stripped_and_bounded() -> None:
    graph = make_graph("g1", name="  Prep  ")

    assert graph.name == "Prep"
    with pytest.raises(ValidationError):
        make_graph("g1", name="   ")
    with pytest.raises(ValidationError):
        make_graph("g1", name="n" * 161)


@pytest.mark.parametrize("operator_id", ["graph.input", "graph.output"])
@pytest.mark.parametrize(
    ("kind", "version"), [("builtin", 1), ("builtin", 2), ("module", 1), ("call", 1)]
)
def test_canvas_rejects_an_operator_that_used_to_declare_graph_ports(
    operator_id: str, kind: GraphNodeKind, version: int
) -> None:
    node = make_node(
        "in-a",
        kind=kind,
        operator_id=operator_id,
        operator_version=version,
        config={"public_name": "value"},
    )

    with pytest.raises(ValidationError) as raised:
        CanvasDocument(nodes=(node,))

    assert (
        f"Node in-a uses {operator_id}, which no longer exists. A Graph's inputs "
        "and outputs are the ports its steps leave open (ADR 0040)."
    ) in str(raised.value)


def test_canvas_rejects_a_duplicate_graph_id() -> None:
    first, second = make_graph("g1"), make_graph("g1", name="Other")

    with pytest.raises(ValidationError, match="appears twice"):
        CanvasDocument(graphs=(first, second))
    with pytest.raises(DuplicateGraphError, match="appears twice"):
        CanvasDocument(graphs=(first,)).add_graph(second)


def test_canvas_rejects_a_graph_name_differing_only_in_case() -> None:
    first = make_graph("g1", name="Daily load")
    second = make_graph("g2", name="daily LOAD")

    with pytest.raises(ValidationError, match="is used by both"):
        CanvasDocument(graphs=(first, second))
    with pytest.raises(DuplicateGraphError, match="is used by both"):
        CanvasDocument(graphs=(first,)).add_graph(second)
    with pytest.raises(DuplicateGraphError):
        CanvasDocument(graphs=(first, make_graph("g2", name="Nightly"))).rename_graph(
            "g2", " daily load "
        )


@pytest.mark.parametrize(
    ("document", "message"),
    [
        (
            {"nodes": in_graph("ghost", make_node("n1"))},
            "Node n1 belongs to unknown graph 'ghost'",
        ),
        (
            {"cards": (make_card("card-1", graph_id="ghost"),)},
            "Card card-1 belongs to unknown graph 'ghost'",
        ),
        (
            {"notes": (make_note("note-1", graph_id="ghost"),)},
            "Note note-1 belongs to unknown graph 'ghost'",
        ),
    ],
)
def test_a_member_must_name_a_graph_of_this_canvas(
    document: dict[str, object], message: str
) -> None:
    with pytest.raises(ValidationError, match=message):
        CanvasDocument.model_validate(document)


# Calls


def test_canvas_rejects_a_call_to_a_graph_it_does_not_hold() -> None:
    call = make_call("call", "gone")

    with pytest.raises(ValidationError, match="Node call calls unknown graph 'gone'"):
        CanvasDocument(nodes=(call,))
    with pytest.raises(MissingCalleeError, match="calls unknown graph 'gone'"):
        CanvasDocument().with_changes(nodes=(call,))


def test_canvas_rejects_a_self_call() -> None:
    nodes = in_graph("g1", make_call("call", "g1"))

    with pytest.raises(ValidationError, match="Graph call cycle: g1 -> g1"):
        CanvasDocument(graphs=(make_graph("g1"),), nodes=nodes)
    with pytest.raises(GraphCallCycleError, match="g1 -> g1"):
        CanvasDocument(graphs=(make_graph("g1"),)).with_changes(nodes=nodes)


def test_a_loose_call_node_closes_no_cycle() -> None:
    canvas = chain_of_calls()

    placed = canvas.with_changes(nodes=(*canvas.nodes, make_call("loose", "a")))

    assert placed.callers_of("a") == (placed.get_node("loose"),)


def test_moving_a_call_into_the_graph_it_runs_is_refused() -> None:
    canvas = chain_of_calls()
    canvas = canvas.with_changes(nodes=(*canvas.nodes, make_call("loose", "a")))

    with pytest.raises(GraphCallCycleError, match="a -> b -> c -> a"):
        canvas.assign_to_graph("c", node_ids={"loose"})


def test_canvas_allows_a_diamond_of_calls() -> None:
    canvas = CanvasDocument(
        graphs=tuple(make_graph(graph_id) for graph_id in "abcd"),
        nodes=(
            *in_graph("a", make_call("a-b", "b"), make_call("a-c", "c")),
            *in_graph("b", make_call("b-d", "d")),
            *in_graph("c", make_call("c-d", "d")),
        ),
    )

    assert canvas.callees_of("a") == ("b", "c")
    assert [node.id for node in canvas.callers_of("d")] == ["b-d", "c-d"]


def test_canvas_rejects_a_call_node_at_the_wrong_version() -> None:
    call = make_node(
        "call", kind=CALL_NODE_KIND, operator_id="callee", operator_version=2
    )
    canvas = CanvasDocument(graphs=(make_graph("callee"),))

    with pytest.raises(ProjectDocumentError, match="must use operator_version 1"):
        canvas.with_changes(nodes=(call,))


def test_callers_and_callees_answer_for_the_current_document() -> None:
    canvas = chain_of_calls()
    canvas = canvas.with_changes(
        nodes=(*canvas.nodes, *in_graph("a", make_call("call-b2", "b")))
    )

    # Two calls of one Graph report the callee once, both callers separately.
    assert canvas.callees_of("a") == ("b",)
    assert [node.id for node in canvas.callers_of("b")] == ["call-b", "call-b2"]
    assert canvas.callers_of("a") == ()
    assert canvas.callees_of("c") == ()
    with pytest.raises(UnknownGraphError, match="no graph 'ghost'"):
        canvas.callers_of("ghost")
    with pytest.raises(UnknownGraphError):
        canvas.callees_of("ghost")


# Editing Graphs


def test_add_graph_leaves_the_original_alone() -> None:
    empty = CanvasDocument()

    added = empty.add_graph(make_graph("g1"))

    assert empty.graphs == ()
    assert added.get_graph("g1").name == "g1"


def test_rename_graph_keeps_everything_else() -> None:
    canvas = CanvasDocument(
        graphs=(make_graph("g1"),), nodes=in_graph("g1", make_node("leaf"))
    )

    renamed = canvas.rename_graph("g1", "  Daily load  ")

    assert renamed.get_graph("g1").name == "Daily load"
    assert renamed.nodes == canvas.nodes
    assert canvas.get_graph("g1").name == "g1"
    with pytest.raises(UnknownGraphError):
        renamed.rename_graph("ghost", "Anything")


def test_a_graph_that_loses_its_last_member_keeps_its_frame() -> None:
    canvas = CanvasDocument(
        graphs=(make_graph("g1"), make_graph("g2")),
        nodes=in_graph("g1", make_node("leaf", position=(500.0, 300.0))),
        cards=(make_card("card-1", graph_id="g1", position=(400.0, 700.0)),),
    )

    emptied = canvas.assign_to_graph("g2", node_ids={"leaf"}, card_ids={"card-1"})

    assert emptied.get_graph("g1").empty_position == GraphPoint(x=350.0, y=225.0)
    assert emptied.members_of("g2").ids == ("leaf", "card-1")


def test_a_graph_with_a_member_left_keeps_no_empty_position() -> None:
    canvas = CanvasDocument(
        graphs=(make_graph("g1"),),
        nodes=in_graph("g1", make_node("first"), make_node("second")),
    )

    moved = canvas.assign_to_graph(None, node_ids={"first"})

    assert moved.get_graph("g1").empty_position is None
    assert moved.get_node("first").graph_id is None


def test_remove_graph_is_refused_while_a_caller_holds_it() -> None:
    canvas = chain_of_calls()

    with pytest.raises(GraphHasCallersError, match="call-b") as raised:
        canvas.remove_graph("b")

    assert raised.value.caller_node_ids == ("call-b",)


def test_remove_graph_takes_its_members_along() -> None:
    canvas = chain_of_calls()

    removed = canvas.remove_items(node_ids={"call-b"}).remove_graph("b")

    assert [graph.id for graph in removed.graphs] == ["a", "c"]
    assert [node.id for node in removed.nodes] == ["leaf"]


def test_dissolve_graph_leaves_its_members_loose() -> None:
    canvas = CanvasDocument(
        graphs=(make_graph("g1"),),
        nodes=in_graph("g1", make_node("leaf")),
        cards=(make_card("card-1", graph_id="g1"),),
        notes=(make_note("note-1", graph_id="g1"),),
    )

    loose = canvas.dissolve_graph("g1")

    assert loose.graphs == ()
    assert loose.get_node("leaf").graph_id is None
    assert loose.cards[0].graph_id is None
    assert loose.notes[0].graph_id is None


def test_dissolve_graph_is_refused_while_a_caller_holds_it() -> None:
    with pytest.raises(GraphHasCallersError):
        chain_of_calls().dissolve_graph("c")


# Editing nodes


def test_set_refresh_generation_moves_one_number() -> None:
    canvas = CanvasDocument(nodes=(make_node("leaf"), make_node("other")))

    bumped = canvas.set_refresh_generation("leaf", 2)

    assert bumped.get_node("leaf").refresh_generation == 2
    assert bumped.get_node("other").refresh_generation == 0
    assert canvas.get_node("leaf").refresh_generation == 0


def test_set_refresh_generation_refuses_what_is_no_generation() -> None:
    canvas = CanvasDocument(nodes=(make_node("leaf"),))

    with pytest.raises(UnknownNodeError, match="no node 'ghost'"):
        canvas.set_refresh_generation("ghost", 1)
    with pytest.raises(ProjectDocumentError, match="must not be negative"):
        canvas.set_refresh_generation("leaf", -1)
    with pytest.raises(ProjectDocumentError, match="must be an integer"):
        canvas.set_refresh_generation("leaf", True)


def test_removing_a_node_takes_its_wires_and_empties_its_cards() -> None:
    view = ProjectView.model_validate(
        {
            "id": "view-1",
            "title": "Both",
            "root": {
                "kind": "split",
                "id": "split-1",
                "axis": "row",
                "first": {"kind": "leaf", "pane_id": "pane-1"},
                "second": {"kind": "leaf", "pane_id": "pane-2"},
            },
            "panes": [
                {
                    "id": "pane-1",
                    "source": {
                        "kind": "output",
                        "node_id": "gone",
                        "port": "result",
                    },
                },
                {
                    "id": "pane-2",
                    "source": {
                        "kind": "output",
                        "node_id": "kept",
                        "port": "result",
                    },
                },
            ],
        }
    )
    canvas = CanvasDocument(
        nodes=(make_node("gone"), make_node("kept")),
        edges=(make_edge("e1", "gone", "kept"),),
        origins=(make_origin("o1", "gone"),),
        cards=(make_card("card-1", source_node_id="gone"),),
        views=(view,),
    )

    removed = canvas.remove_items(node_ids={"gone"})

    assert [node.id for node in removed.nodes] == ["kept"]
    assert removed.edges == ()
    assert removed.origins == ()
    assert [(card.id, card.source) for card in removed.cards] == [("card-1", None)]
    assert [pane.id for pane in removed.views[0].panes] == ["pane-2"]


def test_removing_a_card_takes_its_bindings_and_leaves_what_it_handed_over() -> None:
    origin = CanvasOrigin.model_validate(
        {
            **make_origin("o1", "step").model_dump(mode="json"),
            "source_card_ids": ["card-1"],
        }
    )
    canvas = CanvasDocument(
        nodes=(make_node("step"),),
        origins=(origin,),
        cards=(make_card("card-1"), make_card("card-2")),
        bindings=(
            GraphPresentationBinding(
                id="card-binding-1",
                source_card_id="card-1",
                target_card_id="card-2",
                mappings=(
                    GraphPresentationBindingMapping(
                        source_field="id", target_field="id"
                    ),
                ),
                effects=("filter",),
            ),
        ),
    )

    removed = canvas.remove_items(card_ids={"card-1"})

    assert removed.bindings == ()
    assert removed.origins[0].value == origin.value
    assert removed.origins[0].source_card_ids == (None,)


# Wiring


def test_two_enabled_wires_on_one_port_stay_readable() -> None:
    """The Run refuses them with a reason; the document must still open."""
    canvas = CanvasDocument(
        nodes=(make_node("a"), make_node("b"), make_node("target")),
        edges=(make_edge("e1", "a", "target"), make_edge("e2", "b", "target")),
    )

    assert [edge.id for edge in canvas.edges] == ["e1", "e2"]


def test_an_origin_on_a_wired_input_is_refused() -> None:
    with pytest.raises(ValidationError, match="is already satisfied by e1"):
        CanvasDocument(
            nodes=(make_node("a"), make_node("target")),
            edges=(make_edge("e1", "a", "target"),),
            origins=(make_origin("o1", "target"),),
        )


def test_a_dead_owner_of_an_origin_is_cleared_when_the_canvas_is_read() -> None:
    raw = {
        "nodes": [make_node("step").model_dump(mode="json")],
        "origins": [
            {
                **make_origin("o1", "step").model_dump(mode="json"),
                "source_card_ids": ["card-gone"],
            }
        ],
    }

    canvas = CanvasDocument.model_validate(raw)

    assert canvas.origins[0].source_card_ids == (None,)


def test_an_origin_is_a_constant_unless_it_says_it_is_an_example() -> None:
    constant = make_origin("o1", "step")
    example = CanvasOrigin.model_validate(
        {**constant.model_dump(mode="json"), "role": "example"}
    )

    assert constant.role == "constant"
    assert example.role == "example"


# Storage shape


def test_canvas_round_trips_through_json() -> None:
    canvas = CanvasDocument(
        graphs=(make_graph("b", name="Callee"),),
        nodes=(
            make_node("source").model_copy(update={"refresh_generation": 3}),
            make_call("call", "b"),
            make_node("sink"),
            *in_graph("b", make_node("leaf")),
        ),
        edges=(
            make_edge("e-in", "source", "call"),
            make_edge(
                "e-out", "call", "sink", from_port="result", collection_mode="map"
            ),
        ),
    )

    dumped = canvas.model_dump(mode="json")
    restored = CanvasDocument.model_validate(dumped)

    assert dumped["schema_version"] == 8
    assert dumped["nodes"][0]["refresh_generation"] == 3
    assert dumped["nodes"][3]["graph_id"] == "b"
    assert restored == canvas


def test_an_older_document_is_not_read_as_this_one() -> None:
    with pytest.raises(ValidationError):
        CanvasDocument.model_validate({"schema_version": 7, "graphs": []})


def test_a_call_node_is_an_ordinary_saved_node() -> None:
    node = CanvasNode.model_validate(
        {
            "kind": CALL_NODE_KIND,
            "id": "call",
            "operator_id": "b",
            "operator_version": 1,
            "position": {"x": 0, "y": 0},
        }
    )

    assert node.kind == CALL_NODE_KIND
    assert node.config == {}


def test_an_edge_keeps_its_collection_mode() -> None:
    edge = CanvasEdge.model_validate(
        make_edge("e1", "a", "b", collection_mode="map").model_dump(mode="json")
    )

    assert edge.collection_mode == "map"
