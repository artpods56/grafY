"""Smart Layout of a Project's canvas (ADR 0041).

``grafy_core.layout`` arranges boxes, wires and frames. This module reads them
from the canvas and the node catalog, and writes the answer back as positions.
"""

from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass
from math import ceil, floor
from typing import Final
from uuid import UUID

from grafy_core.artifacts import ArtifactRef, ArtifactRefSequence, ArtifactTypeKey
from grafy_core.domain.graph_documents import (
    CanvasCard,
    CanvasGraph,
    CanvasNode,
    CanvasNote,
    CanvasOrigin,
    CardSourceOutput,
    GraphPoint,
    GraphPresentationCardLayout,
)
from grafy_core.kernel.project import CanvasDocument
from grafy_core.kernel.interface import CanvasInterfaces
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
from grafy_client.graph_ports import CatalogPortResolver
from grafy_client.models import CatalogNode, NodeCatalog

#: Where the first box of an empty canvas goes, clear of the Web's toolbars.
CANVAS_ORIGIN: Final = CellPoint(4, 5)

_UNKNOWN_NODE_SIZE = (12, 8)


def estimate_canvas_sizes(
    canvas: CanvasDocument, catalog: NodeCatalog
) -> dict[str, tuple[int, int]]:
    """Cells each node, card and note takes, by id.

    A saved size wins. Otherwise a card is as large as its artifact type asks
    for, and a node as its ports, plugs and settings need. A call node has the
    ports of the Graph it calls.
    """
    return {box.id: box.size for box in _CanvasReader(canvas, catalog).boxes}


def arrange_document(
    canvas: CanvasDocument,
    catalog: NodeCatalog,
    *,
    graph_id: str | None = None,
    pinned_ids: Collection[str] = (),
    origin: CellPoint | None = None,
) -> CanvasDocument:
    """The canvas with every box laid out, each Graph as one block.

    With ``graph_id`` only that Graph is laid out, where it stands; a neighbour
    moves, as a whole, only when the Graph grew into it. Boxes in ``pinned_ids``
    keep their exact positions. A card without a saved size gets the one it was
    laid out with, so that it is drawn that large.
    """
    reader = _CanvasReader(canvas, catalog)
    items = {box.key: box.item(pinned=box.id in pinned_ids) for box in reader.boxes}
    result = arrange_compound_canvas(
        list(items.values()),
        reader.edges(),
        reader.frames(items),
        scope_group_ids=None if graph_id is None else {graph_id},
        origin=origin,
    )
    moved = {
        box.key
        for box in reader.boxes
        if box.id not in pinned_ids
        and (
            graph_id in (None, box.group_id)
            or result.positions[box.key] != items[box.key].orig_rect.corner
        )
    }
    return _written(canvas, reader, result, moved, move_empty_graphs=True)


def place_new_items(
    canvas: CanvasDocument, new_ids: Collection[str], catalog: NodeCatalog
) -> CanvasDocument:
    """The canvas with ``new_ids`` on free cells and everything else untouched.

    A new id names a node, a card or a note. One in a Graph lands inside its frame,
    and a Graph whose every member is new lands whole.
    """
    reader = _CanvasReader(canvas, catalog)
    new = {box.key for box in reader.boxes if box.id in new_ids}
    standing = {box.key for box in reader.boxes} - new
    result = place_in_free_space(
        [box.item(pinned=True) for box in reader.boxes if box.key in standing],
        reader.frames(standing),
        [box.item(pinned=False) for box in reader.boxes if box.key in new],
        reader.edges(),
        origin=CANVAS_ORIGIN,
    )
    return _written(canvas, reader, result, new, move_empty_graphs=False)


# --- Reading a document ------------------------------------------------------


