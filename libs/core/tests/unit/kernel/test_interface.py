"""What a Graph exposes, under what names, and when it can be called (ADR 0040, 0041).

``fixtures/graph_interfaces.json`` is the shared account of the rules: the Python
client and the Web derive the same interfaces from the same file. The tests below
it cover what a stored document cannot show, such as a cycle or an edit.
"""

import json
from collections.abc import Mapping, Sequence
from itertools import product
from pathlib import Path

import pytest
from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.contracts.services import ServiceContractKey
from grafy_core.domain.graph_documents import CanvasEdge, CanvasNode, CanvasOrigin
from grafy_core.kernel.interface import (
    CallabilityIssue,
    CallSiteIssue,
    GraphInterface,
    InterfacePort,
    PortSource,
    call_site_issues,
    callability_issues,
    graph_interface,
    graph_interfaces,
)
from grafy_core.kernel.project import (
    CanvasDocument,
    GraphCallCycleError,
    UnknownGraphError,
)
from grafy_core.nodes import (
    ArtifactTypeVariable,
    InputPortSpec,
    OutputPortSpec,
    PortShape,
)
from grafy_testkit.kernel.builders import (
    FakeOperator,
    FakePorts,
    make_edge,
    make_node,
    make_origin,
    in_graph,
    make_call,
    make_graph,
)
from pydantic import TypeAdapter

_FIXTURE = json.loads(
    (Path(__file__).parents[1] / "fixtures" / "graph_interfaces.json").read_text()
)
_CANVAS = CanvasDocument.model_validate(_FIXTURE["project"])
_TYPE_KEY = TypeAdapter(ArtifactTypeKey)

NUMBER = ArtifactTypeKey(id="scalar.integer", schema_version=1)


# The shared fixture


def _artifact_contract(port: Mapping[str, object]):
    if port["artifact_type_variable"] is not None:
        return ArtifactTypeVariable(str(port["artifact_type_variable"]))
    if port["artifact_type"] is None:
        return None
    return _TYPE_KEY.validate_python(port["artifact_type"])


def _catalog_input(port: Mapping[str, object]) -> InputPortSpec:
    return TypeAdapter(InputPortSpec).validate_python(
        {
            **_shared_facts(port),
            "accepts": _artifact_contract(port),
            "also_accepts": port["also_accepts"],
            "accepted_shapes": port["accepted_shapes"],
            "variadic": port["variadic"],
            "instance_plugs": port["instance_plugs"],
            "exclusive_group": port["exclusive_group"],
        }
    )


def _catalog_output(port: Mapping[str, object]) -> OutputPortSpec:
    return TypeAdapter(OutputPortSpec).validate_python(
        {**_shared_facts(port), "produces": _artifact_contract(port)}
    )


def _shared_facts(port: Mapping[str, object]) -> dict[str, object]:
    fields = (
        "name",
        "title",
        "description",
        "kind",
        "service_contracts",
        "shape",
        "required",
        "shape_field",
    )
    return {field: port[field] for field in fields}


def _catalog_ports() -> FakePorts:
    return FakePorts(
        {
            node["operator_id"]: FakeOperator(
                title=node["title"],
                inputs=tuple(_catalog_input(port) for port in node["inputs"]),
                outputs=tuple(_catalog_output(port) for port in node["outputs"]),
                config_defaults={
                    name: schema["default"]
                    for name, schema in node["config_schema"]["properties"].items()
                    if "default" in schema
                },
                version=node["operator_version"],
                dynamic_ports_config_field=node.get("dynamic_ports_config_field"),
            )
            for node in _FIXTURE["catalog"]
        }
    )


def _type_fact(key: ArtifactTypeKey) -> dict[str, object]:
    return {"id": key.id, "schema_version": key.schema_version}


