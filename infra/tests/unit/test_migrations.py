import asyncio
import json
import os
import re
from collections.abc import Iterator
from copy import deepcopy
from datetime import UTC, datetime
from importlib import import_module
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from alembic.script import ScriptDirectory
from grafy_api.shared.settings import get_settings
from grafy_core.domain.feedback import (
    FeedbackClient,
    FeedbackElement,
    FeedbackKind,
    FeedbackRect,
    FeedbackStatus,
)
from grafy_core.domain.graph_documents import GraphDocument
from grafy_core.kernel.project import ProjectDocument
from grafy_persistence import schema
from grafy_workbench.schema.nodes import JsonSchemaBuilderConfig
from sqlalchemy import (
    JSON,
    DateTime,
    Uuid,
    bindparam,
    create_engine,
    inspect,
    select,
    text,
)
from sqlalchemy.engine import Connection
from sqlalchemy.ext.asyncio import create_async_engine

REPOSITORY_ROOT = Path(__file__).resolve().parents[3]

MIGRATION_DIRECTORY = REPOSITORY_ROOT / "infra" / "db" / "migrations" / "versions"

# The schema in one baseline: every table `0001_baseline` creates. A table that
# appears or disappears here is a schema decision, so it is named rather than
# read back out of the metadata the migration is checked against.
BASELINE_TABLES = {
    "agent_conversation_events",
    "agent_conversations",
    "agent_keys",
    "agent_turns",
    "artifact_objects",
    "auth_sessions",
    "library_artifact_placements",
    "library_folders",
    "node_secrets",
    "node_results",
    "instance_pointers",
    "project_runs",
    "oidc_identities",
    "oidc_login_transactions",
    "personal_access_tokens",
    "project_checkpoint_mappings",
    "project_checkpoints",
    "project_command_receipts",
    "project_folders",
    "project_heads",
    "project_organizations",
    "projects",
    "provider_operations",
    "security_audit_events",
    "uploads",
    "user_project_states",
    "users",
    "workspace_invitations",
    "workspace_memberships",
    "workspaces",
}


VAULT_TABLES = {
    "credentials",
    "node_shared_credential_bindings",
    "node_user_credential_overrides",
}
HEAD_TABLES = (
    (BASELINE_TABLES - {"node_secrets"})
    | (VAULT_TABLES - {"node_user_credential_overrides"})
    | {
        "workspace_packs",
        "feedback_reports",
        "map_item_results",
        "output_checks",
        "instance_result_history",
    }
)


def _alembic_config() -> Config:
    return Config(REPOSITORY_ROOT / "alembic.ini")


def _table_names(connection: Connection) -> set[str]:
    return set(inspect(connection).get_table_names())


async def _postgresql_migration_state(
    database_url: str,
) -> tuple[list[str], str | None, int | None]:
    engine = create_async_engine(database_url)
    try:
        async with engine.connect() as connection:
            tables = await connection.run_sync(
                lambda sync_connection: inspect(sync_connection).get_table_names()
            )
            if "alembic_version" not in tables:
                return tables, None, None
            revision = await connection.scalar(
                text("SELECT version_num FROM alembic_version")
            )
            if "workspaces" not in tables:
                return tables, revision, None
            workspace_count = await connection.scalar(
                text("SELECT COUNT(*) FROM workspaces")
            )
            return tables, revision, workspace_count
    finally:
        await engine.dispose()


def test_revisions_form_one_chain() -> None:
    files = sorted(path.name for path in MIGRATION_DIRECTORY.glob("*.py"))
    assert files == [
        "0001_baseline.py",
        "0002_credentials_and_selections.py",
        "0003_workspace_packs.py",
        "0004_feedback_reports.py",
        "0005_workspace_only_credentials.py",
        "0006_drop_legacy_inline_node_secrets.py",
        "0007_failure_details_and_library_names.py",
        "0008_map_item_results.py",
        "0009_output_checks_and_history.py",
        "0010_credential_preferences.py",
        "0011_review_grant.py",
        "0012_project_trash.py",
        "0013_explicit_document_fields.py",
        "0014_presentation_cards.py",
    ]

    script = ScriptDirectory.from_config(_alembic_config())
    assert script.get_heads() == ["0014_presentation_cards"]
    revisions = list(script.walk_revisions())
    assert [revision.revision for revision in revisions] == [
        "0014_presentation_cards",
        "0013_explicit_document_fields",
        "0012_project_trash",
        "0011_review_grant",
        "0010_credential_preferences",
        "0009_output_checks_and_history",
        "0008_map_item_results",
        "0007_failure_details_lib_names",
        "0006_drop_inline_node_secrets",
        "0005_workspace_only_credentials",
        "0004_feedback_reports",
        "0003_workspace_packs",
        "0002_credentials_and_selections",
        "0001_baseline",
    ]
    for current, previous in zip(revisions[:-1], revisions[1:], strict=True):
        assert current.down_revision == previous.revision
    assert revisions[-1].down_revision is None


