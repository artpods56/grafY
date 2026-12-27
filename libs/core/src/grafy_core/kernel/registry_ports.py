"""Node ports read from the operators registered in this process.

It lives in Core because Runs and the Library both need it and neither may import
the other. Only the operator's class is read: describing a port must not build a
node, which may need secrets and runtime services.
"""

from collections.abc import Iterable, Mapping

from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.domain.graph_documents import CanvasNode
from grafy_core.kernel.interface import PortContract, ResolvedPorts
from grafy_core.nodes import (
    ArtifactTypeContract,
    ArtifactTypeVariable,
    InputPortSpec,
    OutputPortSpec,
    resolve_input_port,
    resolve_output_port,
    shape_defaults,
)
from grafy_core.nodes.dynamic_ports import read_dynamic_ports
from grafy_core.plugins import PluginRegistry, UnknownOperatorError


class RegistryPortResolver:
    """``PortResolver`` over a plugin registry."""

    def __init__(self, registry: PluginRegistry) -> None:
        self._registry = registry

    def ports_of(self, node: CanvasNode) -> ResolvedPorts | None:
        try:
            registration = self._registry.node_registration(
                node.operator_id, node.operator_version
            )
        except UnknownOperatorError:
            return None
        node_class = registration.node_class
        # ``config.<field>`` ports are kept on the registration, not in the input
        # contract, so they never show up here.
        return resolve_ports(
            node,
            title=registration.title,
            inputs=node_class.input_contract.ports.values(),
            outputs=node_class.output_contract.ports.values(),
            config_defaults=shape_defaults(node_class),
            dynamic_ports_config_field=registration.dynamic_ports_config_field,
            input_fields=node_class.input_contract.model.model_fields,
            output_fields=node_class.output_contract.model.model_fields,
        )


def resolve_ports(
    node: CanvasNode,
    *,
    title: str,
    inputs: Iterable[InputPortSpec],
    outputs: Iterable[OutputPortSpec],
    config_defaults: Mapping[str, object],
    dynamic_ports_config_field: str | None = None,
    input_fields: Iterable[str] = (),
    output_fields: Iterable[str] = (),
) -> ResolvedPorts:
    """The declared ports as ``node``'s own config and type bindings leave them."""
    bindings = node.artifact_type_binding_map()
    # CanvasNode freezes JSON arrays as tuples. Read manifests in their wire shape.
    settings = node.config if dynamic_ports_config_field is None else node.config_dict()
    config = {**config_defaults, **settings}
    if dynamic_ports_config_field is not None:
        inputs = tuple(inputs)
        outputs = tuple(outputs)
        manifest = read_dynamic_ports(
            settings.get(dynamic_ports_config_field),
            {port.name for port in inputs}.union(input_fields),
            {port.name for port in outputs}.union(output_fields),
        )
        inputs = (*inputs, *(port.input_spec() for port in manifest.inputs))
        outputs = (*outputs, *(port.output_spec() for port in manifest.outputs))
    return ResolvedPorts(
        title=title,
        inputs=tuple(
            _input_contract(resolve_input_port(port, bindings, config))
            for port in inputs
        ),
        outputs=tuple(
            _output_contract(resolve_output_port(port, bindings, config))
            for port in outputs
        ),
    )


def _type_facts(
    contract: ArtifactTypeContract | None,
) -> tuple[ArtifactTypeKey | None, str | None]:
    """The concrete type of a port, or the name of the variable it still waits for."""
    if isinstance(contract, ArtifactTypeVariable):
        return None, contract.name
    return contract, None


def _input_contract(port: InputPortSpec) -> PortContract:
    artifact_type, variable = _type_facts(port.accepts)
    return PortContract(
        name=port.name,
        title=port.title,
        description=port.description,
        kind=port.kind,
        artifact_type=artifact_type,
        artifact_type_variable=variable,
        also_accepts=port.also_accepts,
        service_contracts=port.service_contracts,
        shape=port.shape,
        accepted_shapes=port.accepted_shapes,
        required=port.required,
        variadic=port.variadic,
        instance_plugs=port.instance_plugs,
        exclusive_group=port.exclusive_group,
    )


def _output_contract(port: OutputPortSpec) -> PortContract:
    artifact_type, variable = _type_facts(port.produces)
    return PortContract(
        name=port.name,
        title=port.title,
        description=port.description,
        kind=port.kind,
        artifact_type=artifact_type,
        artifact_type_variable=variable,
        also_accepts=(),
        service_contracts=port.service_contracts,
        shape=port.shape,
        accepted_shapes=(port.shape,),
        required=port.required,
        variadic=False,
        instance_plugs=False,
        exclusive_group=None,
    )


__all__ = ["RegistryPortResolver", "resolve_ports"]