def _key(kind: LayoutItemKind, item_id: str) -> str:
    """A node, a card and a note may share an id; their boxes may not."""
    return f"{kind}:{item_id}"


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
    def key(self) -> str:
        return _key(self.kind, self.id)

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
            self.key,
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
    def __init__(self, canvas: CanvasDocument, catalog: NodeCatalog) -> None:
        self._canvas = canvas
        self._interfaces = CanvasInterfaces(canvas, CatalogPortResolver(catalog))
        self._operators = {
            (node.operator_id, node.operator_version): node for node in catalog.nodes
        }
        listed = map(_ListedType.model_validate, catalog.artifact_types)
        self._artifact_types = {entry.key: entry for entry in listed}
        self._nodes = {node.id: node for node in canvas.nodes}
        self._faces = {node.id: self._face(node) for node in canvas.nodes}
        self.boxes = [*self._read_boxes()]

    def frames(self, standing: Collection[str]) -> list[LayoutGroup]:
        """The frame of every Graph. ``standing`` holds the boxes that have a place."""
        occupied = {box.group_id for box in self.boxes if box.key in standing}
        frames: list[LayoutGroup] = []
        for graph in self._canvas.graphs:
            corner = graph.empty_position
            if corner is None or graph.id in occupied:
                frames.append(LayoutGroup(graph.id))
                continue
            col, row = floor(corner.x / CELL_SIZE), floor(corner.y / CELL_SIZE)
            frames.append(LayoutGroup(graph.id, empty_col=col, empty_row=row))
        return frames

    def _read_boxes(self) -> Iterable[_Box]:
        for node in self._canvas.nodes:
            face = self._faces[node.id]
            cols, rows = _UNKNOWN_NODE_SIZE if face is None else node_size(node, face)
            outputs = () if face is None else face.outputs
            yield _Box(
                node.id,
                "node",
                node.position,
                cols * CELL_SIZE,
                rows * CELL_SIZE,
                group_id=node.graph_id,
                service_provider=bool(outputs)
                and all(port.kind == "service" for port in outputs),
            )
        for card in self._canvas.cards:
            width, height = self.card_pixels(card)
            yield _Box(
                card.id, "card", card.position, width, height, group_id=card.graph_id
            )
        for note in self._canvas.notes:
            yield _Box(
                note.id,
                "note",
                note.position,
                note.layout.width,
                note.layout.height,
                group_id=note.graph_id,
            )

    # --- Cards ---

    def _card_type(self, card: CanvasCard) -> ArtifactTypeKey | None:
        """The type a card shows: its own artifact's, or that of the output it shows."""
        source = card.source
        if source is None:
            return None
        if source.kind == "artifact":
            ref = source.artifact_ref
            return ArtifactTypeKey(ref.artifact_type, ref.schema_version)
        output = self._output_type(source)
        if output is None or source.projection is None:
            return output
        entry = self._artifact_types.get(output)
        for projection in () if entry is None else entry.field_projections:
            if projection.path == source.projection.path:
                return projection.target_artifact_type
        return None

    def _output_type(self, source: CardSourceOutput) -> ArtifactTypeKey | None:
        node = self._nodes[source.node_id]
        operator = self._operator(node)
        for port in () if operator is None else operator.outputs:
            if port.name != source.port:
                continue
            if port.artifact_type_variable is None:
                return port.artifact_type
            return node.artifact_type_binding_map().get(port.artifact_type_variable)
        return None

    def _preview_kind(self, card: CanvasCard) -> str | None:
        key = self._card_type(card)
        entry = None if key is None else self._artifact_types.get(key)
        return None if entry is None else entry.preview_kind

    def card_pixels(self, card: CanvasCard) -> tuple[float, float]:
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

    def fits_its_image(self, card: CanvasCard) -> bool:
        """An image card takes its height from the picture, so it has no size."""
        return self._preview_kind(card) == "image"

    # --- Nodes ---

    def _operator(self, node: CanvasNode) -> CatalogNode | None:
        return self._operators.get((node.operator_id, node.operator_version))

    def _face(self, node: CanvasNode) -> NodeFace | None:
        wired = [
            edge.to_port
            for edge in self._canvas.edges
            if edge.to_node == node.id and edge.enabled
        ]
        wired += [o.to_port for o in self._canvas.origins if o.to_node == node.id]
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

    def _call_face(self, node: CanvasNode, wired: list[str]) -> NodeFace:
        face = self._interfaces.interface(node.operator_id)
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
        canvas = self._canvas
        inputs = {
            node.id: {}
            if (face := self._faces[node.id]) is None
            else port_rows(node, face)
            for node in canvas.nodes
        }
        outputs = {
            node_id: {port.name: 1 + row for row, port in enumerate(face.outputs)}
            for node_id, face in self._faces.items()
            if face is not None
        }
        # An artifact card has its output near its foot.
        card_rows = {
            box.key: max(2, box.size[1] - 2) for box in self.boxes if box.kind == "card"
        }

        edges = [
            LayoutEdge(
                _key("node", edge.from_node),
                _key("node", edge.to_node),
                outputs.get(edge.from_node, {}).get(edge.from_port, 1),
                inputs.get(edge.to_node, {}).get((edge.to_port, edge.to_plug), 1),
            )
            for edge in canvas.edges
            if edge.enabled
        ]
        for origin in canvas.origins:
            row = inputs.get(origin.to_node, {}).get(
                (origin.to_port, origin.to_plug), 1
            )
            edges += [
                LayoutEdge(
                    _key("card", card_id),
                    _key("node", origin.to_node),
                    card_rows[_key("card", card_id)],
                    row,
                    "origin",
                )
                for card_id in _source_cards(origin, canvas.cards)
            ]
        edges += [
            LayoutEdge(
                _key("node", card.source.node_id),
                _key("card", card.id),
                outputs.get(card.source.node_id, {}).get(card.source.port, 1),
                1,
                "output_card",
            )
            for card in canvas.cards
            if card.source is not None and card.source.kind == "output"
        ]
        # A selection binding adds no order between cards that data connects.
        connected = {frozenset((edge.source_id, edge.target_id)) for edge in edges}
        for binding in canvas.bindings:
            source = _key("card", binding.source_card_id)
            target = _key("card", binding.target_card_id)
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


