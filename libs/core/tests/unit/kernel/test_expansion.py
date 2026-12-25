"""Instance expansion of a Project Graph with call nodes inlined (ADR 0020, ADR 0040).

Every Project below is hand-built via the kernel test builders, so a test moves
exactly one thing: one edge, one origin, one disabled flag, one callee config. The
end-to-end cases pin the ADR 0020 claim that two calls of one Graph fed with the
same inputs share one computation: expansion, ``compute_fingerprints``,
``plan_run`` and the scheduler run for real against ``InMemoryResultStore`` and a
fake runner that logs every call. No I/O, no clocks, no sleeps.
"""

from collections.abc import Mapping, Sequence

import pytest
from grafy_core.artifacts import ArtifactRef, ArtifactTypeKey
from grafy_core.contracts.services import ServiceContractKey
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.graph_documents import (
    GraphDocument,
    GraphEdge,
    GraphNode,
    GraphOrigin,
)
from grafy_core.kernel.expansion import (
    ExpansionError,
    broken_connections,
    expand_graph,
)
from grafy_core.kernel.fingerprints import compute_fingerprints
from grafy_core.kernel.instances import (
    BrokenConnection,
    ExpandedGraph,
    InstanceInput,
    InstanceKey,
)
from grafy_core.kernel.memory_results import InMemoryResultStore
from grafy_core.kernel.planning import plan_run
from grafy_core.kernel.project import (
    CALL_NODE_KIND,
    GraphDefinition,
    ProjectDocument,
    ProjectDocumentError,
    UnknownGraphError,
)
from grafy_core.kernel.scheduler import ComputationRequest, RunPlan, build_scheduler
from grafy_core.nodes import (
    ArtifactTypeVariable,
    InputPortSpec,
    OutputPortSpec,
    PortShape,
)
from grafy_testkit.kernel.builders import (
    ARTIFACT_ID_ONE,
    FakeFacts,
    FakeOperator,
    FakePorts,
    make_bindings,
    make_edge,
    make_node,
    make_origin,
    make_plugs,
)

PROJECT = "proj"

NUMBER = ArtifactTypeKey(id="scalar.integer", schema_version=1)
ENGINE = ServiceContractKey("test.engine", 1)
T = ArtifactTypeVariable("T")
U = ArtifactTypeVariable("U")


def _input(name: str) -> InputPortSpec:
    return InputPortSpec(name=name, accepts=NUMBER, required=False)


def _output(name: str) -> OutputPortSpec:
    return OutputPortSpec(name=name, produces=NUMBER)


PORTS = FakePorts(
    {
        "value.integer": FakeOperator(
            "Number", inputs=(_input("value"),), outputs=(_output("result"),)
        ),
        "dbl.f": FakeOperator("Double", inputs=(_input("x"),), outputs=(_output("r"),)),
        "join": FakeOperator(
            "Join", inputs=(_input("a"), _input("b")), outputs=(_output("joined"),)
        ),
        "split": FakeOperator("Split", outputs=(_output("low"), _output("high"))),
        "collect": FakeOperator(
            "Collect",
            inputs=(
                InputPortSpec(
                    name="items", accepts=T, variadic=True, instance_plugs=True
                ),
            ),
            outputs=(OutputPortSpec(name="list", produces=T, shape=PortShape.MANY),),
        ),
        "pair": FakeOperator(
            "Pair",
            inputs=(
                InputPortSpec(name="right", accepts=U),
                InputPortSpec(name="left", accepts=T),
            ),
        ),
        "convert": FakeOperator(
            "Convert",
            inputs=(InputPortSpec(name="value", accepts=T),),
            outputs=(OutputPortSpec(name="value", produces=U),),
        ),
        "engine": FakeOperator(
            "Engine",
            outputs=(
                OutputPortSpec(
                    name="engine",
                    produces=None,
                    kind="service",
                    service_contracts=(ENGINE,),
                ),
            ),
        ),
        "ask": FakeOperator(
            "Ask",
            inputs=(
                InputPortSpec(
                    name="engine",
                    accepts=None,
                    kind="service",
                    service_contracts=(ENGINE,),
                ),
            ),
            outputs=(_output("answer"),),
        ),
    }
)


