"""Smart Layout of a Graph document (ADR 0041).

``grafy_core.layout`` arranges boxes, wires and frames. This module reads them
from a Graph and its node catalog, and writes the answer back as positions.
"""

from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass
from math import ceil, floor
from typing import Final
from uuid import UUID

from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, ArtifactTypeKey
from grafy_core.domain.graph_documents import (
    GraphAnnotationLayout,
    GraphDocument,
    GraphNode,
    GraphOrigin,
    GraphPoint,
    GraphPresentationAnnotation,
    GraphPresentationCard,
    GraphPresentationCardLayout,
    GraphPresentationLink,
)
from grafy_core.kernel.project import ProjectDocument, UnknownGraphError
from grafy_core.layout import (
    CELL_SIZE,
    CellPoint,
    CellRect,
    LayoutEdge,
    LayoutGroup,
    LayoutItem,
    LayoutItemKind,
    LayoutResult,
    arrange_compound_canvas,
    place_in_free_space,
)
from grafy_core.layout.sizes import card_size, pixels_to_cells
from pydantic import BaseModel

from grafy_client.canvas_sizes import NodeFace, PortRow, node_size, port_rows
from grafy_client.graph_ports import graph_interface
from grafy_client.models import CatalogNode, NodeCatalog

#: Where the first box of an empty canvas goes, clear of the Web's toolbars.
CANVAS_ORIGIN: Final = CellPoint(4, 5)

_UNKNOWN_NODE_SIZE = (12, 8)
_MAX_SECTION_CELLS = 16_384 // CELL_SIZE


def estimate_canvas_sizes(
    document: GraphDocument,
    catalog: NodeCatalog,
    *,
    project: ProjectDocument | None = None,
) -> dict[str, tuple[int, int]]:
    """Cells each node, card, Agent and note takes, by id.

    A saved size wins. Otherwise a card is as large as its artifact type asks
    for, and a node as its ports, plugs and settings need. ``project`` gives a
    call node the ports of the Graph it calls.
    """
    reader = _CanvasReader(document, catalog, project)
    return {box.id: box.size for box in reader.boxes}


def arrange_document(
    document: GraphDocument,
    catalog: NodeCatalog,
    *,
    project: ProjectDocument | None = None,
    pinned_ids: Collection[str] = (),
    origin: CellPoint | None = None,
) -> GraphDocument:
    """The Graph with every box laid out, and each section around its members.

    Boxes in ``pinned_ids`` keep their exact positions. A card without a saved
    size gets the one it was laid out with, so that it is drawn that large.
    """
    reader = _CanvasReader(document, catalog, project)
    result = arrange_compound_canvas(
        [box.item(pinned=box.id in pinned_ids) for box in reader.boxes],
        reader.edges(),
        reader.groups(),
        origin=origin,
    )
    moved = {box.id for box in reader.boxes} - set(pinned_ids)
    return _written(document, reader, result, moved, move_sections=True)


def place_new_items(
    document: GraphDocument,
    new_ids: Collection[str],
    catalog: NodeCatalog,
    *,
    project: ProjectDocument | None = None,
) -> GraphDocument:
    """The Graph with ``new_ids`` on free cells and everything else untouched.

    A new id may name a node, a card, an Agent, a note or an empty section.
    """
    reader = _CanvasReader(document, catalog, project)
    result = place_in_free_space(
        [box.item(pinned=True) for box in reader.boxes if box.id not in new_ids],
        reader.groups(new_ids),
        [box.item(pinned=False) for box in reader.boxes if box.id in new_ids],
        reader.edges(),
        origin=CANVAS_ORIGIN,
    )
    return _written(document, reader, result, set(new_ids), move_sections=False)


# --- Reading a document ------------------------------------------------------


@dataclass(frozen=True, slots=True)
class _Box:
    id: str
    kind: LayoutItemKind
    position: GraphPoint
    #: The size on the canvas in pixels. Cells round it up.
    width: float
    height: float
    service_provider: bool = False
    group_id: str | None = None

    @property
    def size(self) -> tuple[int, int]:
        return pixels_to_cells(self.width), pixels_to_cells(self.height)

    def item(self, *, pinned: bool) -> LayoutItem:
        """The box in cells. One that stays covers every cell it touches."""
        rect = CellRect(
            floor(self.position.x / CELL_SIZE + 0.5),
            floor(self.position.y / CELL_SIZE + 0.5),
            *self.size,
        )
        if pinned:
            rect = _covering(self.position, self.width, self.height)
        return LayoutItem(
            self.id,
            self.kind,
            rect.width,
            rect.height,
            group_id=self.group_id,
            service_provider=self.service_provider,
            orig_col=rect.col,
            orig_row=rect.row,
            pinned=pinned,
        )