def _wire(port: InterfacePort) -> dict[str, object]:
    contract = port.contract
    artifact_type = contract.artifact_type
    return {
        "name": port.name,
        "title": port.title,
        "node_id": port.node_id,
        "source": {
            "call_path": list(port.source.call_path),
            "node_id": port.source.node_id,
            "port": port.source.port,
        },
        "description": contract.description,
        "kind": contract.kind,
        "artifact_type": None if artifact_type is None else _type_fact(artifact_type),
        "artifact_type_variable": contract.artifact_type_variable,
        "also_accepts": [_type_fact(key) for key in contract.also_accepts],
        "service_contracts": [
            {"id": key.id, "version": key.version} for key in contract.service_contracts
        ],
        "shape": contract.shape.value,
        "accepted_shapes": [shape.value for shape in contract.accepted_shapes],
        "required": contract.required,
        "variadic": contract.variadic,
        "instance_plugs": contract.instance_plugs,
        "exclusive_group": contract.exclusive_group,
    }


@pytest.mark.parametrize("graph_id", [graph.id for graph in _CANVAS.graphs])
def test_a_graph_exposes_what_the_shared_fixture_says(graph_id: str) -> None:
    interface = graph_interface(_CANVAS, graph_id, _catalog_ports())

    exposed = {
        "inputs": [_wire(port) for port in interface.inputs],
        "outputs": [_wire(port) for port in interface.outputs],
    }
    assert exposed == _FIXTURE["interfaces"][graph_id]


def test_the_fixture_states_an_interface_for_every_graph() -> None:
    assert list(_FIXTURE["interfaces"]) == [graph.id for graph in _CANVAS.graphs]


@pytest.mark.parametrize("graph_id", [graph.id for graph in _CANVAS.graphs])
def test_a_graph_can_be_called_unless_the_shared_fixture_says_why_not(
    graph_id: str,
) -> None:
    issues = callability_issues(_CANVAS, graph_id, _catalog_ports())

    expected = [
        TypeAdapter(CallabilityIssue).validate_python(issue)
        for issue in _FIXTURE["callability"].get(graph_id, [])
    ]
    assert list(issues) == expected


def test_names_do_not_depend_on_node_order() -> None:
    reversed_canvas = _CANVAS.with_changes(nodes=_CANVAS.nodes[::-1])
    ports = _catalog_ports()
    graph_ids = [graph.id for graph in _CANVAS.graphs]

    forward = graph_interfaces(_CANVAS, graph_ids, ports)
    backward = graph_interfaces(reversed_canvas, graph_ids, ports)

    for graph_id in graph_ids:
        assert _names_by_source(forward[graph_id].inputs) == _names_by_source(
            backward[graph_id].inputs
        )
        assert _names_by_source(forward[graph_id].outputs) == _names_by_source(
            backward[graph_id].outputs
        )


def _names_by_source(ports: Sequence[InterfacePort]) -> dict[PortSource, str]:
    return {port.source: port.name for port in ports}


# Documents built here


def _operator(
    title: str,
    inputs: Sequence[str] = (),
    outputs: Sequence[str] = (),
) -> FakeOperator:
    return FakeOperator(
        title=title,
        inputs=tuple(InputPortSpec(name=name, accepts=NUMBER) for name in inputs),
        outputs=tuple(OutputPortSpec(name=name, produces=NUMBER) for name in outputs),
    )


PORTS = FakePorts(
    {
        "source": _operator("Source", outputs=("value",)),
        "step": _operator("Step", inputs=("value",), outputs=("result",)),
        "other": _operator("Other step", inputs=("other",), outputs=("answer",)),
    }
)


def _canvas(
    members: Mapping[str, Sequence[CanvasNode]],
    edges: Sequence[CanvasEdge] = (),
    origins: Sequence[CanvasOrigin] = (),
    *,
    loose: Sequence[CanvasNode] = (),
) -> CanvasDocument:
    """A canvas of these Graphs and, beside them, the ``loose`` steps."""
    return CanvasDocument(
        graphs=tuple(make_graph(graph_id) for graph_id in members),
        nodes=(
            *loose,
            *(
                node
                for graph_id, nodes in members.items()
                for node in in_graph(graph_id, *nodes)
            ),
        ),
        edges=tuple(edges),
        origins=tuple(origins),
    )


#: What a call of the Graph ``callee`` runs in most tests below.
INNER = make_node("inner", operator_id="step")


