"""Canvas document to canvas drawing-spec resolution."""

from uuid import UUID

from grafy_core.artifacts import ArtifactObject
from grafy_core.artifacts.names import artifact_source_name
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
        # Only wire sources and targets visible together in this render.
        visible_cards = {card.id for card in part.cards}
        by_node: dict[str, dict[tuple[str, str | None], tuple[str, ...]]] = {
            node.id: {(plug.port, plug.id): () for plug in node.input_plugs}
            for node in part.nodes
        }
        for origin in document.origins:
            if origin.to_node not in by_node:
                continue
            owners = dict.fromkeys(
                owner
                for owner in origin.source_card_ids or ()
                if owner is not None and owner in visible_cards
            )
            if owners:
                by_node[origin.to_node][origin.to_port, origin.to_plug] = tuple(owners)
        artifacts = await self._content.get_many(access.workspace_id, artifact_ids)

        nodes: list[draw.CanvasNodeSpec] = []
        for node in part.nodes:
            rect = layout.node_world_rect(node)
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
                        draw.CanvasInputSpec(port, owners)
                        for (port, _), owners in by_node[node.id].items()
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
