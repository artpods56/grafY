"""Make membership and nullability explicit and remove saved LLM base URLs."""

from collections.abc import Callable
from typing import Any, cast

import sqlalchemy as sa
from alembic import op

revision = "0013_explicit_document_fields"
down_revision = "0012_project_trash"
branch_labels = None
depends_on = None


# Only these nodes ignored a saved ``base_url``. It now comes from the credential.
_LLM_OPERATORS = frozenset(
    {
        "llm.crop_reader.provider",
        "llm.ocr.provider",
        "llm.structured_extractor.provider",
    }
)


def _make_nullable_explicit(fields: object) -> bool:
    """Write the nullability that an unset ``nullable`` stood for at every depth."""
    # Node config can contain unfinished edits that do not yet validate.
    if not isinstance(fields, list):
        return False
    changed = False
    for value in cast(list[object], fields):
        if not isinstance(value, dict):
            continue
        field = cast(dict[str, object], value)
        if _make_nullable_explicit(field.get("fields")):
            changed = True

        item_options = field.get("item_options")
        if isinstance(item_options, dict):
            options = cast(dict[str, object], item_options)
            if "nullable" in options and options["nullable"] is None:
                options["nullable"] = False
                changed = True

        if field.get("nullable") is not None:
            continue
        if (
            field.get("kind") in ("string", "integer", "number", "boolean")
            and not field.get("required")
            and not field.get("item_kind")
        ):
            field["nullable"] = True
            changed = True
        elif "nullable" in field:
            # A stored null meant "not nullable" here, but no longer validates.
            field["nullable"] = False
            changed = True
    return changed


def _objects(value: object) -> list[dict[str, Any]]:
    """The objects in a stored list. Any other shape is left as it is."""
    if not isinstance(value, list):
        return []
    items = cast(list[object], value)
    return [cast(dict[str, Any], item) for item in items if isinstance(item, dict)]


def _graph_documents(project: object) -> list[dict[str, Any]]:
    if not isinstance(project, dict):
        return []
    graphs = _objects(cast(dict[str, object], project).get("graphs"))
    return _objects([graph.get("document") for graph in graphs])


def _annotations(document: dict[str, Any]) -> list[dict[str, Any]]:
    presentation = document.get("presentation")
    if not isinstance(presentation, dict):
        return []
    return _objects(cast(dict[str, object], presentation).get("annotations"))


def _update_document(project: object) -> bool:
    changed = False
    for document in _graph_documents(project):
        for annotation in _annotations(document):
            if annotation.get("member_ids") is None:
                annotation["member_ids"] = []
                changed = True

        for node in _objects(document.get("nodes")):
            config = node.get("config")
            if not isinstance(config, dict):
                continue
            config = cast(dict[str, object], config)
            operator_id = node.get("operator_id")
            if (
                isinstance(operator_id, str)
                and operator_id in _LLM_OPERATORS
                and "base_url" in config
            ):
                del config["base_url"]
                changed = True

            if operator_id == "schema.builder":
                for name in ("fields", "definitions"):
                    if _make_nullable_explicit(config.get(name)):
                        changed = True
    return changed


def _restore_document(project: object) -> bool:
    """Remove the member lists the previous release refuses on a text note."""
    changed = False
    for document in _graph_documents(project):
        for annotation in _annotations(document):
            if annotation.get("kind") != "section" and "member_ids" in annotation:
                del annotation["member_ids"]
                changed = True
    return changed


def _rewrite(
    name: str, change: Callable[[object], bool], *keys: sa.ColumnClause[Any]
) -> None:
    connection = op.get_bind()
    table = sa.table(name, *keys, sa.column("document", sa.JSON()))
    # Page by the full primary key so we never buffer an entire checkpoint history.
    page = sa.select(table).order_by(*keys).limit(100)
    query = page
    while rows := connection.execute(query).mappings().all():
        for row in rows:
            document = row["document"]
            if change(document):
                connection.execute(
                    table.update()
                    .where(*(column == row[column] for column in keys))
                    .values(document=document)
                )
        last_key = tuple(rows[-1][column] for column in keys)
        query = page.where(sa.tuple_(*keys) > last_key)


def _rewrite_projects(change: Callable[[object], bool]) -> None:
    for name in ("project_heads", "project_checkpoints"):
        keys: list[sa.ColumnClause[Any]] = [
            sa.column("workspace_id", sa.Uuid()),
            sa.column("project_id", sa.Uuid()),
        ]
        if name == "project_checkpoints":
            keys.append(sa.column("revision", sa.Integer()))
        _rewrite(name, change, *keys)


def upgrade() -> None:
    _rewrite_projects(_update_document)


def downgrade() -> None:
    # The previous models refuse any member_ids on a note, even an empty list.
    # They accept an explicit list on a section, an explicit nullable and an absent
    # base_url, and those cannot be told apart from values a person saved.
    _rewrite_projects(_restore_document)
