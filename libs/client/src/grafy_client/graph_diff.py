"""Turn an edited canvas into the commands a user's gestures would send.

A client that edits a copy of the canvas (move these nodes, connect that port, drop
this card) could submit the whole new document as ``replace_canvas``, but then every
peer in the room sees the canvas swapped wholesale and a concurrent edit to anything
conflicts. :func:`canvas_commands` instead returns the fine-grained commands the
Workbench itself sends (``move_nodes``, ``add_edge``, ``update_card`` ...), each
carrying the value it expects to replace, so the server applies them exactly like a
person's edits.
"""

from collections.abc import Iterable, Mapping, Sequence
from typing import Protocol

from grafy_core.domain.collaboration import (
    AddCardCommand,
    AddEdgeCommand,
    AddNodeCommand,
    AddNoteCommand,
    AddOriginCommand,
    AssignToGraphCommand,
    CanvasCardPatch,
    CanvasNotePatch,
    ClearNodeArtifactTypeBindingCommand,
    CreateGraphCommand,
    DissolveGraphCommand,
    GraphMemberAssignment,
    MoveCardPosition,
    MoveCardsCommand,
    MoveEmptyGraphCommand,
    MoveNodePosition,
    MoveNodesCommand,
    MoveNotePosition,
    MoveNotesCommand,
    ProjectCommand,
    RemoveBindingsCommand,
    RemoveCardsCommand,
    RemoveEdgesCommand,
    RemoveNodesCommand,
    RemoveNotesCommand,
    RemoveOriginsCommand,
    RemoveViewCommand,
    RenameGraphCommand,
    SetNodeArtifactTypeBindingCommand,
    SetNodeInputPlugsCommand,
    UpdateCardCommand,
    UpdateEdgeCommand,
    UpdateGraphStyleCommand,
    UpdateNodeConfigurationAndInputPlugsCommand,
    UpdateNodeConfigurationCommand,
    UpdateNodeLayoutCommand,
    UpdateNoteCommand,
    UpdateOriginCommand,
    UpsertBindingCommand,
    UpsertViewCommand,
)
from grafy_core.domain.graph_documents import CanvasCard, CanvasNode, CanvasNote
from grafy_core.kernel.project import CanvasDocument, CanvasMemberKind

_CARD_FIELDS = ("layout", "mode", "title", "source")
_NOTE_FIELDS = ("layout", "text", "color")


class _Identified(Protocol):
    @property
    def id(self) -> str: ...


def canvas_commands(
    before: CanvasDocument, after: CanvasDocument
) -> list[ProjectCommand]:
    """The ordered commands that turn ``before`` into ``after``.

    Removals come first, then the Graphs and who belongs to them, then new and
    changed nodes, then wires, cards and what refers to them, so every command finds
    what it names. A node whose operator changed under the same id is removed and
    added again. Equal documents give no commands.

    The order of items and refresh generations are not part of an edit: the server
    appends what is new, and only ``refresh_node`` advances a generation.
    """
    commands, current = _removals(before, after)
    graph_commands, current = _graph_changes(current, after)
    commands += graph_commands
    commands += _node_changes(current, after)
    commands += _wire_changes(current, after)
    commands += _presentation_changes(current, after)
    return commands


def _by_id[T: _Identified](items: Iterable[T]) -> dict[str, T]:
    return {item.id: item for item in items}


def _gone(
    before: Iterable[_Identified], after: Iterable[_Identified]
) -> tuple[str, ...]:
    kept = {item.id for item in after}
    return tuple(item.id for item in before if item.id not in kept)


# --- Removals ---------------------------------------------------------------------


