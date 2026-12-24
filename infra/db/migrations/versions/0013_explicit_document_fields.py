"""Make membership and nullability explicit and remove saved node base URLs."""

from typing import Any, cast

import sqlalchemy as sa
from alembic import op

revision = "0013_explicit_document_fields"
down_revision = "0012_project_trash"
branch_labels = None
depends_on = None


def _make_nullable_explicit(fields: object) -> bool:
    # Node config can contain unfinished edits that do not yet validate.
    if not isinstance(fields, list):
        return False
    changed = False
    for value in cast(list[object], fields):
        if not isinstance(value, dict):
            continue
        field = cast(dict[str, object], value)
        if field.get("kind") not in ("string", "integer", "number", "boolean"):
            continue
        if field.get("required") or field.get("item_kind"):
            continue
        if field.get("nullable") is None:
            field["nullable"] = True
            changed = True
    return changed


def _update_document(project: dict[str, Any]) -> bool:
    changed = False
    for graph in project.get("graphs", []):
        document = graph["document"]
        for annotation in document.get("presentation", {}).get("annotations", []):
            if annotation.get("member_ids") is None:
                annotation["member_ids"] = []
                changed = True

        for node in document.get("nodes", []):
            config = node.get("config", {})
            if "base_url" in config:
                del config["base_url"]
                changed = True

            if node["operator_id"] == "schema.builder":
                if _make_nullable_explicit(config.get("fields")):
                    changed = True
    return changed


def _backfill(name: str, *keys: sa.ColumnClause[Any]) -> None:
    connection = op.get_bind()
    table = sa.table(name, *keys, sa.column("document", sa.JSON()))
    # Page by the full primary key so we never buffer an entire checkpoint history.
    page = sa.select(table).order_by(*keys).limit(100)
    query = page
    while rows := connection.execute(query).mappings().all():
        for row in rows:
            document = row["document"]
            if _update_document(document):
                connection.execute(
                    table.update()
                    .where(*(column == row[column] for column in keys))
                    .values(document=document)
                )
        last_key = tuple(rows[-1][column] for column in keys)
        query = page.where(sa.tuple_(*keys) > last_key)


def upgrade() -> None:
    for name in ("project_heads", "project_checkpoints"):
        keys: list[sa.ColumnClause[Any]] = [
            sa.column("workspace_id", sa.Uuid()),
            sa.column("project_id", sa.Uuid()),
        ]
        if name == "project_checkpoints":
            keys.append(sa.column("revision", sa.Integer()))
        _backfill(name, *keys)


def downgrade() -> None:
    # Old models accept explicit member_ids and nullable and an absent base_url.
    # An explicit value cannot be distinguished from one supplied by this migration.
    pass
