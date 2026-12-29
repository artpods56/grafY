"""Source cards for the stored inputs a client is writing."""

import json
from collections.abc import Collection
from uuid import NAMESPACE_URL, uuid5

from grafy_core.artifacts import ArtifactRefSequence
from grafy_core.domain.graph_documents import (
    CanvasCard,
    CanvasNode,
    CanvasOrigin,
    CardSourceArtifact,
    GraphPoint,
)
from grafy_core.kernel.project import CanvasDocument
from grafy_core.nodes.config_ports import is_config_port_name

from grafy_client.canvas_layout import place_new_items
from grafy_client.models import NodeCatalog


def _matches(card: CanvasCard, node: CanvasNode, origin: CanvasOrigin) -> bool:
    source = card.source
    if card.graph_id != node.graph_id or source is None or source.kind != "artifact":
        return False
    stored, value = source.artifact_ref, origin.value
    if isinstance(stored, ArtifactRefSequence) and isinstance(
        value, ArtifactRefSequence
    ):
        # MCP gives each list literal a new sequence id, even for the same items.
        return stored.model_copy(update={"sequence_id": value.sequence_id}) == value
    return stored == value


def _source_id(origin: CanvasOrigin, taken: set[str]) -> str:
    # A Graph can be built apart from its Project. Key generated cards by
    # their input so independent Graphs don't all claim card-0001, and
    # replacing the same Graph keeps the user's placement and views.
    slot = json.dumps([origin.to_node, origin.to_port, origin.to_plug])
    base = f"card-{uuid5(NAMESPACE_URL, 'grafy:input:' + slot)}"
    card_id = base
    suffix = 1
    while card_id in taken:
        card_id = f"{base}-{suffix}"
        suffix += 1
    return card_id


def with_source_cards(
    canvas: CanvasDocument, written: Collection[str], catalog: NodeCatalog
) -> CanvasDocument:
    """Give only newly written inputs a card. Explicit owners (including inline
    contributions), settings and Review-managed inputs keep their own controls."""
    if not written:
        return canvas
    cards = list(canvas.cards)
    origins = list(canvas.origins)
    nodes = {node.id: node for node in canvas.nodes}
    added: set[str] = set()
    for index, origin in enumerate(origins):
        if origin.id not in written or origin.source_card_ids is not None:
            continue
        node = nodes[origin.to_node]
        if is_config_port_name(origin.to_port) or (
            node.operator_id,
            origin.to_port,
        ) in {
            ("table.apply_decisions", "decisions"),
            ("sequence.apply_corrections", "corrected"),
            ("value.apply_correction", "corrected"),
        }:
            continue
        value = origin.value
        count = len(value.item_refs) if isinstance(value, ArtifactRefSequence) else 1
        if not count:
            continue
        matches = [card.id for card in cards if _matches(card, node, origin)]
        if len(matches) == 1:
            card_id = matches[0]
        else:
            card_id = _source_id(origin, {card.id for card in cards})
            cards.append(
                CanvasCard(
                    id=card_id,
                    graph_id=node.graph_id,
                    position=GraphPoint(x=0, y=0),
                    source=CardSourceArtifact(artifact_ref=value),
                )
            )
            added.add(card_id)
        origins[index] = origin.model_copy(
            update={"source_card_ids": (card_id,) * count}
        )
    result = canvas.with_changes(cards=tuple(cards), origins=tuple(origins))
    return place_new_items(result, added, catalog) if added else result