def _removals(
    before: CanvasDocument, after: CanvasDocument
) -> tuple[list[ProjectCommand], CanvasDocument]:
    """The removals, and the canvas the server holds once it has applied them."""
    kept_nodes = _by_id(after.nodes)
    nodes = tuple(
        node.id
        for node in before.nodes
        if node.id not in kept_nodes or not _same_operator(node, kept_nodes[node.id])
    )
    # A removed node takes its wires and origins along, and a removed card its
    # bindings, so only what would outlive them is named.
    edges = tuple(
        edge_id
        for edge_id, edge in _by_id(before.edges).items()
        if edge_id not in _by_id(after.edges)
        and edge.from_node not in nodes
        and edge.to_node not in nodes
    )
    origins = tuple(
        origin_id
        for origin_id, origin in _by_id(before.origins).items()
        if origin_id not in _by_id(after.origins) and origin.to_node not in nodes
    )
    cards = _gone(before.cards, after.cards)
    bindings = tuple(
        binding_id
        for binding_id, binding in _by_id(before.bindings).items()
        if binding_id not in _by_id(after.bindings)
        and binding.source_card_id not in cards
        and binding.target_card_id not in cards
    )
    notes = _gone(before.notes, after.notes)

    commands: list[ProjectCommand] = []
    if edges:
        commands.append(RemoveEdgesCommand(edge_ids=edges))
    if origins:
        commands.append(RemoveOriginsCommand(origin_ids=origins))
    if bindings:
        commands.append(RemoveBindingsCommand(binding_ids=bindings))
    if notes:
        commands.append(RemoveNotesCommand(note_ids=notes))
    if cards:
        commands.append(RemoveCardsCommand(card_ids=cards))
    if nodes:
        commands.append(RemoveNodesCommand(node_ids=nodes))

    current = before.with_changes(
        edges=tuple(edge for edge in before.edges if edge.id not in edges),
        origins=tuple(item for item in before.origins if item.id not in origins),
        bindings=tuple(item for item in before.bindings if item.id not in bindings),
    )
    # In the order the commands run, because a view looks for a card to show in
    # place of a node that goes.
    current = current.remove_items(note_ids=notes)
    current = current.remove_items(card_ids=cards)
    current = current.remove_items(node_ids=nodes)
    views = _gone(current.views, after.views)
    commands += [RemoveViewCommand(view_id=view_id) for view_id in views]
    return commands, current.with_changes(
        views=tuple(view for view in current.views if view.id not in views)
    )


def _same_operator(before: CanvasNode, after: CanvasNode) -> bool:
    return (
        before.kind == after.kind
        and before.operator_id == after.operator_id
        and before.operator_version == after.operator_version
    )


# --- Graphs -----------------------------------------------------------------------


def _graph_changes(
    current: CanvasDocument, after: CanvasDocument
) -> tuple[list[ProjectCommand], CanvasDocument]:
    commands: list[ProjectCommand] = []
    for graph_id in _gone(current.graphs, after.graphs):
        members = current.members_of(graph_id).ids
        commands.append(
            DissolveGraphCommand(graph_id=graph_id, expected_member_ids=members)
        )
        current = current.dissolve_graph(graph_id)

    existing = _by_id(current.graphs)
    for graph in after.graphs:
        previous = existing.get(graph.id)
        if previous is None:
            corner = after.members_of(graph.id).frame_corner() or graph.empty_position
            commands.append(
                CreateGraphCommand(
                    graph_id=graph.id,
                    name=graph.name,
                    color=graph.color,
                    empty_position=corner,
                )
            )
            continue
        if graph.name != previous.name:
            commands.append(
                RenameGraphCommand(
                    graph_id=graph.id, name=graph.name, expected_name=previous.name
                )
            )
        if graph.color != previous.color:
            commands.append(
                UpdateGraphStyleCommand(
                    graph_id=graph.id,
                    color=graph.color,
                    expected_color=previous.color,
                )
            )

    assignments: dict[str | None, list[GraphMemberAssignment]] = {}
    kinds: tuple[tuple[CanvasMemberKind, Sequence[_Member], Sequence[_Member]], ...] = (
        ("node", current.nodes, after.nodes),
        ("card", current.cards, after.cards),
        ("note", current.notes, after.notes),
    )
    for kind, was, now in kinds:
        old = _by_id(was)
        for item in now:
            if item.id not in old or old[item.id].graph_id == item.graph_id:
                continue
            assignments.setdefault(item.graph_id, []).append(
                GraphMemberAssignment(
                    kind=kind, id=item.id, expected_graph_id=old[item.id].graph_id
                )
            )
    commands += [
        AssignToGraphCommand(graph_id=graph_id, assignments=tuple(moved))
        for graph_id, moved in assignments.items()
    ]

    for graph in after.graphs:
        previous = existing.get(graph.id)
        corner = graph.empty_position
        if previous is None or corner is None or corner == previous.empty_position:
            continue
        # An empty frame has a place of its own. One that is emptied just now keeps
        # the place it had, which the server works out.
        if not current.members_of(graph.id).ids and not after.members_of(graph.id).ids:
            commands.append(MoveEmptyGraphCommand(graph_id=graph.id, position=corner))
    return commands, current


