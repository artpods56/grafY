"""Validate resolved contracts, incoming edges, and input-slot arrangements."""

from collections.abc import Callable, Mapping, Sequence
from typing import Any

from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.nodes.config_ports import ConfigInputPort
from grafy_core.domain.graph_documents import CanvasNode
from grafy_core.kernel.instances import ExpandedInstance, InstanceKey
from grafy_core.nodes import (
    ArtifactTypeVariable,
    InputPortSpec,
    Node,
    PortShape,
    ResolvedNodeContracts,
)
from grafy_core.runtime.invocation import (
    InvocationError,
    InvocationMode,
    NodeInvocation,
    ResolvedNodeContractView,
    effective_input_shape,
    validate_invocation,
)

from grafy_api.features.runs._engine.contract_types import (
    IncomingEdge,
    InputSlot,
    value_key,
    value_shape,
)
from grafy_api.features.runs.errors import NodeComputationError


def slot_problem(sentence: str) -> NodeComputationError:
    """Something the author arranged on the canvas, in the sentence that says how.

    These sentences are written for the author already, so a client shows them as
    the step's own words rather than as a problem in Grafy.
    """

    return NodeComputationError(
        sentence, code="step_reported", detail={"message": sentence}
    )


def reject_service_origins(
    instance: ExpandedInstance,
    resolved_contracts: ResolvedNodeContracts,
) -> None:
    """Refuse an origin aimed at a service input."""

    ports = resolved_contracts.input_contract.ports
    for origin in instance.origins:
        port = ports.get(origin.to_port)
        if port is None or port.kind != "service":
            continue
        raise NodeComputationError(
            f"Node {instance.key.node_id!r} service input {origin.to_port!r} "
            "cannot be fed by an origin"
        )


def reject_stored_service_feeds(
    instance: ExpandedInstance,
    resolved_contracts: ResolvedNodeContracts,
    providers: Mapping[InstanceKey, ExpandedInstance],
) -> None:
    """Refuse a stored artifact aimed at a service input."""

    ports = resolved_contracts.input_contract.ports
    for connection in instance.connections:
        if connection.source in providers:
            continue
        port = ports.get(connection.edge.to_port)
        if port is None or port.kind != "service":
            continue
        raise NodeComputationError(
            f"Node {instance.key.node_id!r} service input "
            f"{connection.edge.to_port!r} cannot be fed by a stored output"
        )


def resolve_config_slots(
    *,
    node_id: str,
    incoming: Sequence[IncomingEdge],
    ports: Mapping[str, ConfigInputPort],
    resolve_slot: Callable[[IncomingEdge], InputSlot],
) -> tuple[InputSlot, ...]:
    """Check each value aimed at a setting: one, unmapped, of the right type."""

    slots: list[InputSlot] = []
    fed: set[str] = set()
    for item in incoming:
        port = ports.get(item.to_port)
        if port is None:
            raise NodeComputationError(
                f"{item.label} targets {item.to_port!r} on node {node_id!r}, "
                "which is not a setting a connection can set"
            )
        label = (port.port.title or "").strip() or port.config_field
        if item.map_driven:
            raise slot_problem(
                f"“{label}” is a setting and takes one value. "
                "It cannot take a mapped list."
            )
        if item.to_plug is not None:
            raise slot_problem(
                "That connection was aimed at a slot this setting does not have."
            )
        if item.to_port in fed:
            raise NodeComputationError(
                f"Node {node_id!r} setting {port.config_field!r} accepts one "
                "connection or value, got more than one"
            )
        fed.add(item.to_port)
        slot = resolve_slot(item)
        _check_config_target(slot, port)
        slots.append(slot)
    return tuple(slots)


def derive_invocation(
    view: ResolvedNodeContractView,
    node_id: str,
    incoming: Sequence[IncomingEdge],
) -> NodeInvocation:
    """Decide ONCE or MAP from the collection modes that arrive at this node."""

    drivers: dict[str, IncomingEdge] = {}
    for item in incoming:
        if not item.map_driven:
            continue
        if item.to_port.strip() == "":
            raise NodeComputationError(
                f"{item.label} cannot drive mapped execution without a target port"
            )
        existing = drivers.get(item.to_port)
        if existing is not None:
            raise NodeComputationError(
                f"Node {node_id!r} has more than one map connection into input "
                f"{item.to_port!r}: {existing.label} and {item.label}; only one "
                "connection per input may drive mapped execution"
            )
        drivers[item.to_port] = item
    if not drivers:
        return NodeInvocation()

    port_order = list(view.input_contract.ports)
    map_inputs = tuple(
        sorted(
            drivers,
            key=lambda name: (
                port_order.index(name) if name in port_order else len(port_order)
            ),
        )
    )
    invocation = NodeInvocation(mode=InvocationMode.MAP, map_inputs=map_inputs)
    try:
        validate_invocation(view, invocation)
    except InvocationError as exc:
        raise NodeComputationError(
            f"Node {node_id!r} cannot run the mapped execution its connections "
            f"ask for: {exc}"
        ) from exc
    return invocation


