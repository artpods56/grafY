"""A tool call is the node's instance with arguments on some inputs (ADR 0021).

The kernel half of the claim is small and exact: arguments replace whatever fed
their slot and nothing else, the call is fingerprinted like any instance (so equal
arguments share a result and different ones do not), and the plan for it records
no instance.
"""

from dataclasses import replace

import pytest
from grafy_core.artifacts import ArtifactRef
from grafy_core.kernel.fingerprints import compute_fingerprints
from grafy_core.kernel.instances import (
    BrokenConnection,
    ExpandedGraph,
    InstanceInput,
    InstanceKey,
)
from grafy_core.kernel.scheduler import ComputationPlan, RunPlan
from grafy_core.kernel.tool_calls import (
    UnknownToolInstanceError,
    with_arguments,
    with_port_arguments,
    without_pointer,
)
from grafy_testkit.kernel.builders import (
    ARTIFACT_ID_ONE,
    DEFAULT_GRAPH_ID,
    DEFAULT_PROJECT_ID,
    FakeFacts,
    expand_document,
    make_edge,
    make_node,
    make_origin,
    make_plugs,
)


def _graph():
    """``source`` and ``other`` feed ``tool`` on ports ``value`` and ``extra``."""
    return expand_document(
        [make_node("source"), make_node("other"), make_node("tool")],
        [
            make_edge("e1", "source", "tool", to_port="value"),
            make_edge("e2", "other", "tool", to_port="extra"),
        ],
    )


def _argument(mark: int, *, port: str = "value"):
    return make_origin(
        f"arg-{port}",
        "tool",
        to_port=port,
        value=ArtifactRef(
            artifact_id=ARTIFACT_ID_ONE,
            artifact_type="scalar.integer",
            schema_version=1,
            content_hash=f"hash-{mark}",
        ),
    )


def test_an_argument_replaces_what_fed_its_slot_and_nothing_else() -> None:
    graph = _graph()
    tool = InstanceKey(
        project_id=DEFAULT_PROJECT_ID,
        graph_id=DEFAULT_GRAPH_ID,
        call_path=(),
        node_id="tool",
    )

    called = with_arguments(graph, tool, [_argument(1)])

    instance = called.instances[tool]
    assert [c.edge.to_port for c in instance.connections] == ["extra"]
    assert [o.to_port for o in instance.origins] == ["value"]
    # The instance the document holds is left as it was.
    assert [c.edge.to_port for c in graph.instances[tool].connections] == [
        "extra",
        "value",
    ]
    assert called.order == graph.order


def test_an_argument_replaces_an_origin_the_document_held() -> None:
    held = make_origin(
        "held",
        "tool",
        to_port="value",
        value=ArtifactRef(
            artifact_id=ARTIFACT_ID_ONE,
            artifact_type="scalar.integer",
            schema_version=1,
            content_hash="hash-7",
        ),
    )
    graph = expand_document([make_node("tool")], [], [held])
    tool = InstanceKey(
        project_id=DEFAULT_PROJECT_ID,
        graph_id=DEFAULT_GRAPH_ID,
        call_path=(),
        node_id="tool",
    )

    called = with_arguments(graph, tool, [_argument(8)])

    assert [o.id for o in called.instances[tool].origins] == ["arg-value"]


def test_equal_arguments_share_a_fingerprint_and_different_ones_do_not() -> None:
    facts = FakeFacts()
    tool = InstanceKey(
        project_id=DEFAULT_PROJECT_ID,
        graph_id=DEFAULT_GRAPH_ID,
        call_path=(),
        node_id="tool",
    )

    same_a = compute_fingerprints(with_arguments(_graph(), tool, [_argument(1)]), facts)
    same_b = compute_fingerprints(with_arguments(_graph(), tool, [_argument(1)]), facts)
    other = compute_fingerprints(with_arguments(_graph(), tool, [_argument(2)]), facts)
    wired = compute_fingerprints(_graph(), facts)

    assert same_a[tool] == same_b[tool]
    assert other[tool] != same_a[tool]
    assert wired[tool] != same_a[tool]


