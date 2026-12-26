"""Check the proposed feed and its consumers in every expanded call."""

from uuid import UUID

from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, ArtifactTypeKey
from grafy_core.artifacts.conversion_types import ArtifactConversionKey
from grafy_core.artifacts.conversions import CANONICAL_ARTIFACT_CONVERSIONS_BY_KEY
from grafy_core.domain.collaboration import ProjectHead
from grafy_core.domain.graph_documents import (
    CanvasEdge,
    CanvasNode,
    CanvasOrigin,
    CardSourceArtifact,
    GraphConversion,
)
from grafy_core.kernel.expansion import expand_canvas
from grafy_core.kernel.instances import ExpandedInstance, InstanceKey
from grafy_core.kernel.interface import PortContract, PortResolver
from grafy_core.nodes import PortShape
from grafy_core.nodes.config_ports import is_config_port_name
from grafy_core.ports.artifacts import ArtifactRepositoryPort

from grafy_api.features.python_nodes.contracts import PythonAddInputOrigin
from grafy_api.features.python_nodes.errors import invalid


def _refs(value: ArtifactRef | ArtifactRefSequence) -> list[ArtifactRef]:
    return [value] if isinstance(value, ArtifactRef) else value.item_refs


def _matches(ref: ArtifactRef, stored: ArtifactRef) -> bool:
    return (
        ref.artifact_id == stored.artifact_id
        and ref.key() == stored.key()
        and (ref.content_hash is None or ref.content_hash == stored.content_hash)
    )


async def resolve_origin(
    artifacts: ArtifactRepositoryPort, head: ProjectHead, origin: PythonAddInputOrigin
) -> ArtifactRef | ArtifactRefSequence:
    """Check each contribution and pin omitted content hashes for exact reads."""
    refs = _refs(origin.value)
    if not refs and origin.collection_mode == "map":
        raise invalid("incompatible_shape", "Mapping requires a nonempty sequence.")
    found = await artifacts.get_many(
        head.workspace_id, {ref.artifact_id for ref in refs}
    )
    owners = set(origin.source_card_ids or ())
    contributions: set[tuple[str, UUID]] = set()
    for card in head.document.cards:
        if card.id not in owners or not isinstance(card.source, CardSourceArtifact):
            continue
        for item in _refs(card.source.artifact_ref):
            artifact = found.get(item.artifact_id)
            if artifact is not None and _matches(item, artifact.ref()):
                contributions.add((card.id, item.artifact_id))
    resolved: list[ArtifactRef] = []
    for index, ref in enumerate(refs):
        stored = found.get(ref.artifact_id)
        if stored is None:
            raise invalid(
                "missing_artifact",
                "The placed artifact is unavailable in this Workspace.",
            )
        exact = stored.ref()
        if not _matches(ref, exact):
            raise invalid(
                "artifact_mismatch",
                "The artifact type, schema version or content hash does not match the stored artifact.",
            )
        owner = origin.source_card_ids[index] if origin.source_card_ids else None
        if owner is not None and (owner, ref.artifact_id) not in contributions:
            raise invalid(
                "invalid_source_card",
                "The source card must exist and hold this artifact.",
            )
        resolved.append(exact)
    if isinstance(origin.value, ArtifactRefSequence):
        return origin.value.model_copy(update={"item_refs": resolved})
    return resolved[0]


def _mapped(instance: ExpandedInstance) -> bool:
    return any(c.edge.collection_mode == "map" for c in instance.connections) or any(
        o.collection_mode == "map" for o in instance.origins
    )


def _output(
    source: ExpandedInstance, name: str, resolver: PortResolver
) -> tuple[ArtifactTypeKey, PortShape]:
    ports = resolver.ports_of(source.node)
    if ports is not None:
        for port in ports.outputs:
            if port.name != name:
                continue
            if port.kind != "artifact" or port.artifact_type is None:
                raise invalid(
                    "incompatible_type",
                    "Choose an output with a concrete artifact type.",
                )
            return port.artifact_type, PortShape.MANY if _mapped(source) else port.shape
    raise invalid("missing_output", "The source output cannot be resolved.")


def _converted(
    key: ArtifactTypeKey, path: tuple[GraphConversion, ...]
) -> ArtifactTypeKey:
    seen = {key}
    for step in path:
        conversion = CANONICAL_ARTIFACT_CONVERSIONS_BY_KEY.get(
            ArtifactConversionKey(step.id, step.version)
        )
        if (
            conversion is None
            or conversion.source.spec.key != key
            or conversion.target.spec.key in seen
        ):
            raise invalid(
                "invalid_conversion",
                "The conversion path is unavailable, disconnected or cyclic.",
            )
        key = conversion.target.spec.key
        seen.add(key)
    return key