def key(
    graph_id: str,
    node_id: str,
    call_path: Sequence[str] = (),
) -> InstanceKey:
    return InstanceKey(PROJECT, graph_id, tuple(call_path), node_id)


def call_node(
    node_id: str,
    callee: str,
    *,
    plugs: Sequence[tuple[str, str]] = (),
    bindings: Sequence[tuple[str, str, int]] = (),
) -> GraphNode:
    return make_node(
        node_id,
        kind=CALL_NODE_KIND,
        operator_id=callee,
        plugs=plugs,
        bindings=bindings,
    )


def graph(
    graph_id: str,
    nodes: Sequence[GraphNode],
    edges: Sequence[GraphEdge] = (),
    origins: Sequence[GraphOrigin] = (),
    refresh: Mapping[str, int] | None = None,
) -> GraphDefinition:
    return GraphDefinition(
        id=graph_id,
        name=f"Graph {graph_id}",
        document=GraphDocument(
            nodes=tuple(nodes),
            edges=tuple(edges),
            origins=tuple(origins),
        ),
        refresh_generations=dict(refresh or {}),
    )


def double_graph(
    *,
    f_config: Mapping[str, object] | None = None,
    f_position: tuple[float, float] = (0.0, 0.0),
    held: bool = False,
    refresh: Mapping[str, int] | None = None,
) -> GraphDefinition:
    """The reusable callee: one step ``f`` with ``x`` and ``r`` open."""
    return graph(
        "double",
        [
            make_node(
                "f",
                operator_id="dbl.f",
                config={"mult": 2} if f_config is None else dict(f_config),
                position=f_position,
            )
        ],
        origins=[make_origin("od", "f", to_port="x")] if held else (),
        refresh=refresh,
    )


def expand(*graphs: GraphDefinition, target: str = "main") -> ExpandedGraph:
    return expand_graph(
        ProjectDocument(graphs=graphs), target, project_id=PROJECT, ports=PORTS
    )


def feeders(expanded: ExpandedGraph, target: InstanceKey) -> list[tuple[str, ...]]:
    """What feeds an instance: ``(graph/node, from_port, to_port)`` per connection."""
    return [
        (
            "/".join((*connection.source.call_path, connection.source.node_id)),
            connection.edge.from_port,
            connection.edge.to_port,
        )
        for connection in expanded.instances[target].connections
    ]


# A Graph without calls


def test_plain_graph_matches_the_document_and_needs_no_resolver() -> None:
    origin = make_origin("o1", "t", to_port="base")
    edge = make_edge("e1", "s", "t")
    main = graph("main", [make_node("s"), make_node("t")], [edge], [origin])

    expanded = expand_graph(ProjectDocument(graphs=(main,)), "main", project_id=PROJECT)

    assert expanded.project_id == PROJECT
    assert expanded.graph_id == "main"
    assert expanded.order == (key("main", "s"), key("main", "t"))
    assert list(expanded.instances) == list(expanded.order)
    target = expanded.instances[key("main", "t")]
    assert [(c.source, c.edge) for c in target.connections] == [
        (key("main", "s"), edge)
    ]
    assert target.origins == (origin,)
    assert expanded.instances[key("main", "s")].node is main.document.nodes[0]
    assert expanded.calls == {}


def test_a_call_node_without_a_resolver_is_refused() -> None:
    project = ProjectDocument(
        graphs=(graph("main", [call_node("c", "double")]), double_graph())
    )

    with pytest.raises(ExpansionError, match="with call nodes needs a port resolver"):
        expand_graph(project, "main", project_id=PROJECT)


# Edges through a call


def test_an_edge_through_a_call_connects_the_inner_node_directly() -> None:
    main = graph(
        "main",
        [make_node("s"), call_node("c", "double"), make_node("sink")],
        [
            make_edge(
                "e-in",
                "s",
                "c",
                to_port="x",
                collection_mode="map",
                projection=("field",),
                conversion=(("to_number", 1),),
            ),
            make_edge("e-out", "c", "sink", from_port="r"),
        ],
    )

    expanded = expand(main, double_graph())

    inner = key("double", "f", ("c",))
    assert set(expanded.instances) == {key("main", "s"), key("main", "sink"), inner}
    (incoming,) = expanded.instances[inner].connections
    assert incoming.source == key("main", "s")
    # The transport travels as written; only the ports are the inner node's.
    assert incoming.edge == main.document.edges[0]
    (outgoing,) = expanded.instances[key("main", "sink")].connections
    assert outgoing.source == inner
    assert (outgoing.edge.id, outgoing.edge.from_port) == ("e-out", "r")


