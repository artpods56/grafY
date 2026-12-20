"""Graph document to canvas drawing-spec resolution."""

from collections.abc import Sequence
from uuid import UUID

from grafy_core.domain.graph_documents import GraphDocument
from grafy_core.domain.identity import WorkspaceAccess

from grafy_api.features.renders import layout
from grafy_api.features.renders.draw import canvas as draw
from grafy_api.features.renders.models import WorldBoundsResponse
from grafy_api.features.renders.resolution.common import first_ref
from grafy_api.features.renders.resolution.content import ContentResolution


class CanvasResolution:
    """Resolve canvas nodes, cards, edges, links, and annotations."""

    def __init__(self, *, content: ContentResolution) -> None:
        self._content = content

    async def canvas_spec(
        self,
        access: WorkspaceAccess,
        document: GraphDocument,
        *,
        focus: Sequence[str] | None,
        world_bounds: WorldBoundsResponse,
    ) -> draw.CanvasSpec:
        focus_set = None if focus is None else set(focus)
        nodes: list[draw.CanvasNodeSpec] = []
        for node in document.nodes:
            if focus_set is not None and node.id not in focus_set:
                continue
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
                        dict.fromkeys(plug.port for plug in node.input_plugs)
                    ),
                    output_ports=output_ports,
                    focused=focus_set is not None,
                )
            )
        visible_cards = {
            viewer.id
            for viewer in document.presentation.viewers
            if focus_set is None
            or any(
                link.source_node_id in focus_set and link.target_viewer_id == viewer.id
                for link in document.presentation.links
            )
        }
        visible_viewers = [
            viewer
            for viewer in document.presentation.viewers
            if viewer.id in visible_cards
        ]
        artifact_ids: list[UUID] = []
        for viewer in visible_viewers:
            ref = first_ref(viewer.artifact_ref)
            if ref is not None:
                artifact_ids.append(ref.artifact_id)
        artifacts = await self._content.get_many(access.workspace_id, artifact_ids)

        thumbnails: dict[UUID, bytes | None] = {}
        cards: list[draw.CanvasCardSpec] = []
        for viewer in visible_viewers:
            rect = layout.card_world_rect(viewer)
            artifact_type: str | None = None
            thumbnail: bytes | None = None
            ref = first_ref(viewer.artifact_ref)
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
                    id=viewer.id,
                    title=viewer.title or viewer.id,
                    artifact_type=artifact_type,
                    x=rect[0],
                    y=rect[1],
                    width=rect[2] - rect[0],
                    height=rect[3] - rect[1],
                    thumbnail=thumbnail,
                )
            )
        edges = [
            draw.CanvasEdgeSpec(
                from_node=edge.from_node,
                from_port=edge.from_port,
                to_node=edge.to_node,
                to_port=edge.to_port,
                enabled=edge.enabled,
            )
            for edge in document.edges
            if focus_set is None
            or (edge.from_node in focus_set and edge.to_node in focus_set)
        ]
        links = [
            draw.CanvasLinkSpec(
                source_node_id=link.source_node_id,
                target_viewer_id=link.target_viewer_id,
            )
            for link in document.presentation.links
            if focus_set is None
            or (
                link.source_node_id in focus_set
                and link.target_viewer_id in visible_cards
            )
        ]
        annotations = (
            []
            if focus_set is not None
            else [
                draw.CanvasAnnotationSpec(
                    id=annotation.id,
                    kind=annotation.kind,
                    title=annotation.title,
                    text=annotation.text,
                    color=annotation.color,
                    x=annotation.position.x,
                    y=annotation.position.y,
                    width=annotation.layout.width,
                    height=annotation.layout.height,
                )
                for annotation in document.presentation.annotations
            ]
        )
        return draw.CanvasSpec(
            world_bounds=world_bounds,
            nodes=tuple(nodes),
            cards=tuple(cards),
            edges=tuple(edges),
            links=tuple(links),
            annotations=tuple(annotations),
        )


__all__ = ["CanvasResolution"]