def test_names_stay_distinct_for_ids_and_ports_made_of_separators() -> None:
    pieces = ("a", "@", "%", "%40")
    words = [*pieces, *("".join(pair) for pair in product(pieces, pieces))]
    ids = list(dict.fromkeys(words))
    ports = FakePorts({"odd": _operator("Odd", outputs=ids)})
    nodes = [make_node(node_id, operator_id="odd") for node_id in ids]
    canvas = _canvas({"g": nodes})

    interface = graph_interface(canvas, "g", ports)

    names = [port.name for port in interface.outputs]
    assert len(names) == len(ids) ** 2
    assert len(set(names)) == len(names)


def test_a_collision_takes_the_bare_name_from_every_port_and_undoing_it_returns_it() -> (
    None
):
    late = make_node("late", operator_id="step")
    alone = _canvas({"callee": [INNER]})
    crowded = _canvas({"callee": [INNER, late]})
    undone = crowded.remove_items(node_ids={"late"})

    before = graph_interface(alone, "callee", PORTS)
    during = graph_interface(crowded, "callee", PORTS)
    after = graph_interface(undone, "callee", PORTS)

    assert [port.name for port in before.inputs] == ["value"]
    assert during.input("value") is None
    assert [port.name for port in during.inputs] == ["value@inner", "value@late"]
    assert after == before


def test_a_port_keeps_every_fact_of_its_operator_that_names_no_sibling() -> None:
    engine = ServiceContractKey("test.engine", 1)
    declared = InputPortSpec(
        name="items",
        accepts=NUMBER,
        title="Items",
        description="What to add up.",
        shape=PortShape.MANY,
        accepted_shapes=(PortShape.ONE, PortShape.MANY),
        variadic=True,
        instance_plugs=True,
        required=False,
        also_accepts=(ArtifactTypeKey(id="scalar.number", schema_version=1),),
    )
    socket = InputPortSpec(
        name="engine", accepts=None, kind="service", service_contracts=(engine,)
    )
    ports = FakePorts({"sum": FakeOperator("Sum", inputs=(declared, socket))})
    node = make_node("n", operator_id="sum")
    canvas = _canvas({"g": [node]})
    resolved = ports.ports_of(node)

    interface = graph_interface(canvas, "g", ports)

    assert resolved is not None
    assert tuple(port.contract for port in interface.inputs) == resolved.inputs


def _shapes(interface: GraphInterface) -> dict[str, tuple[str, tuple[str, ...]]]:
    return {
        port.name: (
            port.contract.shape.value,
            tuple(shape.value for shape in port.contract.accepted_shapes),
        )
        for port in interface.outputs
    }


_ONE = ("one", ("one",))
_MANY = ("many", ("many",))


@pytest.mark.parametrize("enabled", [True, False])
def test_an_enabled_map_edge_makes_a_steps_output_a_list(enabled: bool) -> None:
    edge = make_edge(
        "e",
        "source",
        "inner",
        from_port="value",
        collection_mode="map",
        enabled=enabled,
    )
    nodes = [
        make_node("source", operator_id="source"),
        INNER,
    ]
    canvas = _canvas({"g": nodes}, [edge])

    interface = graph_interface(canvas, "g", PORTS)

    assert _shapes(interface)["result"] == (_MANY if enabled else _ONE)


def test_a_mapped_step_keeps_its_engine_output_as_declared() -> None:
    engine = ServiceContractKey("test.engine", 1)
    ports = FakePorts(
        {
            "both": FakeOperator(
                "Both",
                inputs=(InputPortSpec(name="value", accepts=NUMBER),),
                outputs=(
                    OutputPortSpec(name="result", produces=NUMBER),
                    OutputPortSpec(
                        name="engine",
                        produces=None,
                        kind="service",
                        service_contracts=(engine,),
                    ),
                ),
            )
        }
    )
    held = make_origin("o", "n", collection_mode="map")
    canvas = _canvas({"g": [make_node("n", operator_id="both")]}, origins=[held])

    interface = graph_interface(canvas, "g", ports)

    assert _shapes(interface) == {"result": _MANY, "engine": _ONE}


