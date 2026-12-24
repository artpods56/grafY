"""Store canvas cards as ``presentation.cards`` with ``card-`` ids.

Downgrading lengthens a card id by 11 characters (``card-`` to ``artifact-viewer-``).
That passes the 255 character limit only for a custom id longer than 244 characters.
"""

from collections.abc import Callable, Mapping
from typing import Any, NamedTuple, cast

import sqlalchemy as sa
from alembic import op

revision = "0014_presentation_cards"
down_revision = "0013_explicit_document_fields"
branch_labels = None
depends_on = None


class _IdCollision(RuntimeError):
    """A renamed id is already taken in the same Graph."""


class _Names(NamedTuple):
    """What one release calls a card, and how it starts each kind of id."""

    cards: str
    source_card_id: str
    target_card_id: str
    card_prefix: str
    link_prefix: str
    binding_prefix: str


# A card id may continue with any text, so ``artifact-viewer-edge-1`` can name a card
# as well as a link. Each place holds one kind of id and is given that kind's prefix.
# Matching the text alone would not be reversible: the cards ``artifact-viewer-edge-1``
# and ``artifact-viewer-link-1`` would both become ``card-link-1``.
_VIEWERS = _Names(
    cards="viewers",
    source_card_id="source_viewer_id",
    target_card_id="target_viewer_id",
    card_prefix="artifact-viewer-",
    link_prefix="artifact-viewer-edge-",
    binding_prefix="artifact-viewer-binding-",
)
_CARDS = _Names(
    cards="cards",
    source_card_id="source_card_id",
    target_card_id="target_card_id",
    card_prefix="card-",
    link_prefix="card-link-",
    binding_prefix="card-binding-",
)


def _object(value: object) -> dict[str, Any]:
    """The stored object, or an empty one for any other shape."""
    return cast(dict[str, Any], value) if isinstance(value, dict) else {}


def _objects(value: object) -> list[dict[str, Any]]:
    """The objects in a stored list. Any other shape is left as it is."""
    if not isinstance(value, list):
        return []
    items = cast(list[object], value)
    return [cast(dict[str, Any], item) for item in items if isinstance(item, dict)]


def _rename_key(item: dict[str, Any], old: str, new: str) -> bool:
    if old not in item or new in item:
        return False
    item[new] = item.pop(old)
    return True


def _rename_id(item: dict[str, Any], key: str, old: str, new: str) -> bool:
    value = item.get(key)
    if not isinstance(value, str) or not value.startswith(old):
        return False
    item[key] = new + value.removeprefix(old)
    return True


def _rename_ids(
    item: dict[str, Any],
    key: str,
    old: str,
    new: str,
    keep: frozenset[str] = frozenset(),
) -> bool:
    values = item.get(key)
    if not isinstance(values, list):
        return False
    changed = False
    for index, value in enumerate(cast(list[object], values)):
        if isinstance(value, str) and value.startswith(old) and value not in keep:
            values[index] = new + value.removeprefix(old)
            changed = True
    return changed


def _item_ids(value: object) -> set[str]:
    ids = [item.get("id") for item in _objects(value)]
    return {item_id for item_id in ids if isinstance(item_id, str)}


def _taken_ids(
    ids: set[str], other_ids: frozenset[str], old_prefix: str, new_prefix: str
) -> set[str]:
    """The new ids that something else already has."""
    renamed = {
        new_prefix + item_id.removeprefix(old_prefix)
        for item_id in ids
        if item_id.startswith(old_prefix)
    }
    return renamed & (ids | other_ids)


def _refuse_collisions(
    presentation: dict[str, Any], old: _Names, new: _Names, other_ids: frozenset[str]
) -> None:
    """Stop before two items share an id, which would make references ambiguous."""
    cards = _item_ids(presentation.get(old.cards))
    links = _item_ids(presentation.get("links"))
    bindings = _item_ids(presentation.get("bindings"))
    taken = _taken_ids(cards, other_ids, old.card_prefix, new.card_prefix)
    taken |= _taken_ids(links, frozenset(), old.link_prefix, new.link_prefix)
    taken |= _taken_ids(bindings, frozenset(), old.binding_prefix, new.binding_prefix)
    if taken:
        raise _IdCollision(f"renamed ids are already taken: {sorted(taken)}")


