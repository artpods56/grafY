"""What a Run of the whole canvas, or of one Graph on it, asks for (ADR 0041)."""

import pytest

from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.kernel.instances import InstanceKey
from grafy_core.kernel.planning import canvas_run_targets
from grafy_core.kernel.project import CanvasDocument, UnknownGraphError
from grafy_core.nodes import InputPortSpec, OutputPortSpec
from grafy_testkit.kernel.builders import (
    FakeOperator,
    FakePorts,
    make_edge,
    make_node,
    make_origin,
)
from libs.core.tests.unit.kernel.canvas_builders import (
    in_graph,
    make_call,
    make_graph,
)

NUMBER = ArtifactTypeKey(id="scalar.integer", schema_version=1)
PORTS = FakePorts(
    {
        "source": FakeOperator(
            "Source", outputs=(OutputPortSpec(name="result", produces=NUMBER),)
        ),
        "step": FakeOperator(
            "Step",
            inputs=(InputPortSpec(name="value", accepts=NUMBER),),
            outputs=(OutputPortSpec(name="result", produces=NUMBER),),
        ),
    }
)


def _targets(*node_ids: str) -> tuple[InstanceKey, ...]:
    return tuple(InstanceKey("p", (), node_id) for node_id in node_ids)


def _template() -> CanvasDocument:
    """A Graph waiting for its input, called once from beside it."""
    return CanvasDocument(
        graphs=(make_graph("g"),),
        nodes=(
            make_node("source", operator_id="source"),
            make_call("call", "g"),
            *in_graph(
                "g",
                make_node("first", operator_id="step"),
                make_node("second", operator_id="step"),
                make_node("own", operator_id="source"),
            ),
        ),
        edges=(make_edge("e1", "source", "call"), make_edge("e2", "first", "second")),
    )


def test_a_template_and_what_reads_it_are_left_out_and_named() -> None:
    run = canvas_run_targets(_template(), project_id="p", ports=PORTS)

    assert run.targets == _targets("source", "call", "own")
    assert run.skipped_node_ids == ("first", "second")


def test_an_example_value_makes_the_graph_run_where_it_stands() -> None:
    example = make_origin("o", "first").model_copy(update={"role": "example"})
    canvas = _template().with_changes(origins=(example,))

    run = canvas_run_targets(canvas, project_id="p", ports=PORTS)

    assert run.skipped_node_ids == ()
    assert run.targets == _targets("source", "call", "first", "second", "own")


def test_a_wire_from_outside_makes_the_graph_run_where_it_stands() -> None:
    canvas = _template()
    canvas = canvas.with_changes(
        edges=(*canvas.edges, make_edge("e3", "source", "first"))
    )

    run = canvas_run_targets(canvas, project_id="p", ports=PORTS)

    assert run.skipped_node_ids == ()


def test_a_loose_step_with_an_open_input_is_still_asked_for() -> None:
    canvas = CanvasDocument(nodes=(make_node("loose", operator_id="step"),))

    run = canvas_run_targets(canvas, project_id="p", ports=PORTS)

    assert run.targets == _targets("loose")
    assert run.skipped_node_ids == ()


def test_a_reader_outside_the_graph_is_still_asked_for() -> None:
    canvas = _template()
    canvas = canvas.with_changes(
        nodes=(*canvas.nodes, make_node("reader", operator_id="step")),
        edges=(*canvas.edges, make_edge("e3", "second", "reader")),
    )

    run = canvas_run_targets(canvas, project_id="p", ports=PORTS)

    assert InstanceKey("p", (), "reader") in run.targets


def test_asking_for_one_graph_asks_for_all_of_it() -> None:
    run = canvas_run_targets(
        _template(), project_id="p", ports=PORTS, scope_graph_id="g"
    )

    assert run.targets == _targets("first", "second", "own")
    assert run.skipped_node_ids == ()


def test_asking_for_an_unknown_graph_is_refused() -> None:
    with pytest.raises(UnknownGraphError):
        canvas_run_targets(
            _template(), project_id="p", ports=PORTS, scope_graph_id="ghost"
        )