def test_mapping_over_a_call_widens_only_the_step_that_owns_the_input() -> None:
    canvas = _canvas(
        {
            "caller": [make_call("call", "callee")],
            "callee": [
                make_node("first", operator_id="step"),
                make_node("second", operator_id="other"),
            ],
        },
        origins=[make_origin("o", "call", collection_mode="map")],
    )

    interfaces = graph_interfaces(canvas, ("caller",), PORTS)

    assert _shapes(interfaces["caller"]) == {"result": _MANY, "answer": _ONE}
    assert _shapes(interfaces["callee"]) == {"result": _ONE, "answer": _ONE}


def test_interfaces_come_with_their_callees_first() -> None:
    canvas = _canvas(
        {
            "top": [make_call("call-middle", "middle")],
            "middle": [make_call("call-callee", "callee")],
            "callee": [INNER],
            "unrelated": [],
        }
    )

    interfaces = graph_interfaces(canvas, ("top", "callee"), PORTS)

    assert list(interfaces) == ["callee", "middle", "top"]


def test_an_unknown_graph_is_refused() -> None:
    with pytest.raises(UnknownGraphError):
        graph_interface(CanvasDocument(), "ghost", PORTS)


def test_a_call_cycle_in_an_unvalidated_document_names_its_path() -> None:
    canvas = CanvasDocument.model_construct(
        graphs=(make_graph("entry"), make_graph("a"), make_graph("b")),
        nodes=(
            *in_graph("entry", make_call("c1", "a")),
            *in_graph("a", make_call("c2", "b")),
            *in_graph("b", make_call("c3", "a")),
        ),
    )

    with pytest.raises(GraphCallCycleError, match="Graph call cycle: a -> b -> a"):
        graph_interface(canvas, "entry", PORTS)


# call_site_issues


def _connected_caller(
    *callee: CanvasNode, wires: Sequence[CanvasEdge] = ()
) -> CanvasDocument:
    """``source`` -> a call of the Graph ``callee`` -> ``sink``.

    The wires were drawn while the callee was the one step ``inner``.
    """
    return _canvas(
        {"callee": callee},
        [
            make_edge("e-in", "source", "call", from_port="value"),
            make_edge("e-out", "call", "sink", from_port="result"),
            *wires,
        ],
        loose=[
            make_node("source", operator_id="source"),
            make_call("call", "callee"),
            make_node("sink", operator_id="step"),
        ],
    )


def _issue(
    kind: str,
    port: str,
    *,
    node_id: str = "call",
    edge_id: str | None = None,
    origin_id: str | None = None,
) -> CallSiteIssue:
    return TypeAdapter(CallSiteIssue).validate_python(
        {
            "node_id": node_id,
            "edge_id": edge_id,
            "origin_id": origin_id,
            "kind": kind,
            "port": port,
        }
    )


def test_a_call_whose_connections_match_the_interface_has_no_issue() -> None:
    issues = call_site_issues(_connected_caller(INNER), PORTS)

    assert issues == ()


def test_a_changed_callee_is_reported_and_never_refused() -> None:
    changed = _connected_caller(make_node("inner", operator_id="other"))

    issues = call_site_issues(changed, PORTS)

    assert issues == (
        _issue("missing_required_input", "other"),
        _issue("unknown_input_port", "value", edge_id="e-in"),
        _issue("unknown_output_port", "result", edge_id="e-out"),
    )


def test_a_port_wired_inside_the_callee_is_reported_at_the_call() -> None:
    wired = _connected_caller(
        make_node("own", operator_id="source"),
        INNER,
        wires=[make_edge("e", "own", "inner", from_port="value")],
    )

    issues = call_site_issues(wired, PORTS)

    assert issues == (_issue("unknown_input_port", "value", edge_id="e-in"),)


def test_a_wire_from_outside_the_callee_changes_nothing_at_the_call() -> None:
    fed = _connected_caller(
        INNER, wires=[make_edge("e", "source", "inner", from_port="value")]
    )

    issues = call_site_issues(fed, PORTS)

    assert issues == ()