def _check_feed(
    feed: CanvasEdge | CanvasOrigin,
    target: PortContract,
    key: ArtifactTypeKey,
    shape: PortShape,
) -> None:
    if _converted(key, feed.conversion_path) != target.artifact_type:
        raise invalid(
            "incompatible_type", f"Artifact type does not match input {target.name!r}."
        )
    if feed.collection_mode == "map":
        if shape != PortShape.MANY:
            raise invalid("incompatible_shape", "Mapping requires a sequence.")
    elif shape not in target.accepted_shapes:
        raise invalid(
            "incompatible_shape", f"Source shape does not match input {target.name!r}."
        )


def _check_consumers(
    instance: ExpandedInstance, mapped: set[InstanceKey], resolver: PortResolver
) -> None:
    for connection in instance.connections:
        edge = connection.edge
        if connection.source not in mapped or edge.collection_mode == "map":
            continue
        if is_config_port_name(edge.to_port):
            raise invalid(
                "incompatible_shape",
                f"Mapping would send a sequence to {instance.node.id}.{edge.to_port}, "
                "which is a setting and does not accept sequences.",
            )
        ports = resolver.ports_of(instance.node)
        if ports is None:
            continue
        for port in ports.inputs:
            if port.name == edge.to_port and PortShape.MANY not in port.accepted_shapes:
                raise invalid(
                    "incompatible_shape",
                    f"Mapping would send a sequence to {instance.node.id}.{port.name}, "
                    "which does not accept sequences.",
                )


def validate_input(
    head: ProjectHead,
    node: CanvasNode,
    name: str,
    feed: CanvasEdge | CanvasOrigin | None,
    resolver: PortResolver,
) -> None:
    document = head.document.replace_node(node)
    for existing in (*document.edges, *document.origins):
        if isinstance(existing, CanvasEdge) and not existing.enabled:
            continue
        if existing.to_node == node.id and existing.to_port == name:
            raise invalid("duplicate_feed", f"Input {name!r} already has a feed.")
    if feed is None:
        return
    ports = resolver.ports_of(node)
    if ports is None:
        raise invalid(
            "missing_operator", "Python execution is unavailable in this catalog."
        )
    target = next((port for port in ports.inputs if port.name == name), None)
    if target is None:
        raise invalid("missing_input", f"The new input {name!r} cannot be resolved.")
    if isinstance(feed, CanvasEdge):
        if not any(n.id == feed.from_node for n in document.nodes):
            raise invalid("missing_source", "The source node does not exist.")
        if any(existing.id == feed.id for existing in document.edges):
            raise invalid("duplicate_edge", "A connection with this id already exists.")
        proposed = document.with_changes(edges=(*document.edges, feed))
    else:
        proposed = document.with_changes(origins=(*document.origins, feed))
        value = feed.value
        key = ArtifactTypeKey(value.artifact_type, value.schema_version)
        shape = PortShape.ONE if isinstance(value, ArtifactRef) else PortShape.MANY
        _check_feed(feed, target, key, shape)

    project_id = str(head.project_id)
    graph = expand_canvas(
        proposed, project_id=project_id, ports=resolver, tolerant=True
    )
    if any(key.node_id == node.id for key in graph.cyclic):
        raise invalid("cycle", "The new connection would depend on a cycle.")

    # The same wire can read a scalar on the canvas and a sequence inside a
    # call. An external feed, conversely, may be absent from the called Graph.
    affected: set[InstanceKey] = set()
    for instance in graph.instances.values():
        if instance.key.node_id != node.id:
            continue
        if isinstance(feed, CanvasEdge):
            for connection in instance.connections:
                if connection.edge.id != feed.id:
                    continue
                source = graph.instances[connection.source]
                key, shape = _output(source, connection.edge.from_port, resolver)
                _check_feed(feed, target, key, shape)
                affected.add(instance.key)
        elif any(origin.id == feed.id for origin in instance.origins):
            affected.add(instance.key)
    if InstanceKey(project_id, (), node.id) not in affected:
        raise invalid("missing_output", "The source output cannot be resolved.")

    mapped = {key for key in affected if _mapped(graph.instances[key])}
    if mapped:
        if not ports.outputs or any(
            port.shape != PortShape.ONE for port in ports.outputs
        ):
            raise invalid("incompatible_shape", "Mapping requires scalar outputs.")
        for instance in graph.instances.values():
            _check_consumers(instance, mapped, resolver)

    if graph.broken or graph.uninvocable:
        before = expand_canvas(
            head.document, project_id=project_id, ports=resolver, tolerant=True
        )
        for broken in graph.broken:
            if broken not in before.broken:
                raise invalid(
                    "missing_port",
                    f"Call {broken.call.node_id!r} would lose {broken.direction} {broken.port!r}.",
                )
        for call in graph.uninvocable:
            if call not in before.uninvocable:
                raise invalid(
                    "invalid_call",
                    f"Call {call.call.node_id!r} would no longer be runnable.",
                )