type _Member = CanvasNode | CanvasCard | CanvasNote


# --- Nodes ------------------------------------------------------------------------


def _node_changes(
    current: CanvasDocument, after: CanvasDocument
) -> list[ProjectCommand]:
    commands: list[ProjectCommand] = []
    old_nodes = _by_id(current.nodes)
    commands += [
        AddNodeCommand(node=node) for node in after.nodes if node.id not in old_nodes
    ]
    moved: list[MoveNodePosition] = []
    for node in after.nodes:
        previous = old_nodes.get(node.id)
        if previous is None:
            continue
        if previous.position != node.position:
            moved.append(
                MoveNodePosition(node_id=node.id, x=node.position.x, y=node.position.y)
            )
        commands.extend(_node_commands(previous, node))
    if moved:
        commands.append(MoveNodesCommand(positions=tuple(moved)))
    return commands


def _node_commands(before: CanvasNode, after: CanvasNode) -> list[ProjectCommand]:
    """Commands that turn one node into its edited self (same id, same operator)."""

    commands: list[ProjectCommand] = []
    old_config = before.config_dict()
    new_config = after.config_dict()
    plugs_changed = before.input_plugs != after.input_plugs
    removed_keys = set(old_config) - set(new_config)
    if removed_keys or (plugs_changed and old_config != new_config):
        # A dropped key cannot be expressed field by field, and a config change
        # that comes with new plugs is one compound gesture in the Workbench.
        commands.append(
            UpdateNodeConfigurationAndInputPlugsCommand(
                node_id=after.id,
                config=new_config,
                input_plugs=after.input_plugs,
                expected_config=old_config,
                expected_plug_ids=tuple(plug.id for plug in before.input_plugs),
            )
        )
    else:
        for field, value in new_config.items():
            if field in old_config and old_config[field] == value:
                continue
            commands.append(
                UpdateNodeConfigurationCommand(
                    node_id=after.id,
                    field=field,
                    value=value,
                    expected_value=old_config.get(field),
                )
            )
        if plugs_changed:
            commands.append(
                SetNodeInputPlugsCommand(
                    node_id=after.id,
                    input_plugs=after.input_plugs,
                    expected_plug_ids=tuple(plug.id for plug in before.input_plugs),
                )
            )
    if before.layout != after.layout:
        commands.append(
            UpdateNodeLayoutCommand(
                node_id=after.id,
                layout=after.layout,
                expected_layout=before.layout,
            )
        )
    old_bindings = {
        binding.variable: binding for binding in before.artifact_type_bindings
    }
    new_bindings = {
        binding.variable: binding for binding in after.artifact_type_bindings
    }
    for variable, binding in new_bindings.items():
        if old_bindings.get(variable) != binding:
            commands.append(
                SetNodeArtifactTypeBindingCommand(
                    node_id=after.id,
                    binding=binding,
                    expected_binding=old_bindings.get(variable),
                )
            )
    for variable, binding in old_bindings.items():
        if variable not in new_bindings:
            commands.append(
                ClearNodeArtifactTypeBindingCommand(
                    node_id=after.id, variable=variable, expected_binding=binding
                )
            )
    return commands


