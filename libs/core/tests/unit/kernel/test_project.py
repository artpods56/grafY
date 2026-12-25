"""The Project document: Graphs and the calls between them.

Every document here is hand-built from the graph document value types so a test
moves exactly one thing: one call node, one name, one refresh generation. The
rules under test are ADR 0020's: the call relation is acyclic and a Graph with
callers cannot be removed. What a Graph exposes to its callers is derived, and
tested in ``test_interface.py``. No I/O, no clocks, no sleeps.
"""

from collections.abc import Mapping

import pytest
from pydantic import ValidationError

from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphNode,
    GraphNodeKind,
)
from grafy_core.kernel.project import (
    CALL_NODE_KIND,
    CallSite,
    DuplicateGraphError,
    GraphCallCycleError,
    GraphDefinition,
    GraphHasCallersError,
    MissingCalleeError,
    ProjectDocument,
    ProjectDocumentError,
    UnknownGraphError,
)
from grafy_testkit.kernel.builders import make_edge, make_node

# Graph and node builders


def call_node(
    node_id: str,
    callee: str,
    *,
    operator_version: int = 1,
    position: tuple[float, float] = (0.0, 100.0),
) -> GraphNode:
    return make_node(
        node_id,
        kind=CALL_NODE_KIND,
        operator_id=callee,
        operator_version=operator_version,
        position=position,
    )


def leaf(node_id: str = "leaf") -> GraphNode:
    return make_node(node_id)


def make_document(*nodes: GraphNode) -> GraphDocument:
    return GraphDocument(nodes=nodes)


def make_graph(
    graph_id: str = "g1",
    *nodes: GraphNode,
    name: str | None = None,
    refresh_generations: Mapping[str, int] | None = None,
) -> GraphDefinition:
    return GraphDefinition(
        id=graph_id,
        name=graph_id if name is None else name,
        document=make_document(*nodes),
        refresh_generations=dict(refresh_generations or {}),
    )


def simple_graph(
    graph_id: str = "g1",
    *,
    name: str | None = None,
    refresh_generations: Mapping[str, int] | None = None,
) -> GraphDefinition:
    """A Graph of two plain steps, which is all it takes to be callable."""
    return make_graph(
        graph_id,
        leaf(f"{graph_id}-first"),
        leaf(f"{graph_id}-leaf"),
        name=name,
        refresh_generations=refresh_generations,
    )


def caller_graph(
    graph_id: str, callee: str, *, node_id: str = "call"
) -> GraphDefinition:
    return make_graph(graph_id, leaf(f"{graph_id}-leaf"), call_node(node_id, callee))


# GraphDefinition


def test_graph_name_is_stripped_and_bounded() -> None:
    graph = make_graph(name="  Prep  ")
    assert graph.name == "Prep"

    with pytest.raises(ValidationError):
        make_graph(name="   ")
    with pytest.raises(ValidationError):
        make_graph(name="n" * 161)