def _covering(position: GraphPoint, width: float, height: float) -> CellRect:
    col, row = floor(position.x / CELL_SIZE), floor(position.y / CELL_SIZE)
    return CellRect(
        col,
        row,
        ceil((position.x + width) / CELL_SIZE) - col,
        ceil((position.y + height) / CELL_SIZE) - row,
    )


class _Projection(BaseModel):
    path: tuple[str, ...]
    target_artifact_type: ArtifactTypeKey


class _ListedType(BaseModel):
    """The part of a catalog artifact type that decides how a card looks."""

    key: ArtifactTypeKey
    preview_kind: str | None = None
    field_projections: tuple[_Projection, ...] = ()


class _CanvasReader:
    def __init__(
        self,
        document: GraphDocument,
        catalog: NodeCatalog,
        project: ProjectDocument | None,
    ) -> None:
        self._document = document
        self._catalog = catalog
        self._project = project
        self._operators = {
            (node.operator_id, node.operator_version): node for node in catalog.nodes
        }
        listed = map(_ListedType.model_validate, catalog.artifact_types)
        self._artifact_types = {entry.key: entry for entry in listed}
        self._section_of: dict[str, str] = {}
        for section in self.sections:
            for member in section.member_ids:
                _ = self._section_of.setdefault(member, section.id)
        self._faces = {node.id: self._face(node) for node in document.nodes}
        self.boxes = [*self._read_boxes()]

    @property
    def sections(self) -> list[GraphPresentationAnnotation]:
        annotations = self._document.presentation.annotations
        return [entry for entry in annotations if entry.kind == "section"]

    def groups(self, new_ids: Collection[str] = ()) -> list[LayoutGroup]:
        """The frames. One among ``new_ids`` has a size and no place yet."""
        groups: list[LayoutGroup] = []
        for section in self.sections:
            rect = _covering(
                section.position, section.layout.width, section.layout.height
            )
            if section.id in new_ids:
                width = pixels_to_cells(section.layout.width)
                height = pixels_to_cells(section.layout.height)
                groups.append(LayoutGroup(section.id, None, None, width, height))
                continue
            groups.append(
                LayoutGroup(section.id, rect.col, rect.row, rect.width, rect.height)
            )
        return groups

    def _read_boxes(self) -> Iterable[_Box]:
        for node in self._document.nodes:
            face = self._faces[node.id]
            cols, rows = _UNKNOWN_NODE_SIZE if face is None else node_size(node, face)
            outputs = () if face is None else face.outputs
            yield self._box(
                node.id,
                "node",
                node.position,
                cols * CELL_SIZE,
                rows * CELL_SIZE,
                service_provider=bool(outputs)
                and all(port.kind == "service" for port in outputs),
            )
        for agent in self._document.agents:
            yield self._box(agent.id, "node", agent.position, agent.width, agent.height)
        for card in self._document.presentation.cards:
            width, height = self.card_pixels(card)
            yield self._box(card.id, "card", card.position, width, height)
        for note in self._document.presentation.annotations:
            if note.kind != "section":
                size = note.layout
                yield self._box(note.id, "note", note.position, size.width, size.height)

    def _box(
        self,
        item_id: str,
        kind: LayoutItemKind,
        position: GraphPoint,
        width: float,
        height: float,
        *,
        service_provider: bool = False,
    ) -> _Box:
        return _Box(
            item_id,
            kind,
            position,
            width,
            height,
            service_provider=service_provider,
            group_id=self._section_of.get(item_id),
        )

    # --- Cards ---

    def _card_type(self, card: GraphPresentationCard) -> ArtifactTypeKey | None:
        """The type a card shows: its own artifact's, or the output it follows."""
        if card.artifact_ref is not None:
            ref = card.artifact_ref
            return ArtifactTypeKey(ref.artifact_type, ref.schema_version)
        nodes = {node.id: node for node in self._document.nodes}
        for link in self._document.presentation.links:
            if link.target_card_id != card.id:
                continue
            node = nodes.get(link.source_node_id)
            output = None if node is None else self._output_type(node, link)
            if output is None or link.projection is None:
                return output
            entry = self._artifact_types.get(output)
            for projection in () if entry is None else entry.field_projections:
                if projection.path == link.projection.path:
                    return projection.target_artifact_type
        return None

    def _output_type(
        self, node: GraphNode, link: GraphPresentationLink
    ) -> ArtifactTypeKey | None:
        operator = self._operator(node)
        for port in () if operator is None else operator.outputs:
            if port.name != link.source_port_name:
                continue
            if port.artifact_type_variable is None:
                return port.artifact_type
            return node.artifact_type_binding_map().get(port.artifact_type_variable)
        return None

    def _preview_kind(self, card: GraphPresentationCard) -> str | None:
        key = self._card_type(card)
        entry = None if key is None else self._artifact_types.get(key)
        return None if entry is None else entry.preview_kind

    def card_pixels(self, card: GraphPresentationCard) -> tuple[float, float]:
        key = self._card_type(card)
        cols, rows = card_size(
            None if key is None else key.id, self._preview_kind(card)
        )
        width: float = cols * CELL_SIZE
        height: float = rows * CELL_SIZE
        if card.layout is not None:
            width = card.layout.width or width
            height = card.layout.body_height or height
        return width, height

    def fits_its_image(self, card: GraphPresentationCard) -> bool:
        """An image card takes its height from the picture, so it has no size."""
        return self._preview_kind(card) == "image"

    # --- Nodes ---

    def _operator(self, node: GraphNode) -> CatalogNode | None:
        return self._operators.get((node.operator_id, node.operator_version))

    def _face(self, node: GraphNode) -> NodeFace | None:
        wired = [
            edge.to_port
            for edge in self._document.edges
            if edge.to_node == node.id and edge.enabled
        ]
        wired += [o.to_port for o in self._document.origins if o.to_node == node.id]
        if node.kind == "call":
            return self._call_face(node, wired)
        operator = self._operator(node)
        if operator is None:
            return None
        settings = {
            port.name: port.config_field
            for port in operator.config_input_ports
            if port.name in wired and port.config_field is not None
        }
        return NodeFace(
            [PortRow(p.name, p.kind, p.instance_plugs) for p in operator.inputs],
            [PortRow(p.name, p.kind) for p in operator.outputs],
            config_schema=operator.config_schema,
            wired_ports=frozenset(wired),
            wired_settings=settings,
        )

    def _call_face(self, node: GraphNode, wired: list[str]) -> NodeFace | None:
        if self._project is None:
            return None
        try:
            face = graph_interface(self._project, node.operator_id, self._catalog)
        except UnknownGraphError:
            return None
        return NodeFace(
            [
                PortRow(p.name, p.contract.kind, p.contract.instance_plugs)
                for p in face.inputs
            ],
            [PortRow(p.name, p.contract.kind) for p in face.outputs],
            wired_ports=frozenset(wired),
        )

    # --- Wires ---

    def edges(self) -> list[LayoutEdge]:
        """Everything the canvas draws a pipe for, with the rows it runs between."""
        document = self._document
        inputs = {
            node.id: {}
            if (face := self._faces[node.id]) is None
            else port_rows(node, face)
            for node in document.nodes
        }
        outputs = {
            node_id: {port.name: 1 + row for row, port in enumerate(face.outputs)}
            for node_id, face in self._faces.items()
            if face is not None
        }
        # An artifact card has its output near its foot.
        card_rows = {
            box.id: max(2, box.size[1] - 2) for box in self.boxes if box.kind == "card"
        }

        edges = [
            LayoutEdge(
                edge.from_node,
                edge.to_node,
                outputs.get(edge.from_node, {}).get(edge.from_port, 1),
                inputs.get(edge.to_node, {}).get((edge.to_port, edge.to_plug), 1),
            )
            for edge in document.edges
            if edge.enabled
        ]
        for origin in document.origins:
            row = inputs.get(origin.to_node, {}).get(
                (origin.to_port, origin.to_plug), 1
            )
            edges += [
                LayoutEdge(card_id, origin.to_node, card_rows[card_id], row, "origin")
                for card_id in _source_cards(origin, document.presentation.cards)
                if card_id in card_rows
            ]
        edges += [
            LayoutEdge(
                link.source_node_id,
                link.target_card_id,
                outputs.get(link.source_node_id, {}).get(link.source_port_name, 1),
                1,
                "output_card",
            )
            for link in document.presentation.links
        ]
        edges += [
            LayoutEdge(link.node_id, agent.id, 1, 1, "binding")
            for agent in document.agents
            for link in (*agent.context, *agent.tools)
            if link.node_id is not None
        ]
        # A selection binding adds no order between cards that data connects.
        connected = {frozenset((edge.source_id, edge.target_id)) for edge in edges}
        for binding in document.presentation.bindings:
            source, target = binding.source_card_id, binding.target_card_id
            if frozenset((source, target)) not in connected:
                edges.append(
                    LayoutEdge(source, target, card_rows.get(source, 1), 1, "binding")
                )
        return edges


