"""Input plans and the resolved values passed between Run engine modules."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any

from grafy_core.artifacts import (
    ArtifactFieldProjection,
    ArtifactRefSequence,
    ArtifactTypeKey,
    JsonObject,
)
from grafy_core.artifacts.conversion_types import Conversion
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.graph_documents import GraphConversion
from grafy_core.kernel.instances import ExpandedInstance
from grafy_core.nodes import Node, PortShape, ResolvedNodeContracts
from grafy_core.plugins import NodeRegistration
from grafy_core.runtime.invocation import NodeInvocation


@dataclass(frozen=True, slots=True)
class InputPortPlan:
    """How one input port collects the values that feed it."""

    name: str
    variadic: bool = False
    instance_plugs: bool = False
    #: The ids of this port's input plugs, in the order the node declares them. A
    #: port that keeps spare plugs lists only the ones a connection feeds.
    plugs: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class InputSlot:
    """One incoming value, with the transformation its connection applies to it.

    ``projection`` and ``conversion_path`` are resolved against the artifact type
    that actually arrived, so applying them needs no contract again. ``label``
    names the connection in a failure message.
    """

    to_port: str
    to_plug: str | None
    value: ArtifactOutputValue
    projection: ArtifactFieldProjection | None
    conversion_path: tuple[Conversion[Any, Any], ...]
    map_driven: bool
    label: str
    source_node_id: str
    source_port: str
    target_node_id: str


@dataclass(frozen=True, slots=True)
class ServiceFeed:
    """One service output the consumer's runner builds from the connected instance.

    The object is not a stored result. ``source`` is the provider instance the
    edge points at, and the ports name the field to take and the input to fill.
    """

    source: ExpandedInstance
    from_port: str
    to_port: str


@dataclass(frozen=True, slots=True)
class BoundNode:
    """One instance ready to run with the values its upstream instances stored."""

    node: Node[Any, Any, Any]
    registration: NodeRegistration
    resolved_contracts: ResolvedNodeContracts
    invocation: NodeInvocation
    config: JsonObject
    artifact_type_bindings: Mapping[str, ArtifactTypeKey]
    ports: tuple[InputPortPlan, ...]
    slots: tuple[InputSlot, ...]
    service_feeds: tuple[ServiceFeed, ...] = ()
    #: Values that set config fields (``config.<field>``), one slot per field.
    config_slots: tuple[InputSlot, ...] = ()

    def __post_init__(self) -> None:
        object.__setattr__(self, "config", dict(self.config))
        object.__setattr__(
            self,
            "artifact_type_bindings",
            MappingProxyType(dict(self.artifact_type_bindings)),
        )


@dataclass(frozen=True, slots=True)
class IncomingEdge:
    """One connection or origin before its edge transformations are resolved."""

    to_port: str
    to_plug: str | None
    value: ArtifactOutputValue
    projection_path: tuple[str, ...] | None
    conversion_path: tuple[GraphConversion, ...]
    map_driven: bool
    label: str
    source_node_id: str
    source_port: str
    target_node_id: str


def value_key(value: ArtifactOutputValue) -> ArtifactTypeKey:
    """The artifact type a stored value actually carries."""

    if not isinstance(value, ArtifactRefSequence):
        return value.key()
    return ArtifactTypeKey(value.artifact_type, value.schema_version)


def value_shape(value: ArtifactOutputValue) -> PortShape:
    """Whether a stored value is one artifact or a sequence."""

    if isinstance(value, ArtifactRefSequence):
        return PortShape.MANY
    return PortShape.ONE


__all__: Sequence[str] = [
    "BoundNode",
    "IncomingEdge",
    "InputPortPlan",
    "InputSlot",
    "ServiceFeed",
    "value_key",
    "value_shape",
]
