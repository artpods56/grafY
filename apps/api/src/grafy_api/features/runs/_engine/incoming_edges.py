"""Resolve incoming connections and origins into transformed input slots."""

from collections.abc import Mapping, Sequence
from typing import Any

from grafy_core.artifacts import (
    ArtifactFieldProjection,
    ArtifactTypeKey,
    ArtifactTypeSpec,
)
from grafy_core.artifacts.conversions import CANONICAL_ARTIFACT_CONVERSIONS_BY_KEY
from grafy_core.artifacts.conversion_types import (
    MAX_ARTIFACT_CONVERSION_HOPS,
    ArtifactConversionKey,
    Conversion,
)
from grafy_core.domain.artifact_outputs import ArtifactOutputValue
from grafy_core.domain.graph_documents import GraphEdge, GraphOrigin
from grafy_core.kernel.instances import ExpandedInstance, InstanceKey
from grafy_core.nodes import InputPortSpec

from grafy_api.features.runs._engine.contract_types import (
    IncomingEdge,
    InputSlot,
    value_key,
)
from grafy_api.features.runs._engine.contract_validation import slot_problem
from grafy_api.features.runs.errors import NodeComputationError

_ORIGIN_SOURCE_ID = "origin"
_ORIGIN_SOURCE_PORT = "value"


class IncomingEdgeResolver:
    """Read incoming values and resolve their projections and conversions."""

    def __init__(
        self,
        *,
        projectable_artifact_types: Mapping[ArtifactTypeKey, ArtifactTypeSpec],
    ) -> None:
        self._projectable_artifact_types = projectable_artifact_types

    def resolve(
        self,
        instance: ExpandedInstance,
        upstream: Mapping[InstanceKey, Mapping[str, ArtifactOutputValue]],
        unsupported_outputs: Mapping[InstanceKey, Mapping[str, str]],
        gated_outputs: Mapping[InstanceKey, Mapping[str, str]],
        input_ports: Mapping[str, InputPortSpec],
    ) -> tuple[IncomingEdge, ...]:
        """Read every connection's upstream result and every origin's value.

        Connections keep the instance's own order and origins follow, sorted by
        the input slot they fill: that is the order a variadic input receives.
        """

        incoming: list[IncomingEdge] = []
        for connection in instance.connections:
            edge = connection.edge
            source = _source_outputs(instance, connection.source, upstream)
            value = source.get(edge.from_port)
            if value is None:
                if connection.optional_graph_input and not source:
                    continue
                provider = unsupported_outputs.get(connection.source, {}).get(
                    edge.from_port
                )
                if provider is not None:
                    port = input_ports.get(edge.to_port)
                    label = (
                        (port.title or "").strip() if port is not None else ""
                    ) or edge.to_port.replace("_", " ")
                    raise slot_problem(f"{label} are not produced by {provider}")
                missing_input = gated_outputs.get(connection.source, {}).get(
                    edge.from_port
                )
                if missing_input is not None:
                    port = input_ports.get(edge.to_port)
                    label = (
                        (port.title or "").strip() if port is not None else ""
                    ) or edge.to_port.replace("_", " ")
                    raise slot_problem(
                        f"{label} is not produced because {missing_input} is not connected"
                    )
                raise NodeComputationError(
                    f"Node {instance.key.node_id!r} input {edge.to_port!r} reads "
                    f"{edge.from_port!r} of {_describe(connection.source)}, whose "
                    "stored result has no such output"
                )
            incoming.append(
                IncomingEdge(
                    to_port=edge.to_port,
                    to_plug=edge.to_plug,
                    value=value,
                    projection_path=(
                        None if edge.projection is None else tuple(edge.projection.path)
                    ),
                    conversion_path=edge.conversion_path,
                    map_driven=edge.collection_mode == "map",
                    label=_edge_label(edge),
                    source_node_id=edge.from_node,
                    source_port=edge.from_port,
                    target_node_id=edge.to_node,
                )
            )
        for origin in sorted(
            instance.origins,
            key=lambda origin: (origin.to_port, origin.to_plug or ""),
        ):
            incoming.append(
                IncomingEdge(
                    to_port=origin.to_port,
                    to_plug=origin.to_plug,
                    value=origin.value,
                    projection_path=None,
                    conversion_path=origin.conversion_path,
                    map_driven=origin.collection_mode == "map",
                    label=_origin_label(origin),
                    source_node_id=_ORIGIN_SOURCE_ID,
                    source_port=_ORIGIN_SOURCE_PORT,
                    target_node_id=origin.to_node,
                )
            )
        return tuple(incoming)

    def slot(self, item: IncomingEdge) -> InputSlot:
        """Resolve one incoming edge against the artifact type that arrived."""

        artifact_type = value_key(item.value)
        projection: ArtifactFieldProjection | None = None
        if item.projection_path is not None:
            projection = self._projection_for(item, artifact_type)
            if projection is None:
                raise NodeComputationError(
                    f"{item.label} requests undeclared projection "
                    f"{'.'.join(item.projection_path)!r} on {artifact_type.id}@"
                    f"{artifact_type.schema_version}"
                )
            artifact_type = projection.target
        conversion_path, artifact_type = self._conversions_for(item, artifact_type)
        return InputSlot(
            to_port=item.to_port,
            to_plug=item.to_plug,
            value=item.value,
            projection=projection,
            conversion_path=conversion_path,
            map_driven=item.map_driven,
            label=item.label,
            source_node_id=item.source_node_id,
            source_port=item.source_port,
            target_node_id=item.target_node_id,
        )

    def _projection_for(
        self,
        item: IncomingEdge,
        artifact_type: ArtifactTypeKey,
    ) -> ArtifactFieldProjection | None:
        path = item.projection_path
        if path is None:
            return None
        spec = self._projectable_artifact_types.get(artifact_type)
        if spec is None:
            return None
        return _field_projection_for(spec, path)

    def _conversions_for(
        self,
        item: IncomingEdge,
        artifact_type: ArtifactTypeKey,
    ) -> tuple[tuple[Conversion[Any, Any], ...], ArtifactTypeKey]:
        if len(item.conversion_path) > MAX_ARTIFACT_CONVERSION_HOPS:
            raise NodeComputationError(
                f"{item.label} conversion path exceeds the maximum of "
                f"{MAX_ARTIFACT_CONVERSION_HOPS} steps"
            )
        seen = {artifact_type}
        conversions: list[Conversion[Any, Any]] = []
        source = artifact_type
        for step_index, step in enumerate(item.conversion_path):
            key = ArtifactConversionKey(id=step.id, version=step.version)
            conversion = CANONICAL_ARTIFACT_CONVERSIONS_BY_KEY.get(key)
            if conversion is None:
                raise NodeComputationError(
                    f"{item.label} requests undeclared conversion {key.id!r}@"
                    f"{key.version} at step {step_index + 1}"
                )
            source_key = conversion.source.spec.key
            target_key = conversion.target.spec.key
            if source_key != source:
                raise NodeComputationError(
                    f"{item.label} applies conversion step {step_index + 1} "
                    f"{conversion.id!r}@{conversion.version}, which expects "
                    f"{source_key.id}@{source_key.schema_version}, to "
                    f"{source.id}@{source.schema_version}"
                )
            if target_key in seen:
                raise NodeComputationError(
                    f"{item.label} conversion path repeats artifact type "
                    f"{target_key.id}@{target_key.schema_version} "
                    f"at step {step_index + 1}"
                )
            conversions.append(conversion)
            seen.add(target_key)
            source = target_key
        return tuple(conversions), source


