"""Bind one expanded instance to the operator, contracts and inputs it runs with.

The binder orchestrates node construction, contract resolution, incoming-edge
resolution and validation. The input plans and bound values live in
``contract_types``, edge transformation resolution lives in ``incoming_edges``,
and the checks live in ``contract_validation``. Whole-graph concerns such as
ordering, cycles, and which instances to run belong to the kernel.
"""

from collections.abc import Mapping, Sequence
from dataclasses import replace
from typing import Any

from grafy_core.nodes.config_ports import config_input_port_map, is_config_port_name
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.graph_documents import GraphNode
from grafy_core.kernel.instances import ExpandedInstance, InstanceKey
from grafy_core.kernel.project import (
    GRAPH_INPUT_OPERATOR_ID,
    GRAPH_OUTPUT_OPERATOR_ID,
)
from grafy_core.nodes import (
    Node,
    NodeContractResolutionError,
    ResolvedNodeContracts,
    resolve_node_contracts,
)
from grafy_core.plugins import (
    NodeRegistration,
    PluginRegistry,
    PluginRuntimeContext,
    UnknownOperatorError,
)
from grafy_core.runtime.invocation import ResolvedNodeContractView

from grafy_api.features.runs._engine.contract_types import (
    BoundNode,
    InputPortPlan,
    InputSlot,
    ServiceFeed,
)
from grafy_api.features.runs._engine.contract_validation import (
    derive_invocation,
    reject_service_origins,
    reject_stored_service_feeds,
    resolve_config_slots,
    resolve_input_slots,
    validate_input_coverage,
    validate_input_plugs,
)
from grafy_api.features.runs._engine.incoming_edges import IncomingEdgeResolver
from grafy_api.features.runs.errors import NodeComputationError

#: The boundary nodes are not registered operators: a Graph's own input and
#: output pass their single value straight through (ADR 0020).
BOUNDARY_OPERATOR_IDS: frozenset[str] = frozenset(
    {GRAPH_INPUT_OPERATOR_ID, GRAPH_OUTPUT_OPERATOR_ID}
)


def is_boundary(instance: ExpandedInstance) -> bool:
    """Whether this instance is a Graph's own input or output."""

    return instance.node.operator_id in BOUNDARY_OPERATOR_IDS


