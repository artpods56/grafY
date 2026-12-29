"""Canvas document to canvas drawing-spec resolution."""

from dataclasses import dataclass
from uuid import UUID

from grafy_core.artifacts import ArtifactObject, ArtifactRef, ArtifactRefSequence
from grafy_core.artifacts.names import artifact_source_name
from grafy_core.domain.graph_documents import CanvasCard, CanvasOrigin

from grafy_core.domain.identity import WorkspaceAccess
from grafy_core.kernel.project import CanvasDocument

from grafy_api.features.renders import layout
from grafy_api.features.renders.draw import canvas as draw
from grafy_api.features.renders.models import WorldBoundsResponse
from grafy_api.features.renders.resolution.common import stored_ref
from grafy_api.features.renders.resolution.content import ContentResolution


def _name(artifact: ArtifactObject | None) -> str | None:
    if artifact is None:
        return None
    return artifact_source_name(
        artifact.library_name, artifact.library_provenance, artifact.metadata
    )


@dataclass(frozen=True, slots=True)
class _Sources:
    cards: tuple[str, ...]
    direct: tuple[ArtifactRef, ...]

    def port(
        self, name: str, artifacts: dict[UUID, ArtifactObject]
    ) -> draw.CanvasInputSpec:
        label = None
        if self.direct:
            first = self.direct[0]
            label = (
                _name(artifacts.get(first.artifact_id))
                or f"{first.artifact_type} · {str(first.artifact_id)[:8]}"
            )
            if len(self.direct) > 1:
                label = f"{len(self.direct)} × {label}"
        return draw.CanvasInputSpec(name, self.cards, label)


def _refs(value: ArtifactRef | ArtifactRefSequence) -> tuple[ArtifactRef, ...]:
    return (value,) if isinstance(value, ArtifactRef) else tuple(value.item_refs)


def _sources(
    origin: CanvasOrigin,
    operator: str,
    cards: dict[str, CanvasCard],
) -> _Sources:
    """A cropped-out source still names its value. Never draw a wire off the picture."""
    managed = (operator, origin.to_port) in {
        ("table.apply_decisions", "decisions"),
        ("sequence.apply_corrections", "corrected"),
        ("value.apply_correction", "corrected"),
    }
    refs = _refs(origin.value)
    sources: list[str] = []
    remaining = set(range(len(refs)))
    if origin.source_card_ids is not None:
        for index, owner in enumerate(origin.source_card_ids):
            if owner is not None and owner in cards:
                sources.append(owner)
                remaining.remove(index)
    elif not managed:
        # Legacy connections recorded only the value. Claim each reference once.
        for card in cards.values():
            if not remaining:
                break
            if card.source is None or card.source.kind != "artifact":
                continue
            ids = {ref.artifact_id for ref in _refs(card.source.artifact_ref)}
            slots = {i for i in remaining if refs[i].artifact_id in ids}
            if ids and {refs[i].artifact_id for i in slots} == ids:
                sources.append(card.id)
                remaining -= slots
    if managed or origin.to_port.startswith("config."):
        remaining.clear()
    return _Sources(
        tuple(dict.fromkeys(sources)), tuple(refs[i] for i in sorted(remaining))
    )