def test_existing_viewers_receive_no_review_grant_on_upgrade(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database_path = tmp_path / "review-grant.sqlite3"
    monkeypatch.setenv("GRAFY_DATABASE_URL", f"sqlite+aiosqlite:///{database_path}")
    get_settings.cache_clear()
    config = _alembic_config()
    engine = create_engine(f"sqlite:///{database_path}")
    workspace_id = uuid4()
    user_id = uuid4()
    now = datetime.now(UTC)
    try:
        command.upgrade(config, "0010_credential_preferences")
        with engine.begin() as connection:
            connection.execute(
                schema.workspaces.insert().values(
                    id=workspace_id,
                    slug="existing",
                    name="Existing",
                    kind="shared",
                    created_at=now,
                    updated_at=now,
                )
            )
            connection.execute(
                schema.users.insert().values(id=user_id, created_at=now, updated_at=now)
            )
            connection.execute(
                text("""
                INSERT INTO workspace_memberships
                (workspace_id, user_id, role, authorization_version, created_at, updated_at)
                VALUES (:workspace, :user, 'viewer', 3, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
                """),
                {"workspace": workspace_id.hex, "user": user_id.hex},
            )
        command.upgrade(config, "head")
        with engine.connect() as connection:
            membership = (
                connection.execute(schema.workspace_memberships.select())
                .mappings()
                .one()
            )
            assert membership["can_submit_decisions"] is False
            assert membership["authorization_version"] == 3
        command.downgrade(config, "0010_credential_preferences")
        with engine.connect() as connection:
            columns = inspect(connection).get_columns("workspace_memberships")
            assert "can_submit_decisions" not in {c["name"] for c in columns}
            assert (
                connection.scalar(text("SELECT role FROM workspace_memberships"))
                == "viewer"
            )
    finally:
        engine.dispose()
        get_settings.cache_clear()


@pytest.fixture
def empty_postgres_url() -> Iterator[str]:
    """An empty PostgreSQL database, emptied again so the next test can use it."""
    database_url = os.environ.get("GRAFY_TEST_POSTGRES_URL")
    if database_url is None:
        pytest.skip("GRAFY_TEST_POSTGRES_URL is not configured")
    if not database_url.startswith("postgresql+asyncpg://"):
        raise ValueError(
            "GRAFY_TEST_POSTGRES_URL must use the postgresql+asyncpg driver"
        )
    existing_tables, _, _ = asyncio.run(_postgresql_migration_state(database_url))
    if existing_tables:
        raise RuntimeError(
            "GRAFY_TEST_POSTGRES_URL must reference an empty disposable database"
        )
    yield database_url
    asyncio.run(_drop_postgresql_tables(database_url))


async def _drop_postgresql_tables(database_url: str) -> None:
    engine = create_async_engine(database_url)
    try:
        async with engine.begin() as connection:
            await connection.execute(text("DROP SCHEMA public CASCADE"))
            await connection.execute(text("CREATE SCHEMA public"))
    finally:
        await engine.dispose()


def test_fresh_postgresql_database_upgrades_to_head(
    empty_postgres_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("GRAFY_DATABASE_URL", empty_postgres_url)
    get_settings.cache_clear()
    config = _alembic_config()
    try:
        command.upgrade(config, "head")

        tables, revision, workspace_count = asyncio.run(
            _postgresql_migration_state(empty_postgres_url)
        )
        heads = ScriptDirectory.from_config(config).get_heads()
        assert len(heads) == 1
        assert revision == heads[0]
        assert set(tables) == HEAD_TABLES | {"alembic_version"}
        assert workspace_count == 0
        command.check(config)

        command.downgrade(config, "base")
        tables, revision, workspace_count = asyncio.run(
            _postgresql_migration_state(empty_postgres_url)
        )
        assert tables == ["alembic_version"]
        assert revision is None
        assert workspace_count is None

        command.upgrade(config, "head")
        tables, _, _ = asyncio.run(_postgresql_migration_state(empty_postgres_url))
        assert set(tables) == HEAD_TABLES | {"alembic_version"}
        command.check(config)
    finally:
        get_settings.cache_clear()


def test_baseline_upgrades_downgrades_and_has_no_schema_drift(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    database_path = tmp_path / "nested" / "baseline.sqlite3"
    monkeypatch.setenv("GRAFY_DATABASE_URL", f"sqlite+aiosqlite:///{database_path}")
    get_settings.cache_clear()

    config = _alembic_config()
    try:
        command.upgrade(config, "head")
        with create_engine(f"sqlite:///{database_path}").connect() as connection:
            connection.exec_driver_sql("PRAGMA foreign_keys=ON")
            assert _table_names(connection) == HEAD_TABLES | {"alembic_version"}
            assert connection.execute(text("PRAGMA foreign_key_check")).fetchall() == []
        command.check(config)

        command.downgrade(config, "0005_workspace_only_credentials")
        with create_engine(f"sqlite:///{database_path}").connect() as connection:
            legacy_table = inspect(connection)
            assert legacy_table.has_table("node_secrets")
            assert {
                index["name"] for index in legacy_table.get_indexes("node_secrets")
            } == {"ix_node_secrets_workspace_project_graph"}
            assert connection.scalar(text("SELECT COUNT(*) FROM node_secrets")) == 0

        command.downgrade(config, "0001_baseline")
        with create_engine(f"sqlite:///{database_path}").connect() as connection:
            assert _table_names(connection) == BASELINE_TABLES | {"alembic_version"}

        command.downgrade(config, "base")
        with create_engine(f"sqlite:///{database_path}").connect() as connection:
            assert _table_names(connection) == {"alembic_version"}

        command.upgrade(config, "head")
        with create_engine(f"sqlite:///{database_path}").connect() as connection:
            connection.exec_driver_sql("PRAGMA foreign_keys=ON")
            assert _table_names(connection) == HEAD_TABLES | {"alembic_version"}
        command.check(config)
    finally:
        get_settings.cache_clear()


def test_baseline_declares_every_index_the_metadata_declares(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Partial unique indexes are the schema's own, so they have to survive."""

    database_path = tmp_path / "indexes.sqlite3"
    monkeypatch.setenv("GRAFY_DATABASE_URL", f"sqlite+aiosqlite:///{database_path}")
    get_settings.cache_clear()
    try:
        command.upgrade(_alembic_config(), "head")
        engine = create_engine(f"sqlite:///{database_path}")
        try:
            with engine.connect() as connection:
                inspected = inspect(connection)
                for table in schema.metadata.tables.values():
                    expected = {index.name for index in table.indexes}
                    actual = {
                        index["name"] for index in inspected.get_indexes(table.name)
                    }
                    assert expected == actual, table.name
        finally:
            engine.dispose()
    finally:
        get_settings.cache_clear()


def test_workspace_packs_backfill_existing_workspaces(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from datetime import UTC, datetime
    from uuid import UUID

    database_path = tmp_path / "pack-backfill.sqlite3"
    monkeypatch.setenv("GRAFY_DATABASE_URL", f"sqlite+aiosqlite:///{database_path}")
    get_settings.cache_clear()
    config = _alembic_config()
    engine = create_engine(f"sqlite:///{database_path}")
    workspace_id = UUID(int=7)
    now = datetime.now(UTC)
    try:
        command.upgrade(config, "0002_credentials_and_selections")
        with engine.begin() as connection:
            connection.execute(
                schema.workspaces.insert().values(
                    id=workspace_id,
                    slug="existing",
                    name="Existing",
                    kind="shared",
                    created_at=now,
                    updated_at=now,
                )
            )
        command.upgrade(config, "head")
        with engine.connect() as connection:
            rows = connection.execute(schema.workspace_packs.select()).mappings().all()
            assert {(r["workspace_id"], r["pack_slug"]) for r in rows} == {
                (workspace_id, "essentials"),
                (workspace_id, "document_ocr"),
            }
            assert all(
                r["enabled_by_user_id"] is None and r["enabled_at"] is not None
                for r in rows
            )

        command.downgrade(config, "0002_credentials_and_selections")
        with engine.connect() as connection:
            assert _table_names(connection) == BASELINE_TABLES | VAULT_TABLES | {
                "alembic_version"
            }
            assert connection.scalar(text("SELECT COUNT(*) FROM workspaces")) == 1
    finally:
        engine.dispose()
        get_settings.cache_clear()


def test_workspace_credential_migration_preserves_shared_rows_and_reverses_schema(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database_path = tmp_path / "credentials-migration.sqlite3"
    monkeypatch.setenv("GRAFY_DATABASE_URL", f"sqlite+aiosqlite:///{database_path}")
    get_settings.cache_clear()
    config = _alembic_config()
    engine = create_engine(f"sqlite:///{database_path}")
    try:
        command.upgrade(config, "0004_feedback_reports")
        with engine.begin() as connection:
            for credential_id, scope, owner, workspace in (
                ("1" * 32, "shared", None, "2" * 32),
                ("3" * 32, "personal", "4" * 32, None),
            ):
                connection.execute(
                    text("""
                    INSERT INTO credentials
                    (id, scope, owner_user_id, workspace_id, provider_kind, label,
                     key_id, aad_version, nonce, ciphertext, created_by_user_id,
                     created_at, updated_at)
                    VALUES (:id, :scope, :owner, :workspace, 'generic', 'key',
                            'key', 1, :nonce, :ciphertext, :creator, :stamp, :stamp)
                """),
                    {
                        "id": credential_id,
                        "scope": scope,
                        "owner": owner,
                        "workspace": workspace,
                        "nonce": b"0123456789ab",
                        "ciphertext": b"ciphertext",
                        "creator": "4" * 32,
                        "stamp": "2026-01-01 00:00:00",
                    },
                )
            for node, mode, credential_id in (
                ("shared", "credential", "1" * 32),
                ("personal", "personal", None),
            ):
                connection.execute(
                    text("""
                    INSERT INTO node_shared_credential_bindings
                    (workspace_id, project_id, graph_id, node_id, name, mode,
                     credential_id, created_at, updated_at)
                    VALUES (:workspace, :project, 'main', :node, 'key', :mode,
                            :credential, :stamp, :stamp)
                """),
                    {
                        "workspace": "2" * 32,
                        "project": "5" * 32,
                        "node": node,
                        "mode": mode,
                        "credential": credential_id,
                        "stamp": "2026-01-01 00:00:00",
                    },
                )
        command.upgrade(config, "head")
        with engine.connect() as connection:
            assert connection.execute(
                text("SELECT id, ciphertext, preferences FROM credentials")
            ).all() == [("1" * 32, b"ciphertext", "{}")]
            assert connection.execute(
                text(
                    "SELECT node_id, credential_id FROM node_shared_credential_bindings"
                )
            ).all() == [("shared", "1" * 32)]
        command.downgrade(config, "0009_output_checks_and_history")
        with engine.connect() as connection:
            credential_columns = inspect(connection).get_columns("credentials")
            assert all(column["name"] != "preferences" for column in credential_columns)
            assert connection.execute(
                text("SELECT id, ciphertext FROM credentials")
            ).all() == [("1" * 32, b"ciphertext")]
        command.downgrade(config, "0004_feedback_reports")
        with engine.connect() as connection:
            assert connection.execute(
                text("SELECT scope, owner_user_id FROM credentials")
            ).all() == [("shared", None)]
            assert "node_user_credential_overrides" in _table_names(connection)
    finally:
        engine.dispose()
        get_settings.cache_clear()


def test_failure_details_backfill_interrupted_runs_and_reverse(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from datetime import UTC, datetime
    from uuid import UUID

    database_path = tmp_path / "failure-details.sqlite3"
    monkeypatch.setenv("GRAFY_DATABASE_URL", f"sqlite+aiosqlite:///{database_path}")
    get_settings.cache_clear()
    config = _alembic_config()
    engine = create_engine(f"sqlite:///{database_path}")
    workspace_id = UUID(int=9)
    project_id = UUID(int=10)
    now = datetime.now(UTC)
    try:
        command.upgrade(config, "0006_drop_inline_node_secrets")
        with engine.begin() as connection:
            connection.execute(
                schema.workspaces.insert().values(
                    id=workspace_id,
                    slug="failures",
                    name="Failures",
                    kind="shared",
                    created_at=now,
                    updated_at=now,
                )
            )
            connection.execute(
                schema.projects.insert().values(
                    id=project_id,
                    workspace_id=workspace_id,
                    name="Failures",
                    created_at=now,
                    updated_at=now,
                )
            )
            for run_number, status in ((1, "interrupted"), (2, "failed")):
                connection.execute(
                    text("""
                    INSERT INTO project_runs
                    (id, workspace_id, project_id, graph_id, targets, status,
                     created_at, finished_at, error)
                    VALUES (:id, :workspace, :project, 'main', '[]', :status,
                            :stamp, :stamp, 'old message')
                """),
                    {
                        "id": UUID(int=run_number).hex,
                        "workspace": workspace_id.hex,
                        "project": project_id.hex,
                        "status": status,
                        "stamp": "2026-01-01 00:00:00",
                    },
                )
        command.upgrade(config, "0007_failure_details_lib_names")
        with engine.connect() as connection:
            assert connection.execute(
                text("SELECT status, error_code, error_detail FROM project_runs")
            ).all() == [("interrupted", "interrupted", None), ("failed", None, None)]
            columns = {
                column["name"]
                for column in inspect(connection).get_columns("instance_pointers")
            }
            assert {"failure_code", "failure_detail"} <= columns
            assert "library_name" in {
                column["name"]
                for column in inspect(connection).get_columns("artifact_objects")
            }
        command.downgrade(config, "0006_drop_inline_node_secrets")
        with engine.connect() as connection:
            assert "error_code" not in {
                column["name"]
                for column in inspect(connection).get_columns("project_runs")
            }
            assert "library_name" not in {
                column["name"]
                for column in inspect(connection).get_columns("artifact_objects")
            }
            assert connection.scalar(text("SELECT COUNT(*) FROM project_runs")) == 2
    finally:
        engine.dispose()
        get_settings.cache_clear()


def test_map_item_results_are_created_with_an_empty_metadata_default_and_dropped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from datetime import UTC, datetime
    from uuid import UUID

    database_path = tmp_path / "map-items.sqlite3"
    monkeypatch.setenv("GRAFY_DATABASE_URL", f"sqlite+aiosqlite:///{database_path}")
    get_settings.cache_clear()
    config = _alembic_config()
    engine = create_engine(f"sqlite:///{database_path}")
    workspace_id = UUID(int=11)
    now = datetime.now(UTC)
    try:
        command.upgrade(config, "0008_map_item_results")
        with engine.begin() as connection:
            connection.execute(
                schema.workspaces.insert().values(
                    id=workspace_id,
                    slug="items",
                    name="Items",
                    kind="shared",
                    created_at=now,
                    updated_at=now,
                )
            )
            connection.execute(
                text("""
                INSERT INTO map_item_results
                (workspace_id, item_fingerprint, outputs, created_at)
                VALUES (:workspace, :key, '[]', '2026-01-01 00:00:00')
            """),
                {"workspace": workspace_id.hex, "key": "a" * 64},
            )
        with engine.connect() as connection:
            assert (
                connection.execute(
                    text("SELECT output_metadata FROM map_item_results")
                ).scalar_one()
                == "{}"
            )
        command.downgrade(config, "0007_failure_details_lib_names")
        with engine.connect() as connection:
            assert "map_item_results" not in _table_names(connection)
    finally:
        engine.dispose()
        get_settings.cache_clear()


def test_output_checks_and_history_are_created_and_dropped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database_path = tmp_path / "checks-history.sqlite3"
    monkeypatch.setenv("GRAFY_DATABASE_URL", f"sqlite+aiosqlite:///{database_path}")
    get_settings.cache_clear()
    config = _alembic_config()
    engine = create_engine(f"sqlite:///{database_path}")
    try:
        command.upgrade(config, "0009_output_checks_and_history")
        with engine.connect() as connection:
            tables = _table_names(connection)
            assert {"output_checks", "instance_result_history"} <= tables
            indexes = {
                index["name"]
                for index in inspect(connection).get_indexes("instance_result_history")
            }
            assert indexes == {"ix_instance_result_history_instance_recorded"}
        command.downgrade(config, "0008_map_item_results")
        with engine.connect() as connection:
            tables = _table_names(connection)
            assert "output_checks" not in tables
            assert "instance_result_history" not in tables
    finally:
        engine.dispose()
        get_settings.cache_clear()


def _document_migration() -> Any:
    return import_module("infra.db.migrations.versions.0013_explicit_document_fields")


def _migrate_graph(document: dict[str, Any]) -> dict[str, Any]:
    migration = _document_migration()
    project: dict[str, Any] = {
        "graphs": [{"id": "main", "name": "Main", "document": deepcopy(document)}]
    }

    changed = migration._update_document(project)
    result = project["graphs"][0]["document"]
    GraphDocument.model_validate(result)

    assert changed
    changed_again = migration._update_document(project)
    assert not changed_again
    return result


def _node(operator_id: str, config: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": "node",
        "kind": "builtin",
        "operator_id": operator_id,
        "operator_version": 1,
        "position": {"x": 0, "y": 0},
        "config": config,
    }


def test_document_migration_fills_missing_members_and_preserves_named_members() -> None:
    layout = {"position": {"x": 0, "y": 0}, "layout": {"width": 100, "height": 80}}
    annotations = [
        {"id": "annotation-a", "kind": "section", **layout},
        {"id": "annotation-b", "kind": "section", "member_ids": None, **layout},
        {
            "id": "annotation-c",
            "kind": "section",
            "member_ids": ["annotation-note"],
            **layout,
        },
        {"id": "annotation-note", "kind": "text", "text": "Keep me", **layout},
    ]

    result = _migrate_graph({"presentation": {"annotations": annotations}})

    migrated = result["presentation"]["annotations"]
    assert [a["member_ids"] for a in migrated] == [[], [], ["annotation-note"], []]
    assert migrated[3]["text"] == "Keep me"


@pytest.mark.parametrize(
    "operator_id",
    [
        "llm.ocr.provider",
        "llm.crop_reader.provider",
        "llm.structured_extractor.provider",
    ],
)
def test_document_migration_removes_only_node_level_base_url(operator_id: str) -> None:
    config = {
        "model": "vision",
        "options": {"base_url": "nested"},
        "fields": [{"id": "name", "name": "name", "kind": "string"}],
    }
    node = _node(operator_id, {**config, "base_url": "https://old.example"})

    result = _migrate_graph({"nodes": [node]})

    assert result["nodes"][0]["config"] == config


def test_document_migration_preserves_base_url_of_other_nodes() -> None:
    config = {"base_url": "https://service.example", "model": "vision"}
    llm = {**_node("llm.ocr.provider", {"base_url": None}), "id": "llm"}
    other = _node("other.provider", config)

    result = _migrate_graph({"nodes": [other, llm]})

    assert [node["config"] for node in result["nodes"]] == [config, {}]


def test_only_optional_primitives_become_nullable() -> None:
    primitives: list[dict[str, Any]] = [
        {"id": kind, "name": kind, "kind": kind}
        for kind in ("string", "integer", "number", "boolean")
    ]
    primitives.append({"id": "old", "name": "old", "kind": "string", "nullable": None})
    unchanged = [
        {"kind": "string", "required": True},
        {"kind": "integer", "nullable": False},
        {"kind": "number", "nullable": True},
        {
            "kind": "object",
            "fields": [
                {"id": "child", "name": "child", "kind": "string", "required": True}
            ],
        },
        {"kind": "sequence", "item_kind": "integer"},
        {"kind": "schema"},
        {"kind": "enum", "enum_values": ["a", "b"]},
        {"kind": "ref", "ref": "address"},
    ]
    definitions = [{"id": "address", "name": "address", "kind": "object"}]
    fields = [
        *primitives,
        *[{"id": str(i), "name": str(i), **field} for i, field in enumerate(unchanged)],
    ]
    node = _node("schema.builder", {"fields": fields, "definitions": definitions})
    expected = [
        *[{**field, "nullable": True} for field in primitives],
        *fields[len(primitives) :],
    ]

    result = _migrate_graph({"nodes": [node]})

    config = result["nodes"][0]["config"]
    JsonSchemaBuilderConfig.model_validate(config)
    assert config == {"fields": expected, "definitions": definitions}


def test_nested_and_definition_primitives_become_nullable() -> None:
    child = {"id": "child", "name": "child", "kind": "string"}
    group = {"id": "group", "name": "group", "kind": "object"}
    rows = {"id": "rows", "name": "rows", "kind": "sequence", "item_kind": "object"}
    node = _node(
        "schema.builder",
        {
            "fields": [{**group, "fields": [{**rows, "fields": [child]}]}],
            "definitions": [{**group, "fields": [child]}],
        },
    )
    nullable_child = {**child, "nullable": True}

    result = _migrate_graph({"nodes": [node]})

    config = result["nodes"][0]["config"]
    JsonSchemaBuilderConfig.model_validate(config)
    assert config == {
        "fields": [{**group, "fields": [{**rows, "fields": [nullable_child]}]}],
        "definitions": [{**group, "fields": [nullable_child]}],
    }


def test_stored_null_becomes_false_where_it_never_allowed_null() -> None:
    fields: list[dict[str, Any]] = [
        {"kind": "string", "required": True, "nullable": None},
        {"kind": "enum", "enum_values": ["a"], "nullable": None},
        {
            "kind": "sequence",
            "item_kind": "string",
            "nullable": None,
            "item_options": {"nullable": None, "max_length": 5},
        },
    ]
    fields = [{"id": str(i), "name": str(i), **f} for i, f in enumerate(fields)]

    result = _migrate_graph({"nodes": [_node("schema.builder", {"fields": fields})]})

    config = result["nodes"][0]["config"]
    JsonSchemaBuilderConfig.model_validate(config)
    assert [field["nullable"] for field in config["fields"]] == [False] * 3
    assert config["fields"][2]["item_options"] == {"nullable": False, "max_length": 5}


def test_document_backfill_updates_only_changed_heads_and_checkpoint_revisions(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database_path = tmp_path / "documents.sqlite3"
    monkeypatch.setenv("GRAFY_DATABASE_URL", f"sqlite+aiosqlite:///{database_path}")
    get_settings.cache_clear()
    config = _alembic_config()
    engine = create_engine(f"sqlite:///{database_path}")
    workspace, project = uuid4().hex, uuid4().hex
    legacy: dict[str, Any] = {
        "graphs": [
            {"id": "main", "name": "Main", "document": {}},
            {
                "id": "other",
                "name": "Other",
                "document": {
                    "nodes": [
                        _node("llm.ocr.provider", {"base_url": None, "model": "ocr"})
                    ]
                },
            },
        ]
    }
    try:
        command.upgrade(config, "0012_project_trash")
        with engine.begin() as connection:
            connection.exec_driver_sql("CREATE TABLE writes (source TEXT)")
            for table in ("project_heads", "project_checkpoints"):
                connection.exec_driver_sql(f"""
                    CREATE TRIGGER count_{table} AFTER UPDATE OF document ON {table}
                    BEGIN INSERT INTO writes VALUES ('{table}'); END
                """)
            connection.execute(
                text("""
                INSERT INTO project_heads
                (workspace_id, project_id, room_epoch, collaboration_sequence,
                 checkpoint_sequence, checkpoint_revision, name, document, updated_at)
                VALUES (:workspace, :project, :epoch, 0, 0, 101, 'Project', :doc, CURRENT_TIMESTAMP)
                """),
                {
                    "workspace": workspace,
                    "project": project,
                    "epoch": uuid4().hex,
                    "doc": json.dumps(legacy),
                },
            )
            connection.execute(
                text("""
                INSERT INTO project_checkpoints
                (workspace_id, project_id, revision, name, document, created_at)
                VALUES (:workspace, :project, :revision, 'Project', :doc, CURRENT_TIMESTAMP)
                """),
                [
                    {
                        "workspace": workspace,
                        "project": project,
                        "revision": revision,
                        "doc": json.dumps(
                            legacy if revision == 101 else {"graphs": []}
                        ),
                    }
                    for revision in range(1, 102)
                ],
            )

        command.upgrade(config, "0013_explicit_document_fields")

        with engine.connect() as connection:
            documents = (
                connection.execute(
                    text("""
                        SELECT document FROM project_heads UNION ALL
                        SELECT document FROM project_checkpoints WHERE revision = 101
                    """)
                )
                .scalars()
                .all()
            )
            assert len(documents) == 2
            for raw in documents:
                graphs = json.loads(raw)["graphs"]
                assert graphs[0]["document"] == {}
                graph = GraphDocument.model_validate(graphs[1]["document"])
                assert graph.nodes[0].config == {"model": "ocr"}
            writes = (
                connection.execute(text("SELECT source FROM writes ORDER BY source"))
                .scalars()
                .all()
            )
            assert writes == ["project_checkpoints", "project_heads"]

        command.downgrade(config, "0012_project_trash")
        command.upgrade(config, "0013_explicit_document_fields")

        with engine.connect() as connection:
            count = connection.scalar(text("SELECT COUNT(*) FROM writes"))
            assert count == 2
    finally:
        engine.dispose()
        get_settings.cache_clear()


MALFORMED_PROJECTS: list[object] = [
    None,
    [],
    "text",
    {},
    {"graphs": None},
    {"graphs": {}},
    {"graphs": [None, "text", {}, {"document": None}, {"document": []}]},
    {"graphs": [{"document": {"presentation": None, "nodes": None}}]},
    {"graphs": [{"document": {"presentation": [], "nodes": {}}}]},
    {"graphs": [{"document": {"presentation": {"annotations": None}}}]},
    {"graphs": [{"document": {"presentation": {"annotations": {}}}}]},
    {"graphs": [{"document": {"presentation": {"annotations": [None, "x"]}}}]},
    {"graphs": [{"document": {"nodes": [None, "text", {}]}}]},
    {"graphs": [{"document": {"nodes": [{"operator_id": "llm.ocr.provider"}]}}]},
    {
        "graphs": [
            {
                "document": {
                    "nodes": [
                        {"operator_id": "llm.ocr.provider", "config": None},
                        {"operator_id": "schema.builder", "config": []},
                        {"operator_id": "schema.builder", "config": {"fields": 1}},
                        {"operator_id": ["list"], "config": {"base_url": "x"}},
                        {"operator_id": None, "config": {"base_url": "x"}},
                        {"config": {"base_url": "x"}},
                    ]
                }
            }
        ]
    },
]


@pytest.mark.parametrize("project", MALFORMED_PROJECTS)
def test_document_migration_leaves_malformed_shapes_alone(project: object) -> None:
    migration = _document_migration()
    upgraded = deepcopy(project)
    downgraded = deepcopy(project)

    upgrade_changed = migration._update_document(upgraded)
    downgrade_changed = migration._restore_document(downgraded)

    assert not upgrade_changed
    assert not downgrade_changed
    assert upgraded == downgraded == project


@pytest.fixture(params=["sqlite", "postgresql"])
def round_trip_url(request: pytest.FixtureRequest, tmp_path: Path) -> str:
    if request.param == "postgresql":
        return request.getfixturevalue("empty_postgres_url")
    return f"sqlite+aiosqlite:///{tmp_path / 'round-trip.sqlite3'}"


async def _seed_project_document(database_url: str, document: dict[str, Any]) -> None:
    """One Project whose head and enough checkpoints to need a second page hold it."""
    now = datetime.now(UTC)
    workspace_id, project_id = uuid4(), uuid4()
    key = {"workspace_id": workspace_id, "project_id": project_id}
    stored = {"name": "Project", "document": document, "now": now}
    engine = create_async_engine(database_url)
    try:
        async with engine.begin() as connection:
            await connection.execute(
                schema.workspaces.insert().values(
                    id=workspace_id,
                    slug="existing",
                    name="Existing",
                    kind="shared",
                    created_at=now,
                    updated_at=now,
                )
            )
            await connection.execute(
                schema.projects.insert().values(
                    id=project_id,
                    workspace_id=workspace_id,
                    name="Project",
                    created_at=now,
                    updated_at=now,
                )
            )
            # The current column type would refuse a document from before the upgrade.
            stored_types = (
                bindparam("workspace_id", type_=Uuid()),
                bindparam("project_id", type_=Uuid()),
                bindparam("document", type_=JSON()),
                bindparam("now", type_=DateTime(timezone=True)),
            )
            await connection.execute(
                text("""
                INSERT INTO project_heads
                (workspace_id, project_id, room_epoch, collaboration_sequence,
                 checkpoint_sequence, checkpoint_revision, name, document, updated_at)
                VALUES (:workspace_id, :project_id, :epoch, 0, 0, 101, :name, :document, :now)
                """).bindparams(*stored_types, bindparam("epoch", type_=Uuid())),
                {**key, **stored, "epoch": uuid4()},
            )
            await connection.execute(
                text("""
                INSERT INTO project_checkpoints
                (workspace_id, project_id, revision, name, document, created_at)
                VALUES (:workspace_id, :project_id, :revision, :name, :document, :now)
                """).bindparams(*stored_types),
                [{**key, **stored, "revision": n} for n in range(1, 102)],
            )
    finally:
        await engine.dispose()


async def _stored_project_documents(database_url: str) -> list[dict[str, Any]]:
    engine = create_async_engine(database_url)
    try:
        async with engine.connect() as connection:
            rows = await connection.execute(
                text("""
                SELECT document FROM project_heads UNION ALL
                SELECT document FROM project_checkpoints
                """).columns(document=JSON())
            )
            return list(rows.scalars())
    finally:
        await engine.dispose()


def test_document_migration_round_trips_heads_and_checkpoints(
    round_trip_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GRAFY_DATABASE_URL", round_trip_url)
    get_settings.cache_clear()
    config = _alembic_config()
    frame = {"position": {"x": 0, "y": 0}, "layout": {"width": 100, "height": 80}}
    note = {"id": "annotation-note", "kind": "text", "text": "Keep me", **frame}
    section = {"id": "annotation-old", "kind": "section", **frame}
    named = {
        "id": "annotation-named",
        "kind": "section",
        "member_ids": ["annotation-note"],
        **frame,
    }
    field = {"id": "name", "name": "name", "kind": "string"}
    llm = _node("llm.ocr.provider", {"model": "ocr", "base_url": "https://old.example"})
    builder = {**_node("schema.builder", {"fields": [field]}), "id": "builder"}

    def project(
        annotations: list[dict[str, Any]], nodes: list[dict[str, Any]]
    ) -> dict[str, Any]:
        document = {"nodes": nodes, "presentation": {"annotations": annotations}}
        return {"graphs": [{"id": "main", "name": "Main", "document": document}]}

    explicit_nodes = [
        {**llm, "config": {"model": "ocr"}},
        {**builder, "config": {"fields": [{**field, "nullable": True}]}},
    ]
    upgraded = project(
        [{**note, "member_ids": []}, {**section, "member_ids": []}, named],
        explicit_nodes,
    )
    downgraded = project([note, {**section, "member_ids": []}, named], explicit_nodes)

    try:
        command.upgrade(config, "0012_project_trash")
        asyncio.run(
            _seed_project_document(
                round_trip_url, project([note, section, named], [llm, builder])
            )
        )

        command.upgrade(config, "0013_explicit_document_fields")
        after_upgrade = asyncio.run(_stored_project_documents(round_trip_url))

        assert after_upgrade == [upgraded] * 102
        ProjectDocument.model_validate(after_upgrade[0])

        command.downgrade(config, "0012_project_trash")
        after_downgrade = asyncio.run(_stored_project_documents(round_trip_url))

        assert after_downgrade == [downgraded] * 102

        command.upgrade(config, "0013_explicit_document_fields")
        after_second_upgrade = asyncio.run(_stored_project_documents(round_trip_url))

        assert after_second_upgrade == [upgraded] * 102
    finally:
        get_settings.cache_clear()


def _cards_migration() -> Any:
    return import_module("infra.db.migrations.versions.0014_presentation_cards")


ORIGIN: dict[str, Any] = {"x": 0, "y": 0}
FRAME: dict[str, Any] = {"position": ORIGIN, "layout": {"width": 100, "height": 80}}
TABLE_REF: dict[str, Any] = {
    "artifact_id": "00000000-0000-0000-0000-000000000001",
    "artifact_type": "table.data",
    "schema_version": 1,
}
# Two nodes and an Agent whose ids read like card ids of either release.
MEMBERS_NOT_CARDS = ["reader", "card-reader", "artifact-viewer-reader", "card-agent"]


def _canvas_project(
    *,
    presentation: dict[str, Any],
    source_card_ids: list[str | None],
    context_card_ids: list[str],
) -> dict[str, Any]:
    """A Project whose canvas uses every field that can name a card.

    ``presentation`` holds what the migration renames. Everything written here has to
    come through unchanged, including text and settings that quote a card id.
    """
    presentation["annotations"].append(
        {
            "id": "annotation-note",
            "kind": "text",
            "text": "artifact-viewer-output",
            "member_ids": [],
            **FRAME,
        }
    )
    nodes = [
        {**_node("table.merge", {"quoted": ["artifact-viewer-output"]}), "id": node_id}
        for node_id in ("reader", "card-reader", "artifact-viewer-reader")
    ]
    origin = {
        "id": "origin-1",
        "to_node": "reader",
        "to_port": "tables",
        "value": {
            "sequence_id": "00000000-0000-0000-0000-000000000002",
            "artifact_type": TABLE_REF["artifact_type"],
            "schema_version": TABLE_REF["schema_version"],
            "item_refs": [TABLE_REF, TABLE_REF, TABLE_REF],
        },
        "source_card_ids": source_card_ids,
    }
    agent = {
        "id": "card-agent",
        "name": "Archivist",
        "context": [
            {
                "id": "context-node",
                "kind": "node_output",
                "node_id": "reader",
                "port": "table",
            },
            *[
                {"id": f"context-{index}", "kind": "card", "card_id": card_id}
                for index, card_id in enumerate(context_card_ids)
            ],
        ],
    }
    document = {
        "nodes": nodes,
        "origins": [origin],
        "agents": [agent],
        "presentation": presentation,
    }
    return {
        "graphs": [
            {"id": "empty", "name": "Empty", "document": {}},
            {"id": "main", "name": "Main", "document": document},
        ]
    }


def _saved_view(card_id: str) -> dict[str, Any]:
    leaves = [{"kind": "leaf", "pane_id": pane_id} for pane_id in ("card-pane", "node")]
    return {
        "id": "view-1",
        "title": "Compare",
        "root": {
            "kind": "split",
            "id": "split",
            "axis": "row",
            "first": leaves[0],
            "second": leaves[1],
        },
        "panes": [
            {"id": "card-pane", "source": {"kind": "card", "card_id": card_id}},
            {
                "id": "node",
                "source": {
                    "kind": "output",
                    "node_id": "artifact-viewer-reader",
                    "port": "table",
                },
            },
        ],
    }


def _project_with_viewers() -> dict[str, Any]:
    """What revision 0013 stores."""
    return _canvas_project(
        presentation={
            "viewers": [
                {"id": "artifact-viewer-output", "position": ORIGIN, "title": "Places"},
                {
                    "id": "artifact-viewer-file",
                    "position": ORIGIN,
                    "artifact_ref": TABLE_REF,
                },
                # Card ids that read like the link ids of either release.
                {"id": "artifact-viewer-edge-1", "position": ORIGIN},
                {"id": "artifact-viewer-link-1", "position": ORIGIN},
            ],
            "links": [
                {
                    "id": "artifact-viewer-edge-1",
                    "source_node_id": "card-reader",
                    "source_port_name": "table",
                    "target_viewer_id": "artifact-viewer-output",
                },
            ],
            "bindings": [
                {
                    "id": "artifact-viewer-binding-1",
                    "source_viewer_id": "artifact-viewer-file",
                    "target_viewer_id": "artifact-viewer-output",
                    "mappings": [{"source_field": "id", "target_field": "id"}],
                    "effects": ["filter"],
                },
            ],
            "annotations": [
                {
                    "id": "annotation-graph",
                    "kind": "section",
                    "member_ids": [
                        "artifact-viewer-output",
                        *MEMBERS_NOT_CARDS,
                        "artifact-viewer-edge-1",
                        "artifact-viewer-link-1",
                        "annotation-note",
                    ],
                    **FRAME,
                },
            ],
            "views": [_saved_view("artifact-viewer-file")],
        },
        source_card_ids=["artifact-viewer-file", None, "artifact-viewer-removed"],
        context_card_ids=["artifact-viewer-output", "artifact-viewer-removed"],
    )


def _project_with_cards() -> dict[str, Any]:
    """The same Project in revision 0014."""
    return _canvas_project(
        presentation={
            "cards": [
                {"id": "card-output", "position": ORIGIN, "title": "Places"},
                {"id": "card-file", "position": ORIGIN, "artifact_ref": TABLE_REF},
                {"id": "card-edge-1", "position": ORIGIN},
                {"id": "card-link-1", "position": ORIGIN},
            ],
            "links": [
                {
                    "id": "card-link-1",
                    "source_node_id": "card-reader",
                    "source_port_name": "table",
                    "target_card_id": "card-output",
                },
            ],
            "bindings": [
                {
                    "id": "card-binding-1",
                    "source_card_id": "card-file",
                    "target_card_id": "card-output",
                    "mappings": [{"source_field": "id", "target_field": "id"}],
                    "effects": ["filter"],
                },
            ],
            "annotations": [
                {
                    "id": "annotation-graph",
                    "kind": "section",
                    "member_ids": [
                        "card-output",
                        *MEMBERS_NOT_CARDS,
                        "card-edge-1",
                        "card-link-1",
                        "annotation-note",
                    ],
                    **FRAME,
                },
            ],
            "views": [_saved_view("card-file")],
        },
        source_card_ids=["card-file", None, "card-removed"],
        context_card_ids=["card-output", "card-removed"],
    )


def test_card_migration_renames_every_card_reference_and_nothing_else() -> None:
    migration = _cards_migration()
    project = _project_with_viewers()

    changed = migration._upgrade_document(project)
    changed_again = migration._upgrade_document(project)

    assert changed
    assert not changed_again
    assert project == _project_with_cards()


def test_live_models_read_a_migrated_canvas_without_dropping_members() -> None:
    project = _project_with_viewers()

    _cards_migration()._upgrade_document(project)
    stored = ProjectDocument.model_validate(project)

    presentation = stored.get_graph("main").document.presentation
    expected = project["graphs"][1]["document"]["presentation"]
    assert [card.id for card in presentation.cards] == [
        card["id"] for card in expected["cards"]
    ]
    assert (
        list(presentation.annotations[0].member_ids)
        == (expected["annotations"][0]["member_ids"])
    )


def test_card_downgrade_restores_every_card_reference_and_nothing_else() -> None:
    migration = _cards_migration()
    project = _project_with_cards()

    changed = migration._downgrade_document(project)
    changed_again = migration._downgrade_document(project)

    assert changed
    assert not changed_again
    assert project == _project_with_viewers()


def _canvas_with_card(card_id: str, **document: Any) -> dict[str, Any]:
    presentation = {"viewers": [{"id": card_id}], **document.pop("presentation", {})}
    canvas = {"presentation": presentation, **document}
    return {"graphs": [{"id": "main", "document": canvas}]}


@pytest.mark.parametrize(
    ("project", "taken"),
    [
        (_canvas_with_card("artifact-viewer-1", nodes=[{"id": "card-1"}]), "card-1"),
        (_canvas_with_card("artifact-viewer-1", agents=[{"id": "card-1"}]), "card-1"),
        (
            _canvas_with_card(
                "artifact-viewer-1", presentation={"annotations": [{"id": "card-1"}]}
            ),
            "card-1",
        ),
        (
            _canvas_with_card(
                "artifact-viewer-1",
                presentation={
                    "viewers": [{"id": "artifact-viewer-1"}, {"id": "card-1"}]
                },
            ),
            "card-1",
        ),
        (
            _canvas_with_card(
                "output",
                presentation={
                    "links": [{"id": "artifact-viewer-edge-1"}, {"id": "card-link-1"}]
                },
            ),
            "card-link-1",
        ),
        (
            _canvas_with_card(
                "output",
                presentation={
                    "bindings": [
                        {"id": "artifact-viewer-binding-1"},
                        {"id": "card-binding-1"},
                    ]
                },
            ),
            "card-binding-1",
        ),
    ],
    ids=["node", "agent", "annotation", "card", "link", "binding"],
)
def test_card_migration_refuses_an_id_that_is_already_taken(
    project: dict[str, Any], taken: str
) -> None:
    before = deepcopy(project)

    with pytest.raises(RuntimeError) as refused:
        _cards_migration()._upgrade_document(project)

    assert "graph 'main'" in str(refused.value)
    assert repr(taken) in str(refused.value)
    assert project == before


def test_card_downgrade_refuses_an_id_that_is_already_taken() -> None:
    project = _single_canvas(
        {
            "nodes": [{"id": "artifact-viewer-1"}],
            "presentation": {"cards": [{"id": "card-1"}]},
        }
    )

    with pytest.raises(RuntimeError, match="artifact-viewer-1"):
        _cards_migration()._downgrade_document(project)


def test_card_migration_names_the_project_of_a_taken_id(
    round_trip_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GRAFY_DATABASE_URL", round_trip_url)
    get_settings.cache_clear()
    config = _alembic_config()
    before = _canvas_with_card("artifact-viewer-1", nodes=[{"id": "card-1"}])
    try:
        command.upgrade(config, "0013_explicit_document_fields")
        asyncio.run(_seed_project_document(round_trip_url, before))

        with pytest.raises(RuntimeError) as refused:
            command.upgrade(config, "0014_presentation_cards")
        stored = asyncio.run(_stored_project_documents(round_trip_url))

        message = str(refused.value)
        assert re.search(r"project_heads \(.*project_id [0-9a-f-]{36}\)", message)
        assert "graph 'main'" in message
        assert "'card-1'" in message
        assert stored == [before] * 102
    finally:
        get_settings.cache_clear()


WRONG_SHAPES: list[object] = [None, {}, "text", 1, [None, "text", 1, [], {}]]
MALFORMED_CANVASES: list[dict[str, object]] = [
    {"origins": [{"source_card_ids": None}, {"source_card_ids": {}}]},
    {"origins": [{"source_card_ids": [None, 1, ["card-1"], {}]}]},
    {"agents": [{"context": None}, {"context": [None, {}]}]},
    {"agents": [{"id": ["card-1"], "context": [{"card_id": None}]}]},
    {"presentation": {"links": [{"id": None}, {"id": ["card-link-1"]}]}},
    {"presentation": {"bindings": [{"id": 1}]}},
    {"presentation": {"annotations": [{"member_ids": None}, {"member_ids": "card-1"}]}},
    {"presentation": {"annotations": [{"member_ids": [None, 1, ["card-1"], {}]}]}},
    {"presentation": {"views": [{"panes": None}, {"panes": [None, {}]}]}},
    {
        "presentation": {
            "views": [{"panes": [{"source": None}, {"source": ["card-1"]}]}]
        }
    },
    *[{"origins": shape, "agents": shape, "nodes": shape} for shape in WRONG_SHAPES],
    *[
        {"presentation": {name: shape}}
        for name in ("links", "bindings", "annotations", "views")
        for shape in WRONG_SHAPES
    ],
]


def _single_canvas(document: dict[str, object]) -> dict[str, object]:
    return {"graphs": [{"document": document}]}


@pytest.mark.parametrize(
    "project", [*MALFORMED_PROJECTS, *map(_single_canvas, MALFORMED_CANVASES)]
)
def test_card_migration_leaves_malformed_shapes_alone(project: object) -> None:
    migration = _cards_migration()
    upgraded = deepcopy(project)
    downgraded = deepcopy(project)

    upgrade_changed = migration._upgrade_document(upgraded)
    downgrade_changed = migration._downgrade_document(downgraded)

    assert not upgrade_changed
    assert not downgrade_changed
    assert upgraded == downgraded == project


@pytest.mark.parametrize("cards", WRONG_SHAPES)
def test_card_migration_renames_the_field_around_malformed_cards(cards: object) -> None:
    migration = _cards_migration()
    project = _single_canvas({"presentation": {"viewers": deepcopy(cards)}})

    migration._upgrade_document(project)
    upgraded = deepcopy(project)
    migration._downgrade_document(project)

    assert upgraded == _single_canvas({"presentation": {"cards": cards}})
    assert project == _single_canvas({"presentation": {"viewers": cards}})


@pytest.mark.parametrize(
    "element", [None, [], "text", {}, {"canvas_item_id": None}, {"canvas_item_id": 1}]
)
def test_card_migration_leaves_reports_without_a_canvas_item_alone(
    element: object,
) -> None:
    migration = _cards_migration()
    stored = deepcopy(element)

    upgrade_changed = migration._upgrade_element(stored)
    downgrade_changed = migration._downgrade_element(stored)

    assert not upgrade_changed
    assert not downgrade_changed
    assert stored == element


async def _seed_feedback(database_url: str, canvas_item_ids: list[str | None]) -> None:
    now = datetime.now(UTC)
    client = FeedbackClient(
        viewport_width=1,
        viewport_height=1,
        device_pixel_ratio=1,
        user_agent="test",
        color_scheme="light",
    )
    rect = FeedbackRect(x=0, y=0, width=1, height=1)
    engine = create_async_engine(database_url)
    try:
        async with engine.begin() as connection:
            for item_id in canvas_item_ids:
                element = FeedbackElement(
                    tag="div", selector="div", canvas_item_id=item_id, rect=rect
                )
                await connection.execute(
                    schema.feedback_reports.insert().values(
                        id=uuid4(),
                        kind=FeedbackKind.BUG,
                        message="Broken",
                        page_path="/",
                        # A report about no element stores SQL NULL.
                        element=None if item_id is None else element,
                        client=client,
                        status=FeedbackStatus.OPEN,
                        created_at=now,
                    )
                )
    finally:
        await engine.dispose()


async def _reported_canvas_items(database_url: str) -> list[str | None]:
    engine = create_async_engine(database_url)
    try:
        async with engine.connect() as connection:
            elements = await connection.scalars(
                select(schema.feedback_reports.c.element)
            )
            items = [element and element.canvas_item_id for element in elements]
            return sorted(items, key=str)
    finally:
        await engine.dispose()


def test_card_migration_round_trips_stored_documents_and_reports(
    round_trip_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GRAFY_DATABASE_URL", round_trip_url)
    get_settings.cache_clear()
    config = _alembic_config()
    before = _project_with_viewers()
    after = _project_with_cards()

    try:
        command.upgrade(config, "0013_explicit_document_fields")
        asyncio.run(_seed_project_document(round_trip_url, before))
        asyncio.run(
            _seed_feedback(round_trip_url, ["artifact-viewer-output", "node-1", None])
        )

        command.upgrade(config, "0014_presentation_cards")
        first_upgrade = asyncio.run(_stored_project_documents(round_trip_url))
        first_items = asyncio.run(_reported_canvas_items(round_trip_url))

        assert first_upgrade == [after] * 102
        ProjectDocument.model_validate(first_upgrade[0])
        assert first_items == [None, "card-output", "node-1"]

        command.downgrade(config, "0013_explicit_document_fields")
        downgraded = asyncio.run(_stored_project_documents(round_trip_url))
        downgraded_items = asyncio.run(_reported_canvas_items(round_trip_url))

        assert downgraded == [before] * 102
        assert downgraded_items == [None, "artifact-viewer-output", "node-1"]

        command.upgrade(config, "0014_presentation_cards")
        second_upgrade = asyncio.run(_stored_project_documents(round_trip_url))
        second_items = asyncio.run(_reported_canvas_items(round_trip_url))

        assert second_upgrade == first_upgrade
        assert second_items == first_items
    finally:
        get_settings.cache_clear()


def test_card_migration_writes_only_the_rows_it_changes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database_path = tmp_path / "cards.sqlite3"
    database_url = f"sqlite+aiosqlite:///{database_path}"
    monkeypatch.setenv("GRAFY_DATABASE_URL", database_url)
    get_settings.cache_clear()
    config = _alembic_config()
    engine = create_engine(f"sqlite:///{database_path}")
    try:
        command.upgrade(config, "0013_explicit_document_fields")
        asyncio.run(_seed_project_document(database_url, {"graphs": []}))
        asyncio.run(_seed_feedback(database_url, ["node-1", None]))
        with engine.begin() as connection:
            connection.execute(
                text(
                    "UPDATE project_checkpoints SET document = :doc WHERE revision = 101"
                ),
                {"doc": json.dumps(_project_with_viewers())},
            )
            connection.exec_driver_sql("CREATE TABLE writes (source TEXT)")
            for table, column in (
                ("project_heads", "document"),
                ("project_checkpoints", "document"),
                ("feedback_reports", "element"),
            ):
                connection.exec_driver_sql(f"""
                    CREATE TRIGGER count_{table} AFTER UPDATE OF {column} ON {table}
                    BEGIN INSERT INTO writes VALUES ('{table}'); END
                """)

        command.upgrade(config, "0014_presentation_cards")

        with engine.connect() as connection:
            writes = connection.scalars(text("SELECT source FROM writes")).all()
        assert writes == ["project_checkpoints"]
    finally:
        engine.dispose()
        get_settings.cache_clear()