def test_an_origin_on_an_unknown_call_port_is_reported() -> None:
    canvas = _canvas(
        {"callee": [INNER]},
        origins=[
            make_origin("o-good", "call"),
            make_origin("o-bad", "call", to_port="gone"),
        ],
        loose=[make_call("call", "callee")],
    )

    issues = call_site_issues(canvas, PORTS)

    assert issues == (_issue("unknown_input_port", "gone", origin_id="o-bad"),)


def test_an_optional_input_left_open_on_a_call_is_no_issue() -> None:
    ports = FakePorts(
        {
            "step": FakeOperator(
                "Step",
                inputs=(
                    InputPortSpec(name="needed", accepts=NUMBER),
                    InputPortSpec(name="spare", accepts=NUMBER, required=False),
                ),
            )
        }
    )
    canvas = _canvas({"callee": [INNER]}, loose=[make_call("call", "callee")])

    issues = call_site_issues(canvas, ports)

    assert issues == (_issue("missing_required_input", "needed"),)


def test_a_disabled_edge_neither_satisfies_a_port_nor_reports_one() -> None:
    canvas = _canvas(
        {"callee": [INNER]},
        [
            make_edge("e-off", "source", "call", enabled=False),
            make_edge("e-lost", "source", "call", to_port="x", enabled=False),
        ],
        loose=[
            make_node("source", operator_id="source"),
            make_call("call", "callee"),
        ],
    )

    issues = call_site_issues(canvas, PORTS)

    assert issues == (_issue("missing_required_input", "value"),)


def test_issues_are_ordered_by_call_site() -> None:
    canvas = _canvas(
        {"callee": [INNER]},
        loose=[make_call("call-2", "callee"), make_call("call-1", "callee")],
    )

    issues = call_site_issues(canvas, PORTS)

    assert issues == (
        _issue("missing_required_input", "value", node_id="call-1"),
        _issue("missing_required_input", "value", node_id="call-2"),
    )


# callability_issues


def test_every_callability_issue_carries_a_reason_a_person_can_read() -> None:
    kinds = {
        issue["kind"] for issues in _FIXTURE["callability"].values() for issue in issues
    }
    adapter = TypeAdapter(CallabilityIssue)

    reasons = {
        kind: adapter.validate_python({"kind": kind, "node_id": "n"}).reason
        for kind in kinds
    }

    assert len(set(reasons.values())) == len(kinds) == 6


def test_a_graph_that_borrows_an_engine_from_its_own_caller_is_not_callable() -> None:
    """Calls alone never form a cycle; an engine borrowed from the canvas can."""
    engine = ServiceContractKey("test.engine", 1)
    ports = FakePorts(
        {
            "relay": FakeOperator(
                "Relay",
                inputs=(
                    InputPortSpec(
                        name="engine",
                        accepts=None,
                        kind="service",
                        service_contracts=(engine,),
                    ),
                ),
                outputs=(
                    OutputPortSpec(
                        name="engine",
                        produces=None,
                        kind="service",
                        service_contracts=(engine,),
                    ),
                ),
            )
        }
    )
    canvas = _canvas(
        {"g": [make_node("inner", operator_id="relay")]},
        [make_edge("e", "call", "inner", from_port="engine", to_port="engine")],
        loose=[make_call("call", "g")],
    )

    issues = callability_issues(canvas, "g", ports)

    assert [issue.kind for issue in issues] == ["external_service_cycle"]


def test_calls_qualify_colliding_dynamic_ports_by_the_call_that_exposes_them() -> None:
    canvas = _CANVAS.with_changes(
        graphs=(*_CANVAS.graphs, make_graph("outer")),
        nodes=(
            *_CANVAS.nodes,
            *in_graph(
                "outer",
                make_call("dynamic-first", "dynamic"),
                make_call("dynamic-second", "dynamic"),
            ),
        ),
    )

    interface = graph_interface(canvas, "outer", _catalog_ports())

    assert [port.name for port in interface.inputs] == [
        "engine@dynamic-first",
        "query@dynamic-first",
        "engine@dynamic-second",
        "query@dynamic-second",
    ]
    assert [port.name for port in interface.outputs] == [
        "results@dynamic-first",
        "results@dynamic-second",
    ]
    assert interface.outputs[1].source == PortSource(
        ("dynamic-second",), "dynamic.step", "results"
    )
