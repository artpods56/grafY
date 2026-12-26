"""A Graph's ports, derived on the client from the node catalog (ADR 0040).

The API does not publish a Graph's interface. A client derives it with the same
kernel code the API runs, reading operator ports from the Workspace catalog
instead of the plugin registry.
"""

from collections.abc import Mapping
from typing import cast

from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.contracts.services import ServiceContractKey
from grafy_core.domain.graph_documents import CanvasNode
from grafy_core.kernel import interface
from grafy_core.kernel.interface import (
    CallabilityIssue,
    GraphInterface,
    PortResolver,
    ResolvedPorts,
)
from grafy_core.kernel.project import CanvasDocument
from grafy_core.kernel.registry_ports import resolve_ports
from grafy_core.nodes import ArtifactTypeVariable, InputPortSpec, OutputPortSpec

from grafy_client.models import CatalogNode, CatalogPort, NodeCatalog


class CatalogPortResolver:
    """``PortResolver`` over the node catalog of a Workspace."""

    def __init__(self, catalog: NodeCatalog) -> None:
        self._nodes = {
            (node.operator_id, node.operator_version): node for node in catalog.nodes
        }

    def listed_node(self, node: CanvasNode) -> CatalogNode | None:
        return self._nodes.get((node.operator_id, node.operator_version))

    def ports_of(self, node: CanvasNode) -> ResolvedPorts | None:
        listed = self.listed_node(node)
        if listed is None:
            return None
        return resolve_catalog_ports(node, listed)


def schema_property_names(schema: Mapping[str, object]) -> set[str]:
    properties = schema.get("properties")
    if not isinstance(properties, Mapping):
        return set()
    return set(cast(Mapping[str, object], properties))


def resolve_catalog_ports(
    node: CanvasNode, listed: CatalogNode, *, include_config: bool = False
) -> ResolvedPorts:
    """Config inputs are available for wiring but never exposed on a Graph."""
    inputs = listed.inputs
    if include_config:
        inputs += listed.config_input_ports
    return resolve_ports(
        node,
        title=listed.title,
        inputs=map(_input_spec, inputs),
        outputs=map(_output_spec, listed.outputs),
        config_defaults=_config_defaults(listed),
        dynamic_ports_config_field=listed.dynamic_ports_config_field,
        input_fields=schema_property_names(listed.input_schema),
        output_fields=schema_property_names(listed.output_schema),
    )


def graph_interface(
    canvas: CanvasDocument,
    graph_id: str,
    ports: NodeCatalog | PortResolver,
) -> GraphInterface:
    """The open ports of one Graph, which are the ports of a node that calls it.

    ``canvas`` is the whole canvas, because a Graph that calls others exposes what
    they leave open too.
    """
    return interface.graph_interface(canvas, graph_id, _resolver(ports))


def callability_issues(
    canvas: CanvasDocument,
    graph_id: str,
    ports: NodeCatalog | PortResolver,
) -> tuple[CallabilityIssue, ...]:
    """Why a Graph cannot run as one step; empty when a call node may name it."""
    return interface.callability_issues(canvas, graph_id, _resolver(ports))


def _resolver(ports: NodeCatalog | PortResolver) -> PortResolver:
    return CatalogPortResolver(ports) if isinstance(ports, NodeCatalog) else ports


def _config_defaults(node: CatalogNode) -> dict[str, object]:
    """Config defaults, which can choose the shape of a port."""
    properties = cast(
        Mapping[str, Mapping[str, object]],
        node.config_schema.get("properties", {}),
    )
    return {
        name: schema["default"]
        for name, schema in properties.items()
        if "default" in schema
    }


def _artifact_contract(
    port: CatalogPort,
) -> ArtifactTypeKey | ArtifactTypeVariable | None:
    if port.artifact_type_variable is not None:
        return ArtifactTypeVariable(port.artifact_type_variable)
    return port.artifact_type


def _service_contracts(port: CatalogPort) -> tuple[ServiceContractKey, ...]:
    return tuple(
        ServiceContractKey(key.id, key.version) for key in port.service_contracts
    )


def _input_spec(port: CatalogPort) -> InputPortSpec:
    return InputPortSpec(
        name=port.name,
        accepts=_artifact_contract(port),
        title=port.title,
        description=port.description,
        shape=port.shape,
        accepted_shapes=port.accepted_shapes,
        variadic=port.variadic,
        instance_plugs=port.instance_plugs,
        required=port.required,
        also_accepts=port.also_accepts,
        shape_field=port.shape_field,
        kind=port.kind,
        service_contracts=_service_contracts(port),
        exclusive_group=port.exclusive_group,
    )


def _output_spec(port: CatalogPort) -> OutputPortSpec:
    return OutputPortSpec(
        name=port.name,
        produces=_artifact_contract(port),
        title=port.title,
        description=port.description,
        shape=port.shape,
        required=port.required,
        shape_field=port.shape_field,
        kind=port.kind,
        service_contracts=_service_contracts(port),
    )


__all__ = [
    "CatalogPortResolver",
    "callability_issues",
    "graph_interface",
    "resolve_catalog_ports",
    "schema_property_names",
]