def _rename_presentation(
    presentation: dict[str, Any], old: _Names, new: _Names, other_ids: frozenset[str]
) -> bool:
    card = (old.card_prefix, new.card_prefix)
    changed = _rename_key(presentation, old.cards, new.cards)
    for item in _objects(presentation.get(new.cards)):
        changed |= _rename_id(item, "id", *card)

    for link in _objects(presentation.get("links")):
        changed |= _rename_id(link, "id", old.link_prefix, new.link_prefix)
        changed |= _rename_key(link, old.target_card_id, new.target_card_id)
        changed |= _rename_id(link, new.target_card_id, *card)

    for binding in _objects(presentation.get("bindings")):
        changed |= _rename_id(binding, "id", old.binding_prefix, new.binding_prefix)
        changed |= _rename_key(binding, old.source_card_id, new.source_card_id)
        changed |= _rename_key(binding, old.target_card_id, new.target_card_id)
        changed |= _rename_id(binding, new.source_card_id, *card)
        changed |= _rename_id(binding, new.target_card_id, *card)

    for annotation in _objects(presentation.get("annotations")):
        changed |= _rename_ids(annotation, "member_ids", *card, keep=other_ids)

    for view in _objects(presentation.get("views")):
        for pane in _objects(view.get("panes")):
            changed |= _rename_id(_object(pane.get("source")), "card_id", *card)
    return changed


def _rename_graph(document: dict[str, Any], old: _Names, new: _Names) -> bool:
    card = (old.card_prefix, new.card_prefix)
    presentation = _object(document.get("presentation"))
    # A named graph lists cards next to these, and their ids may start with any text.
    other_ids = frozenset(
        _item_ids(document.get("nodes"))
        | _item_ids(document.get("agents"))
        | _item_ids(presentation.get("annotations"))
    )
    _refuse_collisions(presentation, old, new, other_ids)
    changed = _rename_presentation(presentation, old, new, other_ids)

    for origin in _objects(document.get("origins")):
        changed |= _rename_ids(origin, "source_card_ids", *card)

    for agent in _objects(document.get("agents")):
        for context in _objects(agent.get("context")):
            changed |= _rename_id(context, "card_id", *card)
    return changed


def _rename_project(project: object, old: _Names, new: _Names) -> bool:
    changed = False
    for graph in _objects(_object(project).get("graphs")):
        try:
            changed |= _rename_graph(_object(graph.get("document")), old, new)
        except _IdCollision as error:
            raise _IdCollision(f"graph {graph.get('id')!r}: {error}") from error
    return changed


def _rename_picked_item(element: object, old: _Names, new: _Names) -> bool:
    """The canvas item a feedback report points at, which can be a card."""
    return _rename_id(
        _object(element), "canvas_item_id", old.card_prefix, new.card_prefix
    )


def _upgrade_document(project: object) -> bool:
    return _rename_project(project, _VIEWERS, _CARDS)


def _downgrade_document(project: object) -> bool:
    return _rename_project(project, _CARDS, _VIEWERS)


def _upgrade_element(element: object) -> bool:
    return _rename_picked_item(element, _VIEWERS, _CARDS)


def _downgrade_element(element: object) -> bool:
    return _rename_picked_item(element, _CARDS, _VIEWERS)


def _rewrite(
    name: str,
    column: str,
    change: Callable[[object], bool],
    primary_key: Mapping[str, sa.types.TypeEngine[Any]],
) -> None:
    connection = op.get_bind()
    keys = [sa.column(key, type_) for key, type_ in primary_key.items()]
    table = sa.table(name, *keys, sa.column(column, sa.JSON()))
    # Page by the full primary key so we never buffer an entire checkpoint history.
    page = sa.select(table).order_by(*keys).limit(100)
    query = page
    while rows := connection.execute(query).mappings().all():
        for row in rows:
            value = row[column]
            try:
                changed = change(value)
            except _IdCollision as error:
                where = ", ".join(f"{key.name} {row[key]}" for key in keys)
                raise RuntimeError(
                    f"Cannot migrate {name} ({where}): {error}"
                ) from error
            if changed:
                connection.execute(
                    table.update()
                    .where(*(key == row[key] for key in keys))
                    .values({column: value})
                )
        last_key = tuple(rows[-1][key] for key in keys)
        query = page.where(sa.tuple_(*keys) > last_key)


def _rewrite_all(
    change_document: Callable[[object], bool], change_element: Callable[[object], bool]
) -> None:
    project = {"workspace_id": sa.Uuid(), "project_id": sa.Uuid()}
    checkpoint = {**project, "revision": sa.Integer()}
    _rewrite("project_heads", "document", change_document, project)
    _rewrite("project_checkpoints", "document", change_document, checkpoint)
    _rewrite("feedback_reports", "element", change_element, {"id": sa.Uuid()})


def upgrade() -> None:
    _rewrite_all(_upgrade_document, _upgrade_element)


def downgrade() -> None:
    _rewrite_all(_downgrade_document, _downgrade_element)