def _source_cards(origin: CanvasOrigin, cards: Iterable[CanvasCard]) -> list[str]:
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
        if card.source is not None
        and card.source.kind == "artifact"
        and (shown := _references(card.source.artifact_ref))
        and shown <= held
    ]


# --- Writing it back ---------------------------------------------------------


def _written(
    canvas: CanvasDocument,
    reader: _CanvasReader,
    result: LayoutResult,
    moved: Collection[str],
    *,
    move_empty_graphs: bool,
) -> CanvasDocument:
    points: Mapping[str, GraphPoint] = {
        key: _pixels(cell) for key, cell in result.positions.items() if key in moved
    }

    def node_at(node: CanvasNode) -> CanvasNode:
        point = points.get(_key("node", node.id))
        return node if point is None else node.model_copy(update={"position": point})

    def note_at(note: CanvasNote) -> CanvasNote:
        point = points.get(_key("note", note.id))
        return note if point is None else note.model_copy(update={"position": point})

    def card_at(card: CanvasCard) -> CanvasCard:
        point = points.get(_key("card", card.id))
        if point is None:
            return card
        layout = card.layout
        if layout is None and not reader.fits_its_image(card):
            width, height = reader.card_pixels(card)
            layout = GraphPresentationCardLayout(width=width, body_height=height)
        return card.model_copy(update={"position": point, "layout": layout})

    occupied = {box.group_id for box in reader.boxes}

    def graph_at(graph: CanvasGraph) -> CanvasGraph:
        """Only an empty frame has a place of its own."""
        if graph.id in occupied:
            return graph
        if graph.empty_position is not None and not move_empty_graphs:
            return graph
        corner = _pixels(result.frames[graph.id].corner)
        return graph.model_copy(update={"empty_position": corner})

    return canvas.with_changes(
        graphs=tuple(map(graph_at, canvas.graphs)),
        nodes=tuple(map(node_at, canvas.nodes)),
        cards=tuple(map(card_at, canvas.cards)),
        notes=tuple(map(note_at, canvas.notes)),
    )


def _pixels(cell: CellPoint) -> GraphPoint:
    return GraphPoint(x=float(cell.col * CELL_SIZE), y=float(cell.row * CELL_SIZE))