def test_a_qualified_name_is_rewritten_to_the_inner_port() -> None:
    callee = graph(
        "callee",
        [make_node("one", operator_id="dbl.f"), make_node("two", operator_id="dbl.f")],
    )
    main = graph(
        "main",
        [make_node("s"), call_node("c", "callee"), make_node("sink")],
        [
            make_edge("e-in", "s", "c", to_port="x@two"),
            make_edge("e-out", "c", "sink", from_port="r@one"),
        ],
    )

    expanded = expand(main, callee)

    assert feeders(expanded, key("callee", "two", ("c",))) == [("s", "result", "x")]
    assert feeders(expanded, key("callee", "one", ("c",))) == []
    assert feeders(expanded, key("main", "sink")) == [("c/one", "r", "value")]


def test_nested_calls_give_one_connection_between_the_real_ends() -> None:
    middle = graph("middle", [call_node("inner", "double")])
    outer = graph("outer", [call_node("mid", "middle")])
    main = graph(
        "main",
        [make_node("s"), call_node("c", "outer"), make_node("sink")],
        [
            make_edge("e-in", "s", "c", to_port="x"),
            make_edge("e-out", "c", "sink", from_port="r"),
        ],
    )

    expanded = expand(main, outer, middle, double_graph())

    leaf = key("double", "f", ("c", "mid", "inner"))
    assert set(expanded.instances) == {key("main", "s"), leaf, key("main", "sink")}
    assert feeders(expanded, leaf) == [("s", "result", "x")]
    assert feeders(expanded, key("main", "sink")) == [("c/mid/inner/f", "r", "value")]


def test_a_call_wired_to_a_call_connects_leaf_to_leaf() -> None:
    main = graph(
        "main",
        [call_node("c1", "double"), call_node("c2", "double")],
        [make_edge("e-chain", "c1", "c2", from_port="r", to_port="x")],
    )

    expanded = expand(main, double_graph())

    assert feeders(expanded, key("double", "f", ("c2",))) == [("c1/f", "r", "x")]


def test_a_call_output_fanned_out_reads_one_instance() -> None:
    main = graph(
        "main",
        [call_node("c", "double"), make_node("join", operator_id="join")],
        [
            make_edge("e1", "c", "join", from_port="r", to_port="a"),
            make_edge("e2", "c", "join", from_port="r", to_port="b"),
        ],
    )

    expanded = expand(main, double_graph())

    assert feeders(expanded, key("main", "join")) == [
        ("c/f", "r", "a"),
        ("c/f", "r", "b"),
    ]


def test_a_diamond_of_calls_places_the_shared_callee_once_per_path() -> None:
    left = graph("left", [call_node("inner", "double")])
    right = graph("right", [call_node("inner", "double")])
    main = graph("main", [call_node("l", "left"), call_node("r", "right")])

    expanded = expand(main, left, right, double_graph())

    assert set(expanded.instances) == {
        key("double", "f", ("l", "inner")),
        key("double", "f", ("r", "inner")),
    }


def test_connections_onto_unknown_call_ports_are_kept_apart_as_broken() -> None:
    main = graph(
        "main",
        [make_node("s"), call_node("c", "double"), make_node("sink")],
        [
            make_edge("e-bad-in", "s", "c", to_port="nope"),
            make_edge("e-bad-out", "c", "sink", from_port="nope"),
        ],
        [make_origin("o-bad", "c", to_port="nowhere")],
    )

    expanded = expand(main, double_graph())

    assert expanded.instances[key("double", "f", ("c",))].connections == ()
    assert expanded.instances[key("double", "f", ("c",))].origins == ()
    assert expanded.instances[key("main", "sink")].connections == ()
    call = key("main", "c")
    sink = key("main", "sink")
    assert expanded.broken == (
        BrokenConnection(call, "double", "input", "nope", call, None),
        BrokenConnection(
            call, "double", "output", "nope", sink, InstanceInput(sink, "value", None)
        ),
        BrokenConnection(call, "double", "input", "nowhere", call, None),
    )