def _references(
    value: ArtifactRef | ArtifactRefSequence,
) -> set[tuple[str, int, UUID]]:
    refs = [value] if isinstance(value, ArtifactRef) else value.item_refs
    return {(ref.artifact_type, ref.schema_version, ref.artifact_id) for ref in refs}


def _source_cards(
    origin: GraphOrigin, cards: Iterable[GraphPresentationCard]
) -> list[str]:
    """The cards a stored input comes from, each once.

    An older origin does not name them. Then every card counts whose artifacts
    are all among the ones the origin holds.
    """
    if origin.source_card_ids is not None:
        named = [card_id for card_id in origin.source_card_ids if card_id is not None]
        return list(dict.fromkeys(named))
    held = _references(origin.value)
    return [
        card.id
        for card in cards
        if card.artifact_ref is not None
        and (shown := _references(card.artifact_ref))
        and shown <= held
    ]


# --- Writing it back ---------------------------------------------------------


def _written(
    document: GraphDocument,
    reader: _CanvasReader,
    result: LayoutResult,
    moved: Collection[str],
    *,
    move_sections: bool,
) -> GraphDocument:
    points: Mapping[str, GraphPoint] = {
        item_id: _pixels(cell)
        for item_id, cell in result.positions.items()
        if item_id in moved
    }

    def card_at(card: GraphPresentationCard) -> GraphPresentationCard:
        if card.id not in points:
            return card
        layout = card.layout
        if layout is None and not reader.fits_its_image(card):
            width, height = reader.card_pixels(card)
            layout = GraphPresentationCardLayout(width=width, body_height=height)
        return card.model_copy(update={"position": points[card.id], "layout": layout})

    def annotation_at(
        annotation: GraphPresentationAnnotation,
    ) -> GraphPresentationAnnotation:
        if annotation.id in points:
            return annotation.model_copy(update={"position": points[annotation.id]})
        frame = result.frames.get(annotation.id)
        if frame is None or not (move_sections or annotation.id in moved):
            return annotation
        layout = annotation.layout
        if any(box.group_id == annotation.id for box in reader.boxes):
            layout = GraphAnnotationLayout(
                width=min(frame.width, _MAX_SECTION_CELLS) * CELL_SIZE,
                height=min(frame.height, _MAX_SECTION_CELLS) * CELL_SIZE,
            )
        return annotation.model_copy(
            update={"position": _pixels(frame.corner), "layout": layout}
        )

    presentation = document.presentation
    return document.with_topology(
        nodes=tuple(
            node.model_copy(update={"position": points.get(node.id, node.position)})
            for node in document.nodes
        ),
        agents=tuple(
            agent.model_copy(update={"position": points.get(agent.id, agent.position)})
            for agent in document.agents
        ),
        presentation=presentation.model_copy(
            update={
                "cards": tuple(card_at(card) for card in presentation.cards),
                "annotations": tuple(
                    annotation_at(entry) for entry in presentation.annotations
                ),
            }
        ),
    )


def _pixels(cell: CellPoint) -> GraphPoint:
    return GraphPoint(x=float(cell.col * CELL_SIZE), y=float(cell.row * CELL_SIZE))