def test_config_overrides_merge_into_a_copy_and_leave_the_graph_node() -> None:
    graph = expand_document([make_node("tool", config={"page": 1, "scope": "local"})])
    tool = InstanceKey(
        project_id=DEFAULT_PROJECT_ID,
        graph_id=DEFAULT_GRAPH_ID,
        call_path=(),
        node_id="tool",
    )
    original = graph.instances[tool].node

    called = with_arguments(
        graph,
        tool,
        [_argument(1)],
        config_overrides={"page": 2},
    )

    instance = called.instances[tool]
    assert instance.node is not original
    assert instance.node.config_dict() == {"page": 2, "scope": "local"}
    assert [o.to_port for o in instance.origins] == ["value"]
    assert original.config_dict() == {"page": 1, "scope": "local"}
    assert graph.instances[tool].node is original


def test_empty_config_overrides_keep_the_same_node() -> None:
    graph = expand_document([make_node("tool", config={"page": 1})])
    tool = InstanceKey(
        project_id=DEFAULT_PROJECT_ID,
        graph_id=DEFAULT_GRAPH_ID,
        call_path=(),
        node_id="tool",
    )

    called = with_arguments(graph, tool, [_argument(1)], config_overrides={})

    assert called.instances[tool].node is graph.instances[tool].node


def test_a_config_override_changes_the_fingerprint() -> None:
    facts = FakeFacts()
    tool = InstanceKey(
        project_id=DEFAULT_PROJECT_ID,
        graph_id=DEFAULT_GRAPH_ID,
        call_path=(),
        node_id="tool",
    )
    graph = expand_document([make_node("tool", config={"page": 1})])

    same = compute_fingerprints(
        with_arguments(graph, tool, [], config_overrides={"page": 1}),
        facts,
    )
    changed = compute_fingerprints(
        with_arguments(graph, tool, [], config_overrides={"page": 2}),
        facts,
    )
    wired = compute_fingerprints(graph, facts)

    assert same[tool] == wired[tool]
    assert changed[tool] != wired[tool]


def test_an_instance_the_graph_does_not_hold_is_refused() -> None:
    with pytest.raises(UnknownToolInstanceError):
        with_arguments(
            _graph(),
            InstanceKey(
                project_id=DEFAULT_PROJECT_ID,
                graph_id=DEFAULT_GRAPH_ID,
                call_path=(),
                node_id="ghost",
            ),
            [_argument(1)],
        )


TOOL = InstanceKey(
    project_id=DEFAULT_PROJECT_ID,
    graph_id=DEFAULT_GRAPH_ID,
    call_path=(),
    node_id="tool",
)


def test_an_argument_leaves_the_calls_of_the_graph_in_place() -> None:
    calls = {replace(TOOL, node_id="call"): (TOOL,)}
    graph = replace(_graph(), calls=calls)

    by_slot = with_arguments(graph, TOOL, [_argument(1)])
    by_port = with_port_arguments(
        graph, TOOL, "value", [_argument(1)], instance_plugs=False
    )

    assert by_slot.calls == calls
    assert by_port.calls == calls


def _with_broken(*slots: InstanceInput | None) -> ExpandedGraph:
    """``tool``'s graph with one lost call output per slot."""
    call = replace(TOOL, node_id="call")
    return replace(
        _graph(),
        broken=tuple(
            BrokenConnection(call, "callee", "output", "gone", TOOL, slot)
            for slot in slots
        ),
    )


def test_an_argument_stands_in_for_a_broken_connection_on_its_slot() -> None:
    value = InstanceInput(TOOL, "value", None)
    extra = InstanceInput(TOOL, "extra", None)
    elsewhere = InstanceInput(replace(TOOL, node_id="source"), "value", None)
    graph = _with_broken(value, extra, elsewhere, None)

    by_slot = with_arguments(graph, TOOL, [_argument(1)])
    by_port = with_port_arguments(
        graph, TOOL, "value", [_argument(1)], instance_plugs=False
    )

    assert [broken.slot for broken in by_slot.broken] == [extra, elsewhere, None]
    assert [broken.slot for broken in by_port.broken] == [extra, elsewhere, None]