def _broken_ports(expanded: ExpandedGraph, *targets: InstanceKey) -> list[str]:
    return [broken.port for broken in broken_connections(expanded, targets)]


def test_a_lost_call_input_reaches_the_call_its_insides_and_what_reads_them() -> None:
    main = graph(
        "main",
        [
            make_node("s"),
            call_node("c", "middle"),
            make_node("sink"),
            make_node("after"),
            make_node("apart"),
        ],
        [
            make_edge("e-bad", "s", "c", to_port="gone"),
            make_edge("e-out", "c", "sink", from_port="r"),
            make_edge("e-after", "sink", "after"),
            make_edge("e-apart", "s", "apart"),
        ],
    )
    middle = graph("middle", [call_node("inner", "double")])

    expanded = expand(main, middle, double_graph())

    assert _broken_ports(expanded, key("main", "c")) == ["gone"]
    assert _broken_ports(expanded, key("middle", "inner", ("c",))) == ["gone"]
    assert _broken_ports(expanded, key("double", "f", ("c", "inner"))) == ["gone"]
    assert _broken_ports(expanded, key("main", "after")) == ["gone"]
    assert _broken_ports(expanded, key("main", "s"), key("main", "apart")) == []


def test_a_lost_call_output_reaches_its_reader_and_not_the_call() -> None:
    main = graph(
        "main",
        [call_node("c", "double"), make_node("sink"), make_node("after")],
        [
            make_edge("e-bad", "c", "sink", from_port="gone"),
            make_edge("e-after", "sink", "after"),
        ],
    )

    expanded = expand(main, double_graph())

    assert _broken_ports(expanded, key("main", "after")) == ["gone"]
    assert _broken_ports(expanded, key("main", "c")) == []


def test_a_lost_output_read_by_another_call_reaches_that_calls_insides() -> None:
    main = graph(
        "main",
        [call_node("c", "double"), call_node("d", "double")],
        [make_edge("e-bad", "c", "d", from_port="gone", to_port="x")],
    )

    expanded = expand(main, double_graph())

    inner = key("double", "f", ("d",))
    assert expanded.broken[0].slot == InstanceInput(inner, "x", None)
    assert _broken_ports(expanded, inner) == ["gone"]
    assert _broken_ports(expanded, key("main", "d")) == ["gone"]
    assert _broken_ports(expanded, key("main", "c")) == []


def test_a_call_id_that_starts_a_deeper_path_is_not_taken_for_it() -> None:
    main = graph(
        "main",
        [make_node("s"), call_node("c", "double"), call_node("c2", "double")],
        [make_edge("e-bad", "s", "c", to_port="gone")],
    )

    expanded = expand(main, double_graph())

    assert _broken_ports(expanded, key("main", "c2")) == []


def test_a_disabled_connection_onto_a_lost_port_is_not_broken() -> None:
    main = graph(
        "main",
        [make_node("s"), call_node("c", "double"), make_node("sink")],
        [
            make_edge("e-in", "s", "c", to_port="gone", enabled=False),
            make_edge("e-out", "c", "sink", from_port="gone", enabled=False),
        ],
    )

    expanded = expand(main, double_graph())

    assert expanded.broken == ()


def test_a_disabled_edge_supplies_nothing() -> None:
    main = graph(
        "main",
        [make_node("s"), call_node("c", "double")],
        [make_edge("e1", "s", "c", to_port="x", enabled=False)],
    )

    expanded = expand(main, double_graph())

    assert expanded.instances[key("double", "f", ("c",))].connections == ()


def test_an_engine_wired_into_a_call_is_read_from_the_real_provider() -> None:
    callee = graph("callee", [make_node("ask", operator_id="ask")])
    main = graph(
        "main",
        [make_node("engine", operator_id="engine"), call_node("c", "callee")],
        [make_edge("e", "engine", "c", from_port="engine", to_port="engine")],
    )

    expanded = expand(main, callee)

    assert feeders(expanded, key("callee", "ask", ("c",))) == [
        ("engine", "engine", "engine")
    ]


