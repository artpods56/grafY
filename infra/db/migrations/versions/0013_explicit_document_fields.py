"""Make membership and nullability explicit and remove saved LLM base URLs."""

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
            if node["operator_id"] in _LLM_OPERATORS and "base_url" in config:
                del config["base_url"]
                changed = True

            if node["operator_id"] == "schema.builder":
                for name in ("fields", "definitions"):
                    if _make_nullable_explicit(config.get(name)):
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