def validate_input_plugs(
    node: Node[Any, Any, Any],
    graph_node: CanvasNode,
    incoming: Sequence[IncomingEdge],
) -> None:
    """Check slot identities and their connections against the node contract."""

    plugs: dict[str, str] = {}
    for plug in graph_node.input_plugs:
        if plug.id in plugs:
            raise slot_problem(
                "This step has two slots with the same identity. "
                "Remove the extra slot and add it again."
            )
        target_port = node.input_contract.ports.get(plug.port)
        if target_port is None:
            raise slot_problem(
                "A slot on this step points at an input that no longer "
                "exists. Remove the step and add it again."
            )
        if not target_port.instance_plugs:
            raise slot_problem("This input cannot take more than one connection.")
        plugs[plug.id] = plug.port

    for port_name, port in node.input_contract.ports.items():
        if not port.instance_plugs or not port.required:
            continue
        if any(plug.port == port_name for plug in graph_node.input_plugs):
            continue
        label = (port.title or "").strip() or port_name.replace("_", " ")
        raise NodeComputationError(
            f"Add at least one slot on “{label}”.",
            code="missing_input",
            detail={"port": port_name},
        )

    connections_by_plug: dict[str, int] = {}
    for item in incoming:
        target_port = node.input_contract.ports.get(item.to_port)
        if target_port is None:
            continue
        if not target_port.instance_plugs:
            if item.to_plug is not None:
                raise slot_problem(
                    "That connection was aimed at a slot this input does not have."
                )
            continue
        if item.map_driven:
            raise slot_problem(
                "This input takes slots one by one. It cannot take a mapped list."
            )
        if item.to_plug is None:
            raise slot_problem("This connection is not aimed at a slot.")
        plug_port = plugs.get(item.to_plug)
        if plug_port is None:
            raise slot_problem("This connection points at a slot that was removed.")
        if plug_port != item.to_port:
            raise slot_problem(
                "This connection is aimed at a slot on a different input."
            )
        connections_by_plug[item.to_plug] = connections_by_plug.get(item.to_plug, 0) + 1

    for plug_id, port_name in plugs.items():
        connections = connections_by_plug.get(plug_id, 0)
        if connections == 1:
            continue
        if connections == 0 and node.input_contract.ports[port_name].spare_plugs:
            continue
        raise slot_problem(
            "Each slot needs exactly one connection. An empty extra slot, "
            "or two connections into one slot, blocks the run."
        )


def resolve_input_slots(
    *,
    node_id: str,
    incoming: Sequence[IncomingEdge],
    ports: Mapping[str, InputPortSpec],
    view: ResolvedNodeContractView,
    invocation: NodeInvocation,
    resolve_slot: Callable[[IncomingEdge], InputSlot],
) -> tuple[tuple[InputSlot, ...], dict[str, int]]:
    """Resolve and check each artifact input, counting connections by port."""

    slots: list[InputSlot] = []
    connections_by_port: dict[str, int] = {}
    for item in incoming:
        port = ports.get(item.to_port)
        if port is None:
            raise NodeComputationError(
                f"{item.label} references unknown input port "
                f"{item.to_port!r} on node {node_id!r}"
            )
        slot = resolve_slot(item)
        _check_target(slot, port, view, invocation)
        connections_by_port[slot.to_port] = connections_by_port.get(slot.to_port, 0) + 1
        if not port.variadic and connections_by_port[slot.to_port] > 1:
            raise NodeComputationError(
                f"Node {node_id!r} input {slot.to_port!r} accepts one "
                f"connection, got {connections_by_port[slot.to_port]}"
            )
        slots.append(slot)
    return tuple(slots), connections_by_port