# Origins


def test_an_origin_on_a_call_port_moves_to_the_inner_node() -> None:
    origin = make_origin("o1", "c", to_port="x", conversion=(("to_number", 1),))
    main = graph("main", [call_node("c", "double")], [], [origin])

    expanded = expand(main, double_graph())

    (placed,) = expanded.instances[key("double", "f", ("c",))].origins
    assert placed == origin.model_copy(update={"to_node": "f"})


def test_a_value_held_in_the_callee_is_fixed_for_its_callers() -> None:
    main = graph(
        "main",
        [make_node("s"), call_node("c", "double")],
        [make_edge("e1", "s", "c", to_port="x")],
    )

    expanded = expand(main, double_graph(held=True))

    inner = expanded.instances[key("double", "f", ("c",))]
    assert [origin.id for origin in inner.origins] == ["od"]
    assert inner.connections == ()


# Lists and types a call node supplies


def _collecting(
    *,
    plugs: Sequence[tuple[str, str]] = (),
    bindings: Sequence[tuple[str, str, int]] = (),
    origins: Sequence[GraphOrigin] = (),
) -> GraphDefinition:
    return graph(
        "collecting",
        [make_node("collect", operator_id="collect", plugs=plugs, bindings=bindings)],
        origins=origins,
    )


def test_a_call_that_feeds_a_list_hands_over_its_plugs() -> None:
    main = graph(
        "main",
        [
            make_node("s"),
            call_node("c", "collecting", plugs=[("late", "items"), ("early", "items")]),
        ],
        [make_edge("e", "s", "c", to_port="items", to_plug="early")],
        [make_origin("o", "c", to_port="items", to_plug="late")],
    )

    expanded = expand(main, _collecting(plugs=[("own", "items")]))

    inner = expanded.instances[key("collecting", "collect", ("c",))]
    assert inner.node.input_plugs == make_plugs(
        ("items#1", "items"), ("items#2", "items")
    )
    assert [origin.to_plug for origin in inner.origins] == ["items#1"]
    assert [connection.edge.to_plug for connection in inner.connections] == ["items#2"]


def test_a_list_fed_two_levels_up_is_numbered_for_the_leaf() -> None:
    wrapper = graph(
        "wrapper", [call_node("inner", "collecting", plugs=[("unused", "items")])]
    )
    main = graph(
        "main",
        [make_node("s"), call_node("c", "wrapper", plugs=[("p", "items")])],
        [make_edge("e", "s", "c", to_port="items", to_plug="p")],
    )

    expanded = expand(main, wrapper, _collecting())

    leaf = expanded.instances[key("collecting", "collect", ("c", "inner"))]
    assert leaf.node.input_plugs == make_plugs(("items#1", "items"))
    assert [connection.edge.to_plug for connection in leaf.connections] == ["items#1"]


def test_a_list_nobody_feeds_keeps_its_own_plugs() -> None:
    main = graph("main", [call_node("c", "collecting", plugs=[("p", "items")])])
    callee = _collecting(plugs=[("own", "items")])

    expanded = expand(main, callee)

    inner = expanded.instances[key("collecting", "collect", ("c",))]
    assert inner.node is callee.document.nodes[0]


def test_plugs_for_a_list_the_callee_closed_are_ignored() -> None:
    main = graph(
        "main",
        [make_node("s"), call_node("c", "collecting", plugs=[("p", "items")])],
        [make_edge("e", "s", "c", to_port="items", to_plug="p")],
    )
    callee = _collecting(
        plugs=[("own", "items")],
        origins=[make_origin("o", "collect", to_port="items", to_plug="own")],
    )

    expanded = expand(main, callee)

    inner = expanded.instances[key("collecting", "collect", ("c",))]
    assert inner.node is callee.document.nodes[0]
    assert inner.connections == ()