def test_an_argument_for_one_plug_leaves_a_broken_connection_on_another() -> None:
    graph = _with_broken(InstanceInput(TOOL, "value", "a"))

    by_slot = with_arguments(graph, TOOL, [_argument(1)])
    by_port = with_port_arguments(
        graph, TOOL, "value", [_argument(1)], instance_plugs=False
    )

    assert by_slot.broken == graph.broken
    assert by_port.broken == ()


def test_a_port_argument_is_readdressed_from_the_exposed_name() -> None:
    graph = _graph()
    argument = make_origin("arg", "call", to_port="value@tool", to_plug="ignored")

    called = with_port_arguments(graph, TOOL, "value", [argument], instance_plugs=False)

    instance = called.instances[TOOL]
    assert [c.edge.to_port for c in instance.connections] == ["extra"]
    assert instance.origins == (
        argument.model_copy(
            update={"to_node": "tool", "to_port": "value", "to_plug": None}
        ),
    )
    assert instance.node is graph.instances[TOOL].node


def test_port_arguments_replace_a_whole_list_in_the_order_given() -> None:
    graph = expand_document(
        [
            make_node("source"),
            make_node("tool", plugs=[("a", "items"), ("b", "items"), ("c", "other")]),
        ],
        [
            make_edge("e1", "source", "tool", to_port="items", to_plug="a"),
            make_edge("e2", "source", "tool", to_port="other", to_plug="c"),
        ],
        [make_origin("held", "tool", to_port="items", to_plug="b")],
    )
    arguments = [
        make_origin("first", "call", to_port="items"),
        make_origin("second", "call", to_port="items"),
    ]

    called = with_port_arguments(graph, TOOL, "items", arguments, instance_plugs=True)

    instance = called.instances[TOOL]
    assert instance.node.input_plugs == make_plugs(
        ("c", "other"), ("items#1", "items"), ("items#2", "items")
    )
    assert [c.edge.to_plug for c in instance.connections] == ["c"]
    assert [(o.id, o.to_plug) for o in instance.origins] == [
        ("first", "items#1"),
        ("second", "items#2"),
    ]


def test_a_port_argument_for_an_unknown_instance_is_refused() -> None:
    with pytest.raises(UnknownToolInstanceError):
        with_port_arguments(
            _graph(),
            replace(TOOL, node_id="ghost"),
            "value",
            [_argument(1)],
            instance_plugs=False,
        )


def test_the_plan_for_a_call_records_no_instance_for_the_call_alone() -> None:
    tool = InstanceKey(
        project_id=DEFAULT_PROJECT_ID,
        graph_id=DEFAULT_GRAPH_ID,
        call_path=(),
        node_id="tool",
    )
    source = InstanceKey(
        project_id=DEFAULT_PROJECT_ID,
        graph_id=DEFAULT_GRAPH_ID,
        call_path=(),
        node_id="source",
    )
    graph = _graph()
    representative = graph.instances[tool]

    def plan_for(key: InstanceKey, fingerprint: str) -> ComputationPlan:
        return ComputationPlan(
            fingerprint=fingerprint,
            representative=graph.instances[key],
            instances=(key,),
            depends_on=frozenset(),
            upstream_fingerprints={},
        )

    plan = RunPlan(
        targets=(tool,),
        computations={"call": plan_for(tool, "call"), "up": plan_for(source, "up")},
    )

    trimmed = without_pointer(plan, "call")

    assert trimmed.computations["call"].instances == ()
    assert trimmed.computations["call"].representative is representative
    assert trimmed.computations["up"].instances == (source,)
    # An unknown fingerprint changes nothing.
    assert without_pointer(plan, "absent").computations == plan.computations