@pytest.mark.parametrize("operator_id", ["graph.input", "graph.output"])
@pytest.mark.parametrize(
    ("kind", "version"), [("builtin", 1), ("builtin", 2), ("module", 1), ("call", 1)]
)
def test_graph_rejects_an_operator_that_used_to_declare_its_ports(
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
        make_graph("g1", node)

    assert (
        f"Graph g1 node in-a uses {operator_id}, which no longer exists. A Graph's "
        "inputs and outputs are the ports its steps leave open (ADR 0040)."
    ) in str(raised.value)


def test_graph_refresh_generations_must_name_a_node_and_be_non_negative() -> None:
    graph = simple_graph("g1", refresh_generations={"g1-leaf": 3})
    assert graph.refresh_generations == {"g1-leaf": 3}

    with pytest.raises(ValidationError, match="unknown node"):
        simple_graph("g1", refresh_generations={"ghost": 1})
    with pytest.raises(ValidationError, match="greater than or equal"):
        simple_graph("g1", refresh_generations={"g1-leaf": -1})


def test_graph_refresh_generations_serializes_as_a_plain_dict() -> None:
    graph = simple_graph("g1", refresh_generations={"g1-leaf": 2})
    assert graph.model_dump()["refresh_generations"] == {"g1-leaf": 2}


# ProjectDocument validation


def test_project_rejects_duplicate_graph_id() -> None:
    with pytest.raises(ValidationError, match="appears twice"):
        ProjectDocument(graphs=(simple_graph("g1"), simple_graph("g1", name="Other")))
    with pytest.raises(DuplicateGraphError, match="appears twice"):
        ProjectDocument(graphs=(simple_graph("g1"),)).add_graph(
            simple_graph("g1", name="Other")
        )


def test_project_rejects_duplicate_name_differing_only_in_case() -> None:
    first = simple_graph("g1", name="Daily load")
    second = simple_graph("g2", name="daily LOAD")
    with pytest.raises(ValidationError, match="is used by both"):
        ProjectDocument(graphs=(first, second))
    with pytest.raises(DuplicateGraphError, match="is used by both"):
        ProjectDocument(graphs=(first,)).add_graph(second)
    with pytest.raises(DuplicateGraphError):
        ProjectDocument(
            graphs=(first, simple_graph("g2", name="Nightly"))
        ).rename_graph("g2", " daily load ")


def test_project_rejects_a_call_to_a_graph_it_does_not_hold() -> None:
    with pytest.raises(ValidationError, match="calls unknown graph 'gone'"):
        ProjectDocument(graphs=(caller_graph("g1", "gone"),))
    with pytest.raises(
        MissingCalleeError, match="Graph g1 node call calls unknown graph 'gone'"
    ):
        ProjectDocument(graphs=()).add_graph(caller_graph("g1", "gone"))


def test_project_rejects_a_self_call() -> None:
    with pytest.raises(ValidationError, match="Graph call cycle: g1 -> g1"):
        ProjectDocument(graphs=(make_graph("g1", call_node("call", "g1")),))
    with pytest.raises(GraphCallCycleError, match="g1 -> g1"):
        ProjectDocument().add_graph(make_graph("g1", call_node("call", "g1")))


def test_project_rejects_a_two_graph_cycle() -> None:
    a_to_b = caller_graph("a", "b")
    b_to_a = caller_graph("b", "a")
    with pytest.raises(ValidationError, match="a -> b -> a"):
        ProjectDocument(graphs=(a_to_b, b_to_a))
    # The same loop reached one edit at a time: the command is refused, not
    # applied and reported.
    chain = ProjectDocument(graphs=(a_to_b, simple_graph("b")))
    with pytest.raises(GraphCallCycleError, match="a -> b -> a"):
        chain.replace_graph_document("b", make_document(call_node("call", "a")))


def test_project_rejects_a_three_graph_cycle() -> None:
    chain = ProjectDocument(
        graphs=(
            caller_graph("a", "b"),
            make_graph("b", call_node("call", "c")),
            simple_graph("c"),
        )
    )
    with pytest.raises(GraphCallCycleError, match="a -> b -> c -> a"):
        chain.replace_graph_document("c", make_document(call_node("call", "a")))


def test_project_allows_a_diamond_of_calls() -> None:
    project = ProjectDocument(
        graphs=(
            make_graph("a", call_node("call-b", "b"), call_node("call-c", "c")),
            make_graph("b", call_node("call-d", "d")),
            make_graph("c", call_node("call-d", "d")),
            simple_graph("d"),
        )
    )
    assert project.callees_of("a") == ("b", "c")
    assert project.callers_of("d") == (
        CallSite(graph_id="b", node_id="call-d"),
        CallSite(graph_id="c", node_id="call-d"),
    )


def test_project_rejects_a_call_node_at_the_wrong_version() -> None:
    graph = make_graph("g1", call_node("call", "callee", operator_version=2))
    with pytest.raises(ValidationError, match="operator_version 1"):
        ProjectDocument(graphs=(graph, simple_graph("callee")))
    with pytest.raises(ProjectDocumentError, match="must use operator_version 1"):
        ProjectDocument(graphs=(simple_graph("callee"),)).add_graph(graph)


# Mutations


def test_add_graph_leaves_the_original_alone() -> None:
    empty = ProjectDocument()
    with_callee = empty.add_graph(simple_graph("g2"))
    assert [graph.id for graph in empty.graphs] == []
    assert [graph.id for graph in with_callee.graphs] == ["g2"]

    with_caller = with_callee.add_graph(caller_graph("g1", "g2"))
    assert [graph.id for graph in with_callee.graphs] == ["g2"]
    assert [graph.id for graph in with_caller.graphs] == ["g2", "g1"]
    assert with_caller.get_graph("g1").name == "g1"
    # A caller cannot be placed before the Graph it calls exists.
    with pytest.raises(MissingCalleeError):
        empty.add_graph(caller_graph("g3", "g2"))


def test_rename_graph_keeps_everything_else() -> None:
    original = simple_graph("g1", refresh_generations={"g1-leaf": 4})
    project = ProjectDocument(graphs=(original,))
    renamed = project.rename_graph("g1", "  Daily load  ")
    assert renamed.get_graph("g1").name == "Daily load"
    assert renamed.get_graph("g1").document is original.document
    assert renamed.get_graph("g1").refresh_generations == {"g1-leaf": 4}
    assert project.get_graph("g1").name == "g1"
    with pytest.raises(UnknownGraphError):
        renamed.rename_graph("ghost", "Anything")


def test_replace_graph_document_drops_generations_for_removed_nodes() -> None:
    project = ProjectDocument(
        graphs=(simple_graph("g1", refresh_generations={"g1-leaf": 2, "g1-first": 5}),)
    )
    replacement = make_document(leaf("g1-first"), leaf("other"))
    updated = project.replace_graph_document("g1", replacement)
    assert updated.get_graph("g1").refresh_generations == {"g1-first": 5}
    assert project.get_graph("g1").refresh_generations == {"g1-leaf": 2, "g1-first": 5}


def test_replace_graph_document_that_would_close_a_cycle_is_refused() -> None:
    clean = ProjectDocument(
        graphs=(
            caller_graph("a", "b"),
            make_graph("b", call_node("call", "c")),
            simple_graph("c"),
        )
    )
    with pytest.raises(GraphCallCycleError, match="a -> b -> c -> a"):
        clean.replace_graph_document("c", make_document(call_node("call", "a")))
    # The refused edit left nothing behind: the chain still reads as it did.
    assert clean.callees_of("c") == ()
    with pytest.raises(UnknownGraphError):
        clean.replace_graph_document("ghost", make_document(leaf()))


def test_set_refresh_generation_moves_one_number() -> None:
    project = ProjectDocument(graphs=(simple_graph("g1"),))
    bumped = project.set_refresh_generation("g1", "g1-leaf", 1)
    assert bumped.get_graph("g1").refresh_generations == {"g1-leaf": 1}
    assert project.get_graph("g1").refresh_generations == {}
    again = bumped.set_refresh_generation("g1", "g1-leaf", 2)
    assert again.get_graph("g1").refresh_generations == {"g1-leaf": 2}
    assert bumped.get_graph("g1").refresh_generations == {"g1-leaf": 1}

    with pytest.raises(UnknownGraphError):
        project.set_refresh_generation("ghost", "g1-leaf", 1)
    with pytest.raises(ProjectDocumentError, match="has no node 'ghost'"):
        project.set_refresh_generation("g1", "ghost", 1)
    with pytest.raises(ProjectDocumentError, match="must not be negative"):
        project.set_refresh_generation("g1", "g1-leaf", -1)
    with pytest.raises(ProjectDocumentError, match="must be an integer"):
        project.set_refresh_generation("g1", "g1-leaf", True)  # type: ignore[arg-type]


def test_remove_graph_is_refused_while_a_caller_holds_it() -> None:
    project = ProjectDocument(
        graphs=(caller_graph("a", "b", node_id="call-b"), simple_graph("b"))
    )
    with pytest.raises(GraphHasCallersError) as raised:
        project.remove_graph("b")
    assert raised.value.callers == (CallSite(graph_id="a", node_id="call-b"),)
    assert "a/call-b" in str(raised.value)

    # The way out is to drop the call node first, then removal stands.
    caller = project.get_graph("a")
    unhooked = project.replace_graph_document(
        "a",
        make_document(leaf("a-leaf")),
    )
    assert caller.document.nodes[1].kind == CALL_NODE_KIND
    removed = unhooked.remove_graph("b")
    assert [graph.id for graph in removed.graphs] == ["a"]


def test_remove_graph_of_a_caller_loses_nothing_but_its_own_call() -> None:
    project = ProjectDocument(
        graphs=(
            make_graph("a", call_node("call-b", "b")),
            simple_graph("b"),
        )
    )
    removed = project.remove_graph("a")
    assert [graph.id for graph in removed.graphs] == ["b"]


def test_get_graph_and_lookups_answer_for_the_current_document() -> None:
    project = ProjectDocument(
        graphs=(
            make_graph("a", call_node("call-b", "b"), call_node("call-b2", "b")),
            make_graph("b", call_node("call-c", "c")),
            simple_graph("c"),
        )
    )
    assert project.get_graph("b").id == "b"
    with pytest.raises(UnknownGraphError, match="no graph 'ghost'"):
        project.get_graph("ghost")
    # Two calls of one Graph report the callee once, both callers separately.
    assert project.callees_of("a") == ("b",)
    assert project.callers_of("b") == (
        CallSite(graph_id="a", node_id="call-b"),
        CallSite(graph_id="a", node_id="call-b2"),
    )
    assert project.callers_of("a") == ()
    assert project.callees_of("c") == ()
    with pytest.raises(UnknownGraphError):
        project.callers_of("ghost")
    with pytest.raises(UnknownGraphError):
        project.callees_of("ghost")


# Storage shape


def test_project_round_trips_through_json() -> None:
    project = ProjectDocument(
        graphs=(
            GraphDefinition(
                id="a",
                name="a",
                document=GraphDocument(
                    nodes=(leaf("source"), call_node("call", "b"), leaf("sink")),
                    edges=(
                        make_edge("e-in", "source", "call"),
                        make_edge("e-out", "call", "sink", from_port="result@b-leaf"),
                    ),
                ),
                refresh_generations={"source": 3},
            ),
            simple_graph("b", name="Callee"),
        )
    )

    dumped = project.model_dump(mode="json")
    restored = ProjectDocument.model_validate(dumped)

    assert dumped["graphs"][0]["refresh_generations"] == {"source": 3}
    assert dumped["graphs"][0]["document"]["nodes"][1]["kind"] == CALL_NODE_KIND
    assert restored == project


def test_a_call_node_is_an_ordinary_saved_graph_node() -> None:
    node = GraphNode.model_validate(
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