def test_two_calls_with_equal_lists_share_a_fingerprint() -> None:
    main = graph(
        "main",
        [
            make_node("s"),
            call_node("c1", "collecting", plugs=[("aa", "items")]),
            call_node("c2", "collecting", plugs=[("bb", "items")]),
        ],
        [
            make_edge("e1", "s", "c1", to_port="items", to_plug="aa"),
            make_edge("e2", "s", "c2", to_port="items", to_plug="bb"),
        ],
    )

    fingerprints = compute_fingerprints(expand(main, _collecting()), FakeFacts())

    first = key("collecting", "collect", ("c1",))
    second = key("collecting", "collect", ("c2",))
    assert fingerprints[first] == fingerprints[second]


def test_types_bound_on_a_call_become_the_inner_nodes_own_in_name_order() -> None:
    callee = graph("callee", [make_node("pair", operator_id="pair")])
    main = graph(
        "main",
        [
            call_node(
                "c",
                "callee",
                bindings=[("U@pair", "scalar.text", 1), ("T@pair", "table.data", 1)],
            )
        ],
    )

    expanded = expand(main, callee)

    inner = expanded.instances[key("callee", "pair", ("c",))]
    assert inner.node.artifact_type_bindings == make_bindings(
        ("T", "table.data", 1), ("U", "scalar.text", 1)
    )


def test_an_input_and_an_output_of_one_name_bind_their_own_types() -> None:
    callee = graph("callee", [make_node("convert", operator_id="convert")])
    main = graph(
        "main", [call_node("c", "callee", bindings=[("U@convert", "scalar.text", 1)])]
    )

    expanded = expand(main, callee)

    inner = expanded.instances[key("callee", "convert", ("c",))]
    assert inner.node.artifact_type_bindings == make_bindings(("U", "scalar.text", 1))


def test_a_type_bound_two_levels_up_reaches_the_leaf() -> None:
    wrapper = graph("wrapper", [call_node("inner", "collecting")])
    main = graph(
        "main",
        [call_node("c", "wrapper", bindings=[("T@collect@inner", "scalar.text", 1)])],
    )

    expanded = expand(main, wrapper, _collecting())

    leaf = expanded.instances[key("collecting", "collect", ("c", "inner"))]
    assert leaf.node.artifact_type_bindings == make_bindings(("T", "scalar.text", 1))


def test_a_type_the_callee_bound_itself_beats_a_stale_binding_on_the_call() -> None:
    main = graph(
        "main",
        [call_node("c", "collecting", bindings=[("T@collect", "scalar.text", 1)])],
    )
    callee = _collecting(bindings=[("T", "table.data", 1)])

    expanded = expand(main, callee)

    inner = expanded.instances[key("collecting", "collect", ("c",))]
    assert inner.node is callee.document.nodes[0]


# ExpandedGraph.calls


def test_calls_name_the_distinct_instances_behind_artifact_outputs() -> None:
    callee = graph(
        "callee",
        [
            make_node("split", operator_id="split"),
            make_node("engine", operator_id="engine"),
            make_node("f", operator_id="dbl.f"),
        ],
    )
    wrapper = graph("wrapper", [call_node("inner", "callee")])
    main = graph("main", [make_node("s"), call_node("c", "wrapper")])

    expanded = expand(main, wrapper, callee)

    # ``split`` holds two of the three outputs; the engine is never computed.
    behind = (
        key("callee", "split", ("c", "inner")),
        key("callee", "f", ("c", "inner")),
    )
    assert expanded.calls == {
        key("main", "c"): behind,
        key("wrapper", "inner", ("c",)): behind,
    }


def test_a_call_with_no_open_artifact_output_has_nothing_behind_it() -> None:
    callee = graph("callee", [make_node("engine", operator_id="engine")])

    expanded = expand(graph("main", [call_node("c", "callee")]), callee)

    assert expanded.calls == {key("main", "c"): ()}


# Refresh generations, order and errors


def test_refresh_generations_propagate_per_graph() -> None:
    main = graph(
        "main",
        [make_node("f"), call_node("c", "double")],
        refresh={"f": 5},
    )

    expanded = expand(main, double_graph(refresh={"f": 3}))

    assert expanded.instances[key("main", "f")].refresh_generation == 5
    assert expanded.instances[key("double", "f", ("c",))].refresh_generation == 3