class NodeContractBinder:
    """Resolve the operator, contracts and input slots of one instance.

    The registry is read once, in the constructor, for the artifact types it
    declares and can project. A call to :meth:`bind` reads nothing but its
    arguments, so a runner may bind any number of instances concurrently.
    """

    def __init__(
        self,
        *,
        registry: PluginRegistry,
        plugin_context: PluginRuntimeContext | None = None,
    ) -> None:
        self._registry = registry
        self._plugin_context = plugin_context
        self._artifact_types = {
            artifact_type.key
            for artifact_type in (
                *registry.artifact_types,
                *registry.artifact_type_dependencies,
            )
        }
        self._projectable_artifact_types = {
            artifact_type.key: artifact_type
            for artifact_type in registry.artifact_types
            if artifact_type.field_projections
        }
        self._incoming_edges = IncomingEdgeResolver(
            projectable_artifact_types=self._projectable_artifact_types
        )

    def bind(
        self,
        instance: ExpandedInstance,
        upstream: Mapping[InstanceKey, Mapping[str, ArtifactOutputValue]],
        service_sources: Mapping[InstanceKey, ExpandedInstance] | None = None,
        unsupported_outputs: (Mapping[InstanceKey, Mapping[str, str]] | None) = None,
        gated_outputs: Mapping[InstanceKey, Mapping[str, str]] | None = None,
    ) -> BoundNode:
        graph_node = instance.node
        node, registration = self.build_node(graph_node)
        bindings = graph_node.artifact_type_binding_map()
        for variable, artifact_type in bindings.items():
            if artifact_type in self._artifact_types:
                continue
            raise NodeComputationError(
                f"Node {graph_node.id!r} artifact type variable {variable!r} is "
                f"bound to unavailable artifact type {artifact_type.id}@"
                f"{artifact_type.schema_version}"
            )
        try:
            resolved_contracts = resolve_node_contracts(
                node,
                bindings,
                graph_node.config_dict(),
            )
        except NodeContractResolutionError as exc:
            raise NodeComputationError(
                f"Node {graph_node.id!r} ({node.operator_id}@"
                f"{node.operator_version}) has invalid artifact type "
                f"bindings: {exc}"
            ) from exc
        view = ResolvedNodeContractView.of(node.operator_id, resolved_contracts)
        providers: Mapping[InstanceKey, ExpandedInstance] = (
            {} if service_sources is None else service_sources
        )
        reject_service_origins(instance, resolved_contracts)
        reject_stored_service_feeds(instance, resolved_contracts, providers)
        artifact_instance = replace(
            instance,
            connections=tuple(
                connection
                for connection in instance.connections
                if connection.source not in providers
            ),
        )
        all_incoming = self._incoming_edges.resolve(
            artifact_instance,
            upstream,
            {} if unsupported_outputs is None else unsupported_outputs,
            {} if gated_outputs is None else gated_outputs,
            resolved_contracts.input_contract.ports,
        )
        config_slots = resolve_config_slots(
            node_id=graph_node.id,
            incoming=tuple(
                item for item in all_incoming if is_config_port_name(item.to_port)
            ),
            ports=config_input_port_map(registration.config_input_ports),
            resolve_slot=self._incoming_edges.slot,
        )
        incoming = tuple(
            item for item in all_incoming if not is_config_port_name(item.to_port)
        )
        invocation = derive_invocation(view, graph_node.id, incoming)
        validate_input_plugs(node, graph_node, incoming)
        slots, connections_by_port = resolve_input_slots(
            node_id=graph_node.id,
            incoming=incoming,
            ports=resolved_contracts.input_contract.ports,
            view=view,
            invocation=invocation,
            resolve_slot=self._incoming_edges.slot,
        )
        service_feeds = self._service_feeds(
            instance,
            resolved_contracts,
            providers,
            connections_by_port,
        )
        validate_input_coverage(
            node=node,
            node_id=graph_node.id,
            ports=resolved_contracts.input_contract.ports,
            connections_by_port=connections_by_port,
        )

        fed_plugs = {item.to_plug for item in incoming if item.to_plug is not None}
        return BoundNode(
            node=node,
            registration=registration,
            resolved_contracts=resolved_contracts,
            invocation=invocation,
            config=graph_node.config_dict(),
            artifact_type_bindings=bindings,
            ports=tuple(
                InputPortPlan(
                    name=name,
                    variadic=port.variadic,
                    instance_plugs=port.instance_plugs,
                    plugs=tuple(
                        plug.id
                        for plug in graph_node.input_plugs
                        if plug.port == name
                        and (not port.spare_plugs or plug.id in fed_plugs)
                    ),
                )
                for name, port in resolved_contracts.input_contract.ports.items()
            ),
            slots=slots,
            service_feeds=service_feeds,
            config_slots=config_slots,
        )

    def bind_service_config(
        self,
        instance: ExpandedInstance,
        registration: NodeRegistration,
        upstream: Mapping[InstanceKey, Mapping[str, ArtifactOutputValue]],
    ) -> tuple[InputSlot, ...]:
        """Resolve the settings a service provider's connections and origins set.

        A provider declares no inputs, so everything aimed at it must name one of
        its config settings; ``upstream`` holds the stored outputs it reads.
        """

        incoming = self._incoming_edges.resolve(instance, upstream, {}, {}, {})
        for item in incoming:
            if is_config_port_name(item.to_port):
                continue
            raise NodeComputationError(
                f"{item.label} references unknown input port {item.to_port!r} on "
                f"service node {instance.key.node_id!r}, which takes no inputs"
            )
        return resolve_config_slots(
            node_id=instance.key.node_id,
            incoming=incoming,
            ports=config_input_port_map(registration.config_input_ports),
            resolve_slot=self._incoming_edges.slot,
        )

    def build_node(
        self,
        graph_node: GraphNode,
    ) -> tuple[Node[Any, Any, Any], NodeRegistration]:
        return self._build_node(graph_node)

    def _service_feeds(
        self,
        instance: ExpandedInstance,
        resolved_contracts: ResolvedNodeContracts,
        providers: Mapping[InstanceKey, ExpandedInstance],
        connections_by_port: dict[str, int],
    ) -> tuple[ServiceFeed, ...]:
        """Count each service edge as fed, without reading a stored result."""

        ports = resolved_contracts.input_contract.ports
        feeds: list[ServiceFeed] = []
        for connection in instance.connections:
            source = providers.get(connection.source)
            if source is None:
                continue
            edge = connection.edge
            port = ports.get(edge.to_port)
            if port is None:
                raise NodeComputationError(
                    f"Edge {edge.from_node!r}.{edge.from_port!r} -> "
                    f"{edge.to_node!r}.{edge.to_port!r} references unknown input "
                    f"port {edge.to_port!r} on node {instance.key.node_id!r}"
                )
            if port.kind != "service":
                raise NodeComputationError(
                    f"Node {instance.key.node_id!r} input {edge.to_port!r} is not "
                    f"a service input; the service output of node "
                    f"{source.key.node_id!r} feeds only a service input"
                )
            source_node, _registration = self._build_node(source.node)
            source_port = source_node.output_contract.ports.get(edge.from_port)
            if source_port is None or source_port.kind != "service":
                raise NodeComputationError(
                    f"Node {source.key.node_id!r} output {edge.from_port!r} is "
                    "not a service output"
                )
            if set(port.service_contracts).isdisjoint(source_port.service_contracts):
                raise NodeComputationError(
                    f"Node {instance.key.node_id!r} input {edge.to_port!r} does "
                    f"not accept the service contract produced by node "
                    f"{source.key.node_id!r} output {edge.from_port!r}"
                )
            connections_by_port[edge.to_port] = (
                connections_by_port.get(edge.to_port, 0) + 1
            )
            if not port.variadic and connections_by_port[edge.to_port] > 1:
                raise NodeComputationError(
                    f"Node {instance.key.node_id!r} input {edge.to_port!r} accepts "
                    f"one connection, got {connections_by_port[edge.to_port]}"
                )
            feeds.append(
                ServiceFeed(
                    source=source,
                    from_port=edge.from_port,
                    to_port=edge.to_port,
                )
            )
        return tuple(feeds)

    def boundary_input(
        self,
        instance: ExpandedInstance,
        upstream: Mapping[InstanceKey, Mapping[str, ArtifactOutputValue]],
    ) -> InputSlot | None:
        """Resolve the single value a Graph input or output passes on.

        A boundary node is no registered operator and declares no contract, so
        its one connection or origin keeps the artifact type it carries: the
        Graph's interface is what typed that port when the document was written.
        """

        # No contract means no ports a connected provider could fail to produce:
        # that refusal names a registered consumer, never a pass-through.
        incoming = self._incoming_edges.resolve(instance, upstream, {}, {}, {})
        if not incoming:
            if (
                instance.node.operator_id == GRAPH_INPUT_OPERATOR_ID
                and instance.node.config.get("required") is False
            ):
                return None
            raise NodeComputationError(
                f"Boundary node {instance.key.node_id!r} of graph "
                f"{instance.key.graph_id!r} has no incoming connection or origin"
            )
        if len(incoming) > 1:
            raise NodeComputationError(
                f"Boundary node {instance.key.node_id!r} of graph "
                f"{instance.key.graph_id!r} is fed by {len(incoming)} connections; "
                "one Graph interface port carries one value"
            )
        return self._incoming_edges.slot(next(iter(incoming)))

    def _build_node(
        self,
        graph_node: GraphNode,
    ) -> tuple[Node[Any, Any, Any], NodeRegistration]:
        operator_id = graph_node.operator_id
        operator_version = graph_node.operator_version
        try:
            registration = self._registry.node_registration(
                operator_id,
                operator_version,
            )
        except UnknownOperatorError as exc:
            raise NodeComputationError(
                f"Node {graph_node.id!r} references unavailable operator "
                f"{operator_id}@{operator_version}"
            ) from exc
        if registration.factory is None:
            try:
                return registration.node_class(), registration
            except TypeError as exc:
                raise NodeComputationError(
                    f"Node {graph_node.id!r} operator {operator_id}@"
                    f"{operator_version} cannot be built without the runtime "
                    "services a plugin context carries"
                ) from exc
        if self._plugin_context is None:
            raise NodeComputationError(
                f"Node {graph_node.id!r} operator {operator_id}@{operator_version} "
                "needs runtime services this runner has no plugin context for"
            )
        return registration.factory(self._plugin_context), registration


__all__: Sequence[str] = ["NodeContractBinder", "is_boundary"]
