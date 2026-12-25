"""Give one Graph new contents without touching the rest of the canvas."""

from collections.abc import Collection, Iterable, Sequence

from grafy_core.domain.graph_documents import (
    CanvasCard,
    CanvasEdge,
    CanvasGraph,
    CanvasNode,
    CanvasOrigin,
    GraphInputPlug,
    GraphPresentationBinding,
    graph_input_slot,
)
from grafy_core.kernel.project import CanvasDocument

from grafy_client.graph_builder import GraphBuilderError


def replace_graph_contents(
    canvas: CanvasDocument,
    graph_id: str,
    contents: CanvasDocument,
    *,
    name: str | None = None,
    keep_place_of: Collection[str] = (),
) -> CanvasDocument:
    """The canvas where ``graph_id`` holds exactly the steps and cards of ``contents``.

    A Graph that is not there yet is added. Everything outside it stays, and so do
    its notes. A step that keeps its id and operator keeps its wires to other Graphs
    and its panes in views; one that is gone takes them along. Where ``contents``
    fills an input itself, that wins over a wire from outside.

    ``keep_place_of`` names items that stay where they stand now, if they do.
    """
    if all(graph.id != graph_id for graph in canvas.graphs):
        canvas = canvas.add_graph(CanvasGraph(id=graph_id, name=name or graph_id))
    elif name is not None and canvas.get_graph(graph_id).name != name:
        canvas = canvas.rename_graph(graph_id, name)

    members = canvas.members_of(graph_id)
    old_nodes = {node.id: node for node in members.nodes}
    old_cards = {card.id: card for card in members.cards}
    _refuse_taken("Node", contents.nodes, canvas.nodes, old_nodes)
    _refuse_taken("Card", contents.cards, canvas.cards, old_cards)

    new_nodes: dict[str, CanvasNode] = {}
    for node in contents.nodes:
        old = old_nodes.get(node.id)
        carried: dict[str, object] = {"graph_id": graph_id}
        if old is not None and node.id in keep_place_of:
            carried["position"] = old.position
        if old is not None and _runs_the_same(old, node):
            carried["layout"] = node.layout or old.layout
            carried["refresh_generation"] = old.refresh_generation
        new_nodes[node.id] = node.model_copy(update=carried)
    new_cards: dict[str, CanvasCard] = {}
    for card in contents.cards:
        old_card = old_cards.get(card.id)
        carried = {"graph_id": graph_id}
        if old_card is not None:
            carried["layout"] = card.layout or old_card.layout
            carried["title"] = card.title or old_card.title
            if card.id in keep_place_of:
                carried["position"] = old_card.position
        new_cards[card.id] = card.model_copy(update=carried)

    # What is gone, and a step that is another operator now, leaves the way a user
    # removes it: with its wires to the outside and its panes.
    remaining = canvas.remove_items(
        node_ids={
            node_id
            for node_id, node in old_nodes.items()
            if node_id not in new_nodes or not _runs_the_same(node, new_nodes[node_id])
        },
        card_ids=set(old_cards) - set(new_cards),
    )
    outside_edges: list[CanvasEdge] = []
    taken = {_slot(item) for item in (*contents.edges, *contents.origins)}
    for edge in remaining.edges:
        inside_ends = {edge.from_node, edge.to_node} & set(old_nodes)
        if len(inside_ends) == len({edge.from_node, edge.to_node}):
            continue
        if edge.to_node in new_nodes:
            if edge.to_plug is not None:
                target, edge = _with_own_plug(new_nodes[edge.to_node], edge)
                new_nodes[target.id] = target
            elif _slot(edge) in taken:
                continue
        outside_edges.append(edge)
    outside_origins = [
        origin for origin in remaining.origins if origin.to_node not in old_nodes
    ]
    outside_bindings = [
        binding
        for binding in remaining.bindings
        if not {binding.source_card_id, binding.target_card_id} <= set(old_cards)
    ]
    return remaining.with_changes(
        nodes=_with_contents(remaining.nodes, new_nodes),
        cards=_with_contents(remaining.cards, new_cards),
        edges=(*outside_edges, *_with_ids_of(contents.edges, canvas.edges)),
        origins=(*outside_origins, *_with_ids_of(contents.origins, canvas.origins)),
        bindings=(
            *outside_bindings,
            *_with_ids_of(contents.bindings, canvas.bindings),
        ),
    )


def _refuse_taken(
    what: str,
    new: Iterable[CanvasNode | CanvasCard],
    standing: Iterable[CanvasNode | CanvasCard],
    replaceable: Collection[str],
) -> None:
    taken = {item.id for item in standing} - set(replaceable)
    for item in new:
        if item.id in taken:
            raise GraphBuilderError(
                f"{what} id {item.id!r} is already used outside this Graph; ids are "
                "unique on the whole canvas"
            )


def _runs_the_same(old: CanvasNode, new: CanvasNode) -> bool:
    return (
        old.kind == new.kind
        and old.operator_id == new.operator_id
        and old.operator_version == new.operator_version
    )


def _slot(connection: CanvasEdge | CanvasOrigin) -> tuple[str, str]:
    return graph_input_slot(
        to_node=connection.to_node,
        to_port=connection.to_port,
        to_plug=connection.to_plug,
    )


def _with_own_plug(node: CanvasNode, edge: CanvasEdge) -> tuple[CanvasNode, CanvasEdge]:
    """A plug on the rebuilt step for a wire that comes in from another Graph."""
    taken = {plug.id for plug in node.input_plugs}
    plug_id = _free_id("plug", taken)
    plug = GraphInputPlug(id=plug_id, port=edge.to_port)
    return (
        node.model_copy(update={"input_plugs": (*node.input_plugs, plug)}),
        edge.model_copy(update={"to_plug": plug_id}),
    )


def _with_contents[T: CanvasNode | CanvasCard](
    standing: Sequence[T], new: dict[str, T]
) -> tuple[T, ...]:
    """The new items in the places of the ones they replace, then the rest."""
    kept = [new.get(item.id, item) for item in standing]
    known = {item.id for item in standing}
    return (*kept, *(item for item in new.values() if item.id not in known))


def _with_ids_of[T: CanvasEdge | CanvasOrigin | GraphPresentationBinding](
    new: Sequence[T], standing: Sequence[T]
) -> list[T]:
    """``new`` with ids that are free on the canvas.

    One that only repeats what is there already takes its id, so that writing the
    same Graph twice changes nothing.
    """
    unused = list(standing)
    taken = {item.id for item in standing}
    named: list[T] = []
    for item in new:
        match = next((old for old in unused if _same_but_for_id(old, item)), None)
        if match is not None:
            unused.remove(match)
            named.append(match)
            continue
        item_id = item.id
        if item_id in taken:
            item_id = _free_id(item.id.rpartition("-")[0] or item.id, taken)
        taken.add(item_id)
        named.append(item.model_copy(update={"id": item_id}))
    return named


def _same_but_for_id(
    old: CanvasEdge | CanvasOrigin | GraphPresentationBinding,
    new: CanvasEdge | CanvasOrigin | GraphPresentationBinding,
) -> bool:
    return new.model_copy(update={"id": old.id}) == old


def _free_id(prefix: str, taken: Collection[str]) -> str:
    number = 1
    while f"{prefix}-{number:04d}" in taken:
        number += 1
    return f"{prefix}-{number:04d}"


__all__ = ["replace_graph_contents"]