def _rich_main() -> GraphDefinition:
    return graph(
        "main",
        [
            make_node("s"),
            call_node("c1", "double"),
            call_node("c2", "double"),
            make_node("join", operator_id="join"),
        ],
        [
            make_edge("e1", "s", "c1", to_port="x"),
            make_edge("e2", "s", "c2", to_port="x"),
            make_edge("e3", "c1", "join", from_port="r", to_port="a"),
            make_edge("e4", "c2", "join", from_port="r", to_port="b"),
        ],
    )


def test_topological_order_is_valid_and_deterministic() -> None:
    first = expand(_rich_main(), double_graph())
    second = expand(_rich_main(), double_graph())

    assert first.order == second.order
    position = {instance_key: index for index, instance_key in enumerate(first.order)}
    for instance_key in first.order:
        for connection in first.instances[instance_key].connections:
            assert position[connection.source] < position[instance_key]


def test_cycle_among_instances_raises_expansion_error() -> None:
    looped = graph(
        "main",
        [make_node("a"), make_node("b")],
        [make_edge("e1", "a", "b"), make_edge("e2", "b", "a")],
    )

    with pytest.raises(ExpansionError, match="node='a'") as excinfo:
        expand(looped)

    assert isinstance(excinfo.value, ProjectDocumentError)


def test_a_loop_closed_through_a_call_raises_expansion_error() -> None:
    main = graph(
        "main",
        [call_node("c", "double"), make_node("back")],
        [
            make_edge("e1", "c", "back", from_port="r"),
            make_edge("e2", "back", "c", to_port="x"),
        ],
    )

    with pytest.raises(ExpansionError, match="dependency cycle"):
        expand(main, double_graph())


def test_a_call_cycle_in_an_unvalidated_document_names_the_call_path() -> None:
    project = ProjectDocument.model_construct(
        graphs=(
            graph("a", [call_node("to-b", "b")]),
            graph("b", [call_node("to-a", "a")]),
        )
    )

    with pytest.raises(
        ExpansionError, match="Graph 'a' calls itself at call path to-b/to-a"
    ):
        expand_graph(project, "a", project_id=PROJECT, ports=PORTS)


def test_unknown_graph_raises_unknown_graph_error() -> None:
    with pytest.raises(UnknownGraphError):
        expand(target="ghost")


def test_expanding_the_callee_as_a_root_keeps_empty_call_paths() -> None:
    expanded = expand(double_graph(held=True), target="double")

    instance = expanded.instances[key("double", "f")]
    assert set(expanded.instances) == {key("double", "f")}
    assert [origin.id for origin in instance.origins] == ["od"]


# End-to-end: one computation per fingerprint (the ADR 0020 reuse proof).