def _source_outputs(
    instance: ExpandedInstance,
    source: InstanceKey,
    upstream: Mapping[InstanceKey, Mapping[str, ArtifactOutputValue]],
) -> Mapping[str, ArtifactOutputValue]:
    outputs = upstream.get(source)
    if outputs is None:
        raise NodeComputationError(
            f"Node {instance.key.node_id!r} is fed by {_describe(source)}, whose "
            "result this computation was not given a fingerprint for"
        )
    return outputs


def _describe(key: InstanceKey) -> str:
    call_path = "/".join(key.call_path) if key.call_path else "(root)"
    return f"instance node={key.node_id!r} graph={key.graph_id!r} call_path={call_path}"


def _edge_label(edge: GraphEdge) -> str:
    return (
        f"Edge {edge.from_node!r}.{edge.from_port!r} -> "
        f"{edge.to_node!r}.{edge.to_port!r}"
    )


def _origin_label(origin: GraphOrigin) -> str:
    return f"Origin {origin.to_node!r}.{origin.to_port!r}"


def _field_projection_for(
    artifact_type: ArtifactTypeSpec,
    path: tuple[str, ...],
) -> ArtifactFieldProjection | None:
    for projection in artifact_type.field_projections:
        if projection.path == path:
            return projection
    return None


__all__: Sequence[str] = ["IncomingEdgeResolver"]