def validate_input_coverage(
    *,
    node: Node[Any, Any, Any],
    node_id: str,
    ports: Mapping[str, InputPortSpec],
    connections_by_port: Mapping[str, int],
) -> None:
    """Check required inputs and mutually exclusive input groups."""

    exclusive_connected: dict[str, list[str]] = {}
    for name, port in ports.items():
        if port.required and connections_by_port.get(name, 0) == 0:
            # An unconnected engine is a step with no engine; any other
            # required input is one the author has not given it yet.
            raise NodeComputationError(
                f"Node {node_id!r} ({node.operator_id}@"
                f"{node.operator_version}) required input {name!r} has no "
                "incoming connection",
                code="missing_engine" if port.kind == "service" else "missing_input",
                detail={"port": name},
            )
        if port.exclusive_group is not None and connections_by_port.get(name, 0) > 0:
            label = (port.title or "").strip() or name.replace("_", " ")
            exclusive_connected.setdefault(port.exclusive_group, []).append(label)
    for labels in exclusive_connected.values():
        if len(labels) > 1:
            joined = ", ".join(labels)
            raise NodeComputationError(
                f"Node {node_id!r} ({node.operator_id}@"
                f"{node.operator_version}) accepts only one of {joined} at a time"
            )


def _check_target(
    slot: InputSlot,
    port: InputPortSpec,
    view: ResolvedNodeContractView,
    invocation: NodeInvocation,
) -> None:
    """Say what the target input accepts against what its connection delivers."""

    accepted = port.accepted_types
    if not accepted:
        if isinstance(port.accepts, ArtifactTypeVariable):
            raise NodeComputationError(
                f"Node {slot.target_node_id!r} input {slot.to_port!r} retained "
                f"unresolved artifact type variable {port.accepts.name!r}"
            )
        raise NodeComputationError(
            f"Node {slot.target_node_id!r} input {slot.to_port!r} declares no "
            "accepted artifact types"
        )
    delivered = value_key(slot.value)
    if slot.conversion_path:
        delivered = slot.conversion_path[-1].target.spec.key
    elif slot.projection is not None:
        delivered = slot.projection.target
    if delivered not in accepted:
        raise NodeComputationError(
            f"{slot.label} delivers {delivered.id}@{delivered.schema_version} to "
            f"node {slot.target_node_id!r} input {slot.to_port!r}, which accepts "
            f"{_artifact_types_label(accepted)}"
        )
    source_shape = value_shape(slot.value)
    if slot.map_driven and source_shape is not PortShape.MANY:
        raise NodeComputationError(
            f"{slot.label} uses collection mode 'map', which requires a source "
            f"with shape {PortShape.MANY.value!r}; source is {source_shape.value!r}"
        )
    if slot.map_driven and slot.to_port in invocation.map_inputs:
        accepted_shapes: tuple[PortShape, ...] = (
            effective_input_shape(view, invocation, slot.to_port),
        )
    else:
        accepted_shapes = port.accepted_shapes
    if source_shape not in accepted_shapes:
        expected = ", ".join(repr(shape.value) for shape in accepted_shapes)
        raise NodeComputationError(
            f"{slot.label} has incompatible shapes: source is "
            f"{source_shape.value!r}, node {slot.target_node_id!r} input "
            f"{slot.to_port!r} accepts one of {expected}"
        )


def _check_config_target(slot: InputSlot, port: ConfigInputPort) -> None:
    """A setting takes exactly one value of its own scalar type."""

    delivered = value_key(slot.value)
    if slot.conversion_path:
        delivered = slot.conversion_path[-1].target.spec.key
    elif slot.projection is not None:
        delivered = slot.projection.target
    if delivered != port.accepts:
        raise NodeComputationError(
            f"{slot.label} delivers {delivered.id}@{delivered.schema_version} to "
            f"node {slot.target_node_id!r} setting {port.config_field!r}, which "
            f"accepts {port.accepts.id}@{port.accepts.schema_version}"
        )
    if value_shape(slot.value) is not PortShape.ONE:
        raise NodeComputationError(
            f"{slot.label} carries a list into node {slot.target_node_id!r} "
            f"setting {port.config_field!r}, which takes one value"
        )


def _artifact_types_label(keys: Sequence[ArtifactTypeKey]) -> str:
    return ", ".join(f"{key.id}@{key.schema_version}" for key in keys)


__all__: Sequence[str] = [
    "derive_invocation",
    "reject_service_origins",
    "reject_stored_service_feeds",
    "resolve_config_slots",
    "resolve_input_slots",
    "slot_problem",
    "validate_input_coverage",
    "validate_input_plugs",
]