class RecordingRunner:
    """Instant ``ComputationRunner`` stand-in that logs every invocation."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []

    async def __call__(
        self, request: ComputationRequest
    ) -> Mapping[str, ArtifactOutputValue]:
        self.calls.append((request.instance.node.id, request.fingerprint))
        return {
            "value": ArtifactRef(
                artifact_id=ARTIFACT_ID_ONE,
                artifact_type="scalar.integer",
                schema_version=1,
                content_hash=request.fingerprint,
            )
        }

    @property
    def nodes(self) -> list[str]:
        return [node_id for node_id, _ in self.calls]


async def _run_join(
    project: ProjectDocument,
    targets: Sequence[InstanceKey],
) -> tuple[RunPlan, dict[InstanceKey, str], RecordingRunner, InMemoryResultStore]:
    expanded = expand_graph(project, "main", project_id=PROJECT, ports=PORTS)
    fingerprints = compute_fingerprints(expanded, FakeFacts())
    store = InMemoryResultStore()
    plan = await plan_run(
        graph=expanded,
        fingerprints=fingerprints,
        targets=tuple(targets),
        store=store,
    )
    runner = RecordingRunner()
    scheduler = build_scheduler(store=store, runner=runner, concurrency=4)
    await scheduler.submit("run-1", plan)
    result = await scheduler.wait("run-1")
    assert result.status == "succeeded"
    return plan, fingerprints, runner, store


def _e2e_project() -> ProjectDocument:
    return ProjectDocument(graphs=(_rich_main(), double_graph()))


async def test_two_equal_calls_compute_once_and_share_the_result() -> None:
    plan, fingerprints, runner, store = await _run_join(
        _e2e_project(), [key("main", "join")]
    )

    first = key("double", "f", ("c1",))
    second = key("double", "f", ("c2",))
    assert fingerprints[first] == fingerprints[second]
    assert len(fingerprints) == 4

    # Four instances, three distinct fingerprints: the plan holds exactly one
    # computation per fingerprint, and the ``f`` computation owns both calls.
    assert len(plan.computations) == 3
    assert plan.computations[fingerprints[first]].instances == (first, second)
    # The runner ran exactly once per distinct fingerprint, in chain order.
    assert runner.nodes == ["s", "f", "join"]

    for instance_key in (first, second):
        pointer = await store.get_pointer(instance_key)
        assert pointer is not None
        assert pointer.last_result_fingerprint == fingerprints[instance_key]


async def test_different_sources_compute_the_callee_twice() -> None:
    main = graph(
        "main",
        [
            make_node("s1", config={"v": 1}),
            make_node("s2", config={"v": 2}),
            call_node("c1", "double"),
            call_node("c2", "double"),
            make_node("join", operator_id="join"),
        ],
        [
            make_edge("e1", "s1", "c1", to_port="x"),
            make_edge("e2", "s2", "c2", to_port="x"),
            make_edge("e3", "c1", "join", from_port="r", to_port="a"),
            make_edge("e4", "c2", "join", from_port="r", to_port="b"),
        ],
    )

    _, fingerprints, runner, _ = await _run_join(
        ProjectDocument(graphs=(main, double_graph())), [key("main", "join")]
    )

    first = key("double", "f", ("c1",))
    second = key("double", "f", ("c2",))
    assert fingerprints[first] != fingerprints[second]
    assert runner.nodes.count("f") == 2
    assert len(runner.calls) == 5


async def test_changing_the_callee_moves_calls_and_downstream_only() -> None:
    _, before, _, _ = await _run_join(_e2e_project(), [key("main", "join")])
    changed = double_graph(f_config={"mult": 3})
    after = compute_fingerprints(
        expand(_rich_main(), changed),
        FakeFacts(),
    )

    assert after[key("main", "s")] == before[key("main", "s")]
    for moved in (
        key("double", "f", ("c1",)),
        key("double", "f", ("c2",)),
        key("main", "join"),
    ):
        assert after[moved] != before[moved]
    # The two calls still agree with each other after the change.
    assert after[key("double", "f", ("c1",))] == after[key("double", "f", ("c2",))]


async def test_an_uncalled_sibling_graph_moves_nothing() -> None:
    project = _e2e_project()
    before = compute_fingerprints(
        expand_graph(project, "main", project_id=PROJECT, ports=PORTS), FakeFacts()
    )
    with_sibling = project.add_graph(
        graph("unrelated", [make_node("z", config={"deep": True})])
    )
    after = compute_fingerprints(
        expand_graph(with_sibling, "main", project_id=PROJECT, ports=PORTS), FakeFacts()
    )

    assert after == before


def test_node_positions_do_not_enter_fingerprints() -> None:
    before = compute_fingerprints(expand(_rich_main(), double_graph()), FakeFacts())
    moved = compute_fingerprints(
        expand(_rich_main(), double_graph(f_position=(402.5, -17.25))),
        FakeFacts(),
    )

    assert moved == before


def test_a_step_reached_through_a_call_shares_its_result_with_the_step_itself() -> None:
    main = graph(
        "main",
        [
            make_node("s"),
            call_node("c", "double"),
            make_node("direct", operator_id="dbl.f", config={"mult": 2}),
        ],
        [
            make_edge("e1", "s", "c", to_port="x"),
            make_edge("e2", "s", "direct", to_port="x"),
        ],
    )

    fingerprints = compute_fingerprints(expand(main, double_graph()), FakeFacts())

    called = fingerprints[key("double", "f", ("c",))]
    assert called == fingerprints[key("main", "direct")]