# --- Wires, origins, cards, notes and views ---------------------------------------


def _wire_changes(
    current: CanvasDocument, after: CanvasDocument
) -> list[ProjectCommand]:
    commands: list[ProjectCommand] = []
    old_edges = _by_id(current.edges)
    for edge in after.edges:
        previous = old_edges.get(edge.id)
        if previous is None:
            commands.append(AddEdgeCommand(edge=edge))
        elif previous != edge:
            commands.append(UpdateEdgeCommand(edge=edge, expected_edge=previous))
    return commands


def _presentation_changes(
    current: CanvasDocument, after: CanvasDocument
) -> list[ProjectCommand]:
    commands: list[ProjectCommand] = []
    old_cards = _by_id(current.cards)
    moved_cards: list[MoveCardPosition] = []
    for card in after.cards:
        previous = old_cards.get(card.id)
        if previous is None:
            commands.append(AddCardCommand(card=card))
            continue
        old, new = _changed_fields(previous, card, _CARD_FIELDS)
        if new:
            commands.append(
                UpdateCardCommand(
                    card_id=card.id,
                    patch=CanvasCardPatch.model_validate(new),
                    expected=CanvasCardPatch.model_validate(old),
                )
            )
        if previous.position != card.position:
            moved_cards.append(
                MoveCardPosition(card_id=card.id, x=card.position.x, y=card.position.y)
            )
    if moved_cards:
        commands.append(MoveCardsCommand(positions=tuple(moved_cards)))

    # After the cards, because an origin only keeps an owner that is on the canvas.
    old_origins = _by_id(current.origins)
    for origin in after.origins:
        previous = old_origins.get(origin.id)
        if previous is None:
            commands.append(AddOriginCommand(origin=origin))
        elif previous != origin:
            commands.append(
                UpdateOriginCommand(origin=origin, expected_origin=previous)
            )

    old_notes = _by_id(current.notes)
    moved_notes: list[MoveNotePosition] = []
    for note in after.notes:
        previous = old_notes.get(note.id)
        if previous is None:
            commands.append(AddNoteCommand(note=note))
            continue
        old, new = _changed_fields(previous, note, _NOTE_FIELDS)
        if new:
            commands.append(
                UpdateNoteCommand(
                    note_id=note.id,
                    patch=CanvasNotePatch.model_validate(new),
                    expected=CanvasNotePatch.model_validate(old),
                )
            )
        if previous.position != note.position:
            moved_notes.append(
                MoveNotePosition(note_id=note.id, x=note.position.x, y=note.position.y)
            )
    if moved_notes:
        commands.append(MoveNotesCommand(positions=tuple(moved_notes)))

    old_bindings = _by_id(current.bindings)
    commands += [
        UpsertBindingCommand(
            binding=binding, expected_binding=old_bindings.get(binding.id)
        )
        for binding in after.bindings
        if old_bindings.get(binding.id) != binding
    ]
    old_views = _by_id(current.views)
    commands += [
        UpsertViewCommand(view=view, expected_view=old_views.get(view.id))
        for view in after.views
        if old_views.get(view.id) != view
    ]
    return commands


def _changed_fields(
    before: CanvasCard | CanvasNote,
    after: CanvasCard | CanvasNote,
    fields: Iterable[str],
) -> tuple[dict[str, object], dict[str, object]]:
    """The fields that differ, as they were and as they are now."""
    old: Mapping[str, object] = dict(before)
    new: Mapping[str, object] = dict(after)
    changed = [name for name in fields if old[name] != new[name]]
    return {name: old[name] for name in changed}, {name: new[name] for name in changed}


__all__ = ["canvas_commands"]