class CanvasResolution:
    """Resolve canvas frames, nodes, cards, edges, links and notes."""

    def __init__(self, *, content: ContentResolution) -> None:
        self._content = content

    async def canvas_spec(
        self,
        access: WorkspaceAccess,
        document: CanvasDocument,
        *,
        part: layout.CanvasPart,
        world_bounds: WorldBoundsResponse,
    ) -> draw.CanvasSpec:
        artifact_ids: list[UUID] = []
        for card in part.cards:
            ref = stored_ref(card)
            if ref is not None:
                artifact_ids.append(ref.artifact_id)
        by_node: dict[str, dict[tuple[str, str | None], _Sources]] = {
            node.id: {} for node in part.nodes
        }
        operators = {node.id: node.operator_id for node in part.nodes}
        visible_cards = {card.id: card for card in part.cards}
        for origin in document.origins:
            if origin.to_node not in operators:
                continue
            sources = _sources(origin, operators[origin.to_node], visible_cards)
            if sources.cards or sources.direct:
                by_node[origin.to_node][origin.to_port, origin.to_plug] = sources
            if sources.direct:
                artifact_ids.append(sources.direct[0].artifact_id)
        artifacts = await self._content.get_many(access.workspace_id, artifact_ids)

        nodes: list[draw.CanvasNodeSpec] = []
        for node in part.nodes:
            rect = layout.node_world_rect(node)
            inputs: dict[tuple[str, str | None], _Sources] = {
                (plug.port, plug.id): _Sources((), ()) for plug in node.input_plugs
            }
            inputs.update(by_node[node.id])
            output_ports = tuple(
                dict.fromkeys(
                    edge.from_port
                    for edge in document.edges
                    if edge.from_node == node.id
                )
            )
            nodes.append(
                draw.CanvasNodeSpec(
                    id=node.id,
                    operator_id=node.operator_id,
                    operator_version=node.operator_version,
                    x=rect[0],
                    y=rect[1],
                    width=rect[2] - rect[0],
                    height=rect[3] - rect[1],
                    input_ports=tuple(
                        sources.port(port, artifacts)
                        for (port, _), sources in inputs.items()
                    ),
                    output_ports=output_ports,
                    focused=part.focused,
                )
            )
        thumbnails: dict[UUID, bytes | None] = {}
        cards: list[draw.CanvasCardSpec] = []
        for card in part.cards:
            rect = layout.card_world_rect(card)
            artifact_type: str | None = None
            thumbnail: bytes | None = None
            ref = stored_ref(card)
            artifact = artifacts.get(ref.artifact_id) if ref is not None else None
            if artifact is not None:
                artifact_type = artifact.artifact_type
                if artifact.id not in thumbnails:
                    thumbnails[artifact.id] = await self._content.thumbnail(
                        access.workspace_id, artifact
                    )
                thumbnail = thumbnails[artifact.id]
            cards.append(
                draw.CanvasCardSpec(
                    id=card.id,
                    title=card.title or _name(artifact) or card.id,
                    artifact_type=artifact_type,
                    x=rect[0],
                    y=rect[1],
                    width=rect[2] - rect[0],
                    height=rect[3] - rect[1],
                    thumbnail=thumbnail,
                )
            )
        shown_nodes = {node.id for node in part.nodes}
        edges = [
            draw.CanvasEdgeSpec(
                from_node=edge.from_node,
                from_port=edge.from_port,
                to_node=edge.to_node,
                to_port=edge.to_port,
                enabled=edge.enabled,
            )
            for edge in document.edges
            if edge.from_node in shown_nodes and edge.to_node in shown_nodes
        ]
        links = [
            draw.CanvasLinkSpec(
                source_node_id=card.source.node_id, target_card_id=card.id
            )
            for card in part.cards
            if card.source is not None
            and card.source.kind == "output"
            and card.source.node_id in shown_nodes
        ]
        frames: list[draw.CanvasFrameSpec] = []
        for graph in part.graphs:
            rect = layout.graph_world_rect(document, graph)
            frames.append(
                draw.CanvasFrameSpec(
                    id=graph.id,
                    name=graph.name,
                    color=graph.color,
                    x=rect[0],
                    y=rect[1],
                    width=rect[2] - rect[0],
                    height=rect[3] - rect[1],
                )
            )
        notes = [
            draw.CanvasNoteSpec(
                id=note.id,
                text=note.text,
                color=note.color,
                x=note.position.x,
                y=note.position.y,
                width=note.layout.width,
                height=note.layout.height,
            )
            for note in part.notes
        ]
        return draw.CanvasSpec(
            world_bounds=world_bounds,
            nodes=tuple(nodes),
            cards=tuple(cards),
            edges=tuple(edges),
            links=tuple(links),
            frames=tuple(frames),
            notes=tuple(notes),
        )


__all__ = ["CanvasResolution"]
