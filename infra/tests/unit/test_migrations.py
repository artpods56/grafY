import asyncio
import json
import logging
import re
from copy import deepcopy
from dataclasses import dataclass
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
from grafy_core.artifacts import ArtifactTypeKey
from grafy_core.domain.feedback import (
    FeedbackClient,
    FeedbackElement,
    FeedbackKind,
    FeedbackRect,
    FeedbackStatus,
)
from grafy_core.kernel.instances import ExpandedGraph
from grafy_core.nodes import InputPortSpec, OutputPortSpec
from grafy_persistence import schema
from grafy_testkit.kernel.builders import FakeOperator, FakePorts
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

from infra.tests.unit.canvas_documents import MigratedCanvas, canvas_of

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
RETIRED_AGENT_TABLES = {
    "agent_conversation_events",
    "agent_conversations",
    "agent_keys",
    "agent_turns",
}
HEAD_TABLES = (
    (BASELINE_TABLES - {"node_secrets"} - RETIRED_AGENT_TABLES)
    | (VAULT_TABLES - {"node_user_credential_overrides"})
    | {
        "workspace_packs",
        "feedback_reports",
        "map_item_results",
        "output_checks",
        "instance_result_history",
        "project_run_steps",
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
        "0015_derived_graph_ports.py",
        "0016_single_project_canvas.py",
        "0017_run_steps.py",
        "0018_run_source_names.py",
    ]

    script = ScriptDirectory.from_config(_alembic_config())
    assert script.get_heads() == ["0018_run_source_names"]
    revisions = list(script.walk_revisions())
    assert [revision.revision for revision in revisions] == [
        "0018_run_source_names",
        "0017_run_steps",
        "0016_single_project_canvas",
        "0015_derived_graph_ports",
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


def test_source_names_remain_unknown_for_existing_runs(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database_path = tmp_path / "source-names.sqlite3"
    monkeypatch.setenv("GRAFY_DATABASE_URL", f"sqlite+aiosqlite:///{database_path}")
    get_settings.cache_clear()
    config = _alembic_config()
    engine = create_engine(f"sqlite:///{database_path}")
    workspace_id, project_id, run_id = uuid4(), uuid4(), uuid4()
    now = datetime.now(UTC)
    try:
        command.upgrade(config, "0017_run_steps")
        with engine.begin() as connection:
            connection.execute(
                schema.workspaces.insert().values(
                    id=workspace_id,
                    slug="maps",
                    name="Maps",
                    kind="shared",
                    created_at=now,
                    updated_at=now,
                )
            )
            connection.execute(
                schema.projects.insert().values(
                    workspace_id=workspace_id,
                    id=project_id,
                    name="Atlas",
                    created_at=now,
                    updated_at=now,
                )
            )
            connection.execute(
                schema.project_runs.insert().values(
                    workspace_id=workspace_id,
                    project_id=project_id,
                    id=run_id,
                    targets=[],
                    status="succeeded",
                    created_at=now,
                    finished_at=now,
                )
            )

        command.upgrade(config, "0018_run_source_names")
        with engine.connect() as connection:
            row = connection.execute(select(schema.project_runs)).one()

        assert row.id == run_id
        assert row.source_names is None

        command.downgrade(config, "0017_run_steps")
        with engine.connect() as connection:
            columns = inspect(connection).get_columns("project_runs")
            preserved = connection.scalar(select(schema.project_runs.c.id))

        assert "source_names" not in {column["name"] for column in columns}
        assert preserved == run_id
    finally:
        engine.dispose()
        get_settings.cache_clear()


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
        command.upgrade(config, "0015_derived_graph_ports")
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
    canvas_of(project)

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
                stored = json.loads(raw)
                assert stored["graphs"][0]["document"] == {}
                [node] = canvas_of(stored).document.nodes
                assert node.config == {"model": "ocr"}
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
        canvas_of(after_upgrade[0])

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
    del project["graphs"][0]

    _cards_migration()._upgrade_document(project)
    canvas = canvas_of(project).document

    presentation = project["graphs"][0]["document"]["presentation"]
    assert [card.id for card in canvas.cards] == [
        card["id"] for card in presentation["cards"]
    ]
    members = {
        item.id
        for item in (*canvas.nodes, *canvas.cards, *canvas.notes)
        if item.graph_id == "annotation-graph"
    }
    # Revision 0016 keeps every member but the Agent.
    assert members == {*presentation["annotations"][0]["member_ids"]} - {"card-agent"}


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
        canvas_of(first_upgrade[0])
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


# --- Migration 0015: derived graph ports (ADR 0040) ---------------------------


def _ports_migration() -> Any:
    return import_module("infra.db.migrations.versions.0015_derived_graph_ports")


PORTS_PROJECT_ID = "3dcedf22-b21d-4446-b5dc-c0cdf2a1c607"

PORTS_ARTIFACT_REF: dict[str, Any] = {
    "artifact_id": "00000000-0000-0000-0000-000000000001",
    "artifact_type": "table.data",
    "schema_version": 1,
}


def _ports_node(
    node_id: str,
    operator_id: str,
    *,
    kind: str = "builtin",
    config: dict[str, Any] | None = None,
    plugs: list[dict[str, str]] | None = None,
) -> dict[str, Any]:
    return {
        "kind": kind,
        "id": node_id,
        "operator_id": operator_id,
        "operator_version": 1,
        "config": config or {},
        "position": {"x": 0, "y": 0},
        "input_plugs": plugs or [],
        "artifact_type_bindings": [],
    }


def _boundary_input(node_id: str, public_name: str, **config: Any) -> dict[str, Any]:
    return _ports_node(
        node_id, "graph.input", config={"public_name": public_name, **config}
    )


def _boundary_output(node_id: str, public_name: str) -> dict[str, Any]:
    return _ports_node(node_id, "graph.output", config={"public_name": public_name})


def _call_node(node_id: str, graph_id: str) -> dict[str, Any]:
    return _ports_node(node_id, graph_id, kind="call")


def _ports_edge(
    edge_id: str,
    from_node: str,
    from_port: str,
    to_node: str,
    to_port: str,
    *,
    to_plug: str | None = None,
    enabled: bool = True,
    collection_mode: str = "direct",
    projection: dict[str, Any] | None = None,
    conversion_path: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    return {
        "id": edge_id,
        "enabled": enabled,
        "from_node": from_node,
        "from_port": from_port,
        "to_node": to_node,
        "to_port": to_port,
        "to_plug": to_plug,
        "collection_mode": collection_mode,
        "projection": projection,
        "conversion_path": conversion_path or [],
        "route_offset": None,
    }


def _ports_origin(
    origin_id: str, to_node: str, to_port: str, *, to_plug: str | None = None
) -> dict[str, Any]:
    return {
        "id": origin_id,
        "to_node": to_node,
        "to_port": to_port,
        "to_plug": to_plug,
        "value": dict(PORTS_ARTIFACT_REF),
    }


def _ports_graph(
    graph_id: str,
    *,
    nodes: list[dict[str, Any]] | None = None,
    edges: list[dict[str, Any]] | None = None,
    origins: list[dict[str, Any]] | None = None,
    agents: list[dict[str, Any]] | None = None,
    presentation: dict[str, Any] | None = None,
    refresh_generations: dict[str, int] | None = None,
) -> dict[str, Any]:
    return {
        "id": graph_id,
        "name": graph_id,
        "refresh_generations": refresh_generations or {},
        "document": {
            "schema_version": 7,
            "agents": agents or [],
            "nodes": nodes or [],
            "edges": edges or [],
            "origins": origins or [],
            "presentation": presentation
            or {
                "cards": [],
                "links": [],
                "bindings": [],
                "annotations": [],
                "views": [],
            },
        },
    }


def _migrate_ports_project(project: dict[str, Any]) -> dict[str, Any]:
    """Run 0015 over one Project document; the kernel must read what 0016 makes of it."""
    migration = _ports_migration()
    migrated = deepcopy(project)
    assert migration._upgrade_document(PORTS_PROJECT_ID, migrated)
    # A second run changes nothing: no boundary nodes are left to remove.
    assert not migration._upgrade_document(PORTS_PROJECT_ID, migrated)
    for graph in migrated["graphs"]:
        _expand_ports(migrated, graph["id"])
    return migrated


def _ports_lookup_project() -> dict[str, Any]:
    """A GeoNames-style lookup Graph and a main Graph that calls it.

    The public names equal the lookup step's own port names, so a correct
    migration keeps every caller reference and pane working unchanged.
    """
    lookup = _ports_graph(
        "lookup",
        nodes=[
            _boundary_input("in-name", "name"),
            _boundary_input("in-near", "near", required=False),
            _ports_node("lookup", "geonames.search"),
            _boundary_output("out", "candidates"),
        ],
        edges=[
            _ports_edge("e-name", "in-name", "value", "lookup", "name"),
            _ports_edge("e-near", "in-near", "value", "lookup", "near"),
            _ports_edge("e-out", "lookup", "candidates", "out", "value"),
        ],
    )
    main = _ports_graph(
        "main",
        nodes=[
            _ports_node("query", "scalar.text"),
            _call_node("place", "lookup"),
            _ports_node("table", "table.merge"),
        ],
        edges=[
            _ports_edge("e-in", "query", "value", "place", "name"),
            _ports_edge("e-read", "place", "candidates", "table", "rows"),
        ],
        presentation={
            "cards": [],
            "links": [],
            "bindings": [],
            "annotations": [],
            "views": [
                {
                    "id": "view-places",
                    "title": "Places",
                    "root": {
                        "kind": "split",
                        "id": "split-1",
                        "axis": "row",
                        "first": {"kind": "leaf", "pane_id": "pane-places"},
                        "second": {"kind": "leaf", "pane_id": "pane-default"},
                    },
                    "panes": [
                        {
                            "id": "pane-places",
                            "source": {
                                "kind": "live-tool",
                                "graph_id": "lookup",
                                "output_port": "candidates",
                            },
                        },
                        {
                            "id": "pane-default",
                            "source": {"kind": "live-tool", "graph_id": "lookup"},
                        },
                    ],
                }
            ],
        },
    )
    return {"graphs": [main, lookup]}


def test_ports_migration_keeps_lookup_names_and_names_a_pane_without_a_port() -> None:
    migrated = _migrate_ports_project(_ports_lookup_project())

    lookup_doc = migrated["graphs"][1]["document"]
    assert [node["id"] for node in lookup_doc["nodes"]] == ["lookup"]
    assert lookup_doc["edges"] == []

    main_doc = migrated["graphs"][0]["document"]
    assert main_doc["edges"][0]["to_port"] == "name"
    assert main_doc["edges"][1]["from_port"] == "candidates"
    panes = main_doc["presentation"]["views"][0]["panes"]
    assert panes[0]["source"]["output_port"] == "candidates"
    # An absent output_port becomes the first old output's derived name.
    assert panes[1]["source"]["output_port"] == "candidates"


def test_ports_migration_wires_one_caller_edge_per_consumer() -> None:
    callee = _ports_graph(
        "callee",
        nodes=[
            _boundary_input("in", "table"),
            _ports_node("load", "table.load"),
            _ports_node("merge", "table.merge"),
        ],
        edges=[
            _ports_edge("e1", "in", "value", "load", "table"),
            _ports_edge("e2", "in", "value", "merge", "table"),
        ],
    )
    main = _ports_graph(
        "main",
        nodes=[_ports_node("source", "scalar.text"), _call_node("call", "callee")],
        edges=[_ports_edge("e-in", "source", "value", "call", "table")],
    )

    migrated = _migrate_ports_project({"graphs": [main, callee]})

    # Both consumers share the port name, so every colliding port is qualified.
    edges = migrated["graphs"][0]["document"]["edges"]
    assert [(edge["id"], edge["to_port"]) for edge in edges] == [
        ("e-in", "table@load"),
        ("e-in#2", "table@merge"),
    ]


def test_ports_migration_moves_a_held_default_to_its_consumers() -> None:
    callee = _ports_graph(
        "callee",
        nodes=[
            _boundary_input("in", "places"),
            _ports_node("collect", "table.collect"),
        ],
        edges=[_ports_edge("e1", "in", "value", "collect", "items")],
        origins=[_ports_origin("origin-default", "in", "value")],
    )

    migrated = _migrate_ports_project({"graphs": [callee]})

    document = migrated["graphs"][0]["document"]
    assert [node["id"] for node in document["nodes"]] == ["collect"]
    assert document["edges"] == []
    origins = document["origins"]
    assert len(origins) == 1
    assert origins[0]["id"] == "origin-default"
    assert origins[0]["to_node"] == "collect"
    assert origins[0]["to_port"] == "items"
    assert origins[0]["to_plug"] is None


def test_ports_migration_drops_a_held_default_when_a_call_site_feeds_the_port() -> None:
    callee = _ports_graph(
        "callee",
        nodes=[
            _boundary_input("in", "places"),
            _ports_node("collect", "table.collect"),
        ],
        edges=[_ports_edge("e1", "in", "value", "collect", "items")],
        origins=[_ports_origin("origin-default", "in", "value")],
    )
    main = _ports_graph(
        "main",
        nodes=[_ports_node("source", "scalar.text"), _call_node("call", "callee")],
        edges=[_ports_edge("e-in", "source", "value", "call", "places")],
    )

    migrated = _migrate_ports_project({"graphs": [main, callee]})

    assert migrated["graphs"][1]["document"]["origins"] == []
    assert migrated["graphs"][0]["document"]["edges"][0]["to_port"] == "items"


LEGACY_CANVAS_CHECKPOINT_BEFORE_0015: dict[str, Any] = {
    "workspace_id": "825ee148-284b-4ce0-83c0-d45b66b31f5c",
    "project_id": "3dcedf22-b21d-4446-b5dc-c0cdf2a1c607",
    "revision": 17,
    "name": "Mogilev gazetteer",
    "created_at": "2026-07-14T08:30:00Z",
    "document": {
        "graphs": [
            {
                "id": "main",
                "name": "Main",
                "refresh_generations": {"source": 2},
                "document": {
                    "schema_version": 7,
                    "agents": [
                        {
                            "id": "agent-1",
                            "name": "Archivist",
                            "instructions": "Check the spelling.",
                            "model": {"kind": "deployment"},
                            "context": [],
                            "tools": [],
                            "position": {"x": 180.0, "y": 550.0},
                            "width": 360.0,
                            "height": 480.0,
                        }
                    ],
                    "nodes": [
                        {
                            "kind": "builtin",
                            "id": "source",
                            "operator_id": "scalar.text",
                            "operator_version": 1,
                            "config": {"value": "с. Маслаки"},
                            "position": {"x": 120.0, "y": 150.0},
                            "layout": None,
                            "input_plugs": [],
                            "artifact_type_bindings": [],
                        },
                        {
                            "kind": "call",
                            "id": "normalize",
                            "operator_id": "spelling",
                            "operator_version": 1,
                            "config": {},
                            "position": {"x": 600.0, "y": 150.0},
                            "layout": None,
                            "input_plugs": [],
                            "artifact_type_bindings": [],
                        },
                    ],
                    "edges": [
                        {
                            "id": "edge-place-name",
                            "enabled": True,
                            "from_node": "source",
                            "from_port": "value",
                            "to_node": "normalize",
                            "to_port": "original",
                            "to_plug": None,
                            "collection_mode": "direct",
                            "projection": None,
                            "conversion_path": [],
                            "route_offset": None,
                        }
                    ],
                    "origins": [],
                    "presentation": {
                        "cards": [
                            {
                                "id": "card-name",
                                "position": {"x": 1100.0, "y": 150.0},
                                "layout": None,
                                "mode": None,
                                "title": "Transcription",
                                "artifact_ref": None,
                            }
                        ],
                        "links": [
                            {
                                "id": "card-link-name",
                                "source_node_id": "normalize",
                                "source_port_name": "transcription",
                                "target_card_id": "card-name",
                                "projection": None,
                                "route_offset": None,
                            }
                        ],
                        "bindings": [],
                        "annotations": [
                            {
                                "id": "annotation-row",
                                "kind": "section",
                                "position": {"x": 0.0, "y": 0.0},
                                "layout": {"width": 1600.0, "height": 1100.0},
                                "title": "Read the sheet",
                                "text": "",
                                "color": "#475569",
                            },
                            {
                                "id": "annotation-check",
                                "kind": "section",
                                "position": {"x": 550.0, "y": 70.0},
                                "layout": {"width": 960.0, "height": 720.0},
                                "title": "Check names",
                                "text": "",
                                "color": "#B45309",
                            },
                            {
                                "id": "annotation-note",
                                "kind": "text",
                                "position": {"x": 650.0, "y": 500.0},
                                "layout": {"width": 240.0, "height": 120.0},
                                "title": "",
                                "text": "Compare the 1864 edition.",
                                "color": "#475569",
                            },
                        ],
                        "views": [],
                    },
                },
            },
            {
                "id": "spelling",
                "name": "Graph 2",
                "refresh_generations": {},
                "document": {
                    "schema_version": 7,
                    "agents": [],
                    "nodes": [
                        {
                            "kind": "builtin",
                            "id": "input",
                            "operator_id": "graph.input",
                            "operator_version": 1,
                            "config": {"public_name": "original", "required": True},
                            "position": {"x": 0.0, "y": 0.0},
                            "layout": None,
                            "input_plugs": [],
                            "artifact_type_bindings": [],
                        },
                        {
                            "kind": "builtin",
                            "id": "output",
                            "operator_id": "graph.output",
                            "operator_version": 1,
                            "config": {"public_name": "transcription"},
                            "position": {"x": 480.0, "y": 0.0},
                            "layout": None,
                            "input_plugs": [],
                            "artifact_type_bindings": [],
                        },
                    ],
                    "edges": [
                        {
                            "id": "edge-pass",
                            "enabled": True,
                            "from_node": "input",
                            "from_port": "value",
                            "to_node": "output",
                            "to_port": "value",
                            "to_plug": None,
                            "collection_mode": "direct",
                            "projection": None,
                            "conversion_path": [],
                            "route_offset": None,
                        }
                    ],
                    "origins": [],
                    "presentation": {
                        "cards": [],
                        "links": [],
                        "bindings": [],
                        "annotations": [],
                        "views": [],
                    },
                },
            },
        ]
    },
}


def test_ports_migration_keeps_a_pass_through_under_unresolved_names() -> None:
    project = deepcopy(LEGACY_CANVAS_CHECKPOINT_BEFORE_0015["document"])

    migrated = _migrate_ports_project(project)

    spelling = migrated["graphs"][1]["document"]
    assert spelling["nodes"] == []
    assert spelling["edges"] == []
    main = migrated["graphs"][0]["document"]
    # A pass-through has no ports, so both references name the removed nodes.
    assert main["edges"][0]["to_port"] == "original@input"
    assert (
        main["presentation"]["links"][0]["source_port_name"] == "transcription@output"
    )


def test_ports_migration_logs_unresolved_references(
    caplog: pytest.LogCaptureFixture,
) -> None:
    migration = _ports_migration()
    project = deepcopy(LEGACY_CANVAS_CHECKPOINT_BEFORE_0015["document"])

    with caplog.at_level(logging.WARNING, logger=migration.__name__):
        assert migration._upgrade_document(PORTS_PROJECT_ID, project)

    assert f"project {PORTS_PROJECT_ID} graph spelling: 2 reference(s)" in caplog.text


def test_ports_migration_keeps_a_published_and_used_output_unresolved() -> None:
    callee = _ports_graph(
        "callee",
        nodes=[
            _ports_node("lookup", "geonames.search"),
            _ports_node("render", "table.render"),
            _boundary_output("out", "candidates"),
        ],
        edges=[
            _ports_edge("e-pub", "lookup", "candidates", "out", "value"),
            _ports_edge("e-use", "lookup", "candidates", "render", "rows"),
        ],
    )
    main = _ports_graph(
        "main",
        nodes=[_call_node("call", "callee"), _ports_node("sink", "table.merge")],
        edges=[_ports_edge("e-out", "call", "candidates", "sink", "rows")],
    )

    migrated = _migrate_ports_project({"graphs": [main, callee]})

    # The producer port is still read inside, so it is not exposed.
    assert (
        migrated["graphs"][0]["document"]["edges"][0]["from_port"] == "candidates@out"
    )


def test_ports_migration_gives_the_call_node_a_plug_for_a_plug_consumer() -> None:
    callee = _ports_graph(
        "callee",
        nodes=[
            _boundary_input("in", "places"),
            _ports_node(
                "collect", "table.collect", plugs=[{"id": "plug-1", "port": "items"}]
            ),
        ],
        edges=[_ports_edge("e1", "in", "value", "collect", "items", to_plug="plug-1")],
    )
    main = _ports_graph(
        "main",
        nodes=[_ports_node("source", "scalar.text"), _call_node("call", "callee")],
        edges=[_ports_edge("e-in", "source", "value", "call", "places")],
    )

    migrated = _migrate_ports_project({"graphs": [main, callee]})

    main_doc = migrated["graphs"][0]["document"]
    call = next(node for node in main_doc["nodes"] if node["id"] == "call")
    assert call["input_plugs"] == [{"id": "plug-1", "port": "items"}]
    edge = main_doc["edges"][0]
    assert edge["to_port"] == "items"
    assert edge["to_plug"] == "plug-1"


def test_ports_migration_keeps_a_partly_fed_list_unresolved() -> None:
    callee = _ports_graph(
        "callee",
        nodes=[
            _boundary_input("in", "places"),
            _ports_node("feed", "scalar.text"),
            _ports_node(
                "collect",
                "table.collect",
                plugs=[
                    {"id": "plug-1", "port": "items"},
                    {"id": "plug-2", "port": "items"},
                ],
            ),
        ],
        edges=[
            _ports_edge("e1", "in", "value", "collect", "items", to_plug="plug-1"),
            _ports_edge("e2", "feed", "value", "collect", "items", to_plug="plug-2"),
        ],
    )
    main = _ports_graph(
        "main",
        nodes=[_ports_node("source", "scalar.text"), _call_node("call", "callee")],
        edges=[_ports_edge("e-in", "source", "value", "call", "places")],
    )

    migrated = _migrate_ports_project({"graphs": [main, callee]})

    # Another enabled edge still feeds the inner port, so it is not exposed.
    edge = migrated["graphs"][0]["document"]["edges"][0]
    assert edge["to_port"] == "places@in"
    assert edge["to_plug"] is None


def test_ports_migration_rewrites_live_tool_panes() -> None:
    callee = _ports_graph(
        "callee",
        nodes=[
            _ports_node("a", "table.load"),
            _ports_node("b", "table.merge"),
            _boundary_output("out-1", "first"),
            _boundary_output("out-2", "second"),
        ],
        edges=[
            _ports_edge("e1", "a", "x", "out-1", "value"),
            _ports_edge("e2", "b", "y", "out-2", "value"),
        ],
    )
    main = _ports_graph(
        "main",
        nodes=[_call_node("call", "callee")],
        presentation={
            "cards": [],
            "links": [],
            "bindings": [],
            "annotations": [],
            "views": [
                {
                    "id": "view-1",
                    "title": "View",
                    "root": {
                        "kind": "split",
                        "id": "s1",
                        "axis": "row",
                        "first": {"kind": "leaf", "pane_id": "p1"},
                        "second": {"kind": "leaf", "pane_id": "p2"},
                    },
                    "panes": [
                        {
                            "id": "p1",
                            "source": {
                                "kind": "live-tool",
                                "graph_id": "callee",
                                "output_port": "second",
                            },
                        },
                        {
                            "id": "p2",
                            "source": {"kind": "live-tool", "graph_id": "callee"},
                        },
                    ],
                }
            ],
        },
    )

    migrated = _migrate_ports_project({"graphs": [main, callee]})

    panes = migrated["graphs"][0]["document"]["presentation"]["views"][0]["panes"]
    assert panes[0]["source"]["output_port"] == "y"
    # An absent output_port becomes the first old output's derived name.
    assert panes[1]["source"]["output_port"] == "x"


def test_ports_migration_rewrites_card_links_and_agent_context() -> None:
    callee = _ports_graph(
        "callee",
        nodes=[
            _ports_node("a", "table.load"),
            _ports_node("b", "table.merge"),
            _boundary_output("out-1", "r1"),
            _boundary_output("out-2", "r2"),
        ],
        edges=[
            _ports_edge("e1", "a", "table", "out-1", "value"),
            _ports_edge("e2", "b", "table", "out-2", "value"),
        ],
    )
    main = _ports_graph(
        "main",
        nodes=[_call_node("call", "callee")],
        agents=[
            {
                "id": "agent-1",
                "name": "Archivist",
                "context": [
                    {
                        "id": "ctx-1",
                        "kind": "node_output",
                        "node_id": "call",
                        "port": "r1",
                    }
                ],
                "tools": [],
            }
        ],
        presentation={
            "cards": [{"id": "card-1", "position": {"x": 0, "y": 0}}],
            "links": [
                {
                    "id": "card-link-1",
                    "source_node_id": "call",
                    "source_port_name": "r2",
                    "target_card_id": "card-1",
                }
            ],
            "bindings": [],
            "annotations": [],
            "views": [],
        },
    )

    migrated = _migrate_ports_project({"graphs": [main, callee]})

    main_doc = migrated["graphs"][0]["document"]
    # Both producers share the port name, so both derived names are qualified.
    assert main_doc["agents"][0]["context"][0]["port"] == "table@a"
    assert main_doc["presentation"]["links"][0]["source_port_name"] == "table@b"


def test_ports_migration_drops_panes_addressing_boundary_nodes() -> None:
    callee = _ports_graph(
        "callee",
        nodes=[
            _boundary_input("in", "places"),
            _ports_node("collect", "table.collect"),
        ],
        edges=[_ports_edge("e1", "in", "value", "collect", "items")],
        refresh_generations={"in": 3, "collect": 1},
        presentation={
            "cards": [],
            "links": [],
            "bindings": [],
            "annotations": [
                {
                    "id": "annotation-frame",
                    "kind": "section",
                    "position": {"x": 0, "y": 0},
                    "layout": {"width": 100, "height": 100},
                    "member_ids": ["in", "collect"],
                }
            ],
            "views": [
                {
                    "id": "view-1",
                    "title": "View",
                    "root": {
                        "kind": "split",
                        "id": "split-1",
                        "axis": "row",
                        "first": {"kind": "leaf", "pane_id": "pane-boundary"},
                        "second": {
                            "kind": "split",
                            "id": "split-2",
                            "axis": "col",
                            "first": {"kind": "leaf", "pane_id": "pane-kept"},
                            "second": {"kind": "leaf", "pane_id": "pane-review"},
                        },
                    },
                    "panes": [
                        {
                            "id": "pane-boundary",
                            "source": {
                                "kind": "output",
                                "node_id": "in",
                                "port": "value",
                            },
                        },
                        {
                            "id": "pane-kept",
                            "source": {"kind": "node", "node_id": "collect"},
                        },
                        {
                            "id": "pane-review",
                            "source": {"kind": "review-slot", "role": "source"},
                        },
                    ],
                    "coordinator_kind": "sequence-review",
                    "coordinator_node_id": "in",
                    "coordinator_port": "value",
                }
            ],
        },
    )

    migrated = _migrate_ports_project({"graphs": [callee]})

    graph = migrated["graphs"][0]
    assert graph["refresh_generations"] == {"collect": 1}
    document = graph["document"]
    annotation = document["presentation"]["annotations"][0]
    assert annotation["member_ids"] == ["collect"]
    view = document["presentation"]["views"][0]
    # The pane addressing the removed node and the review slot are dropped,
    # the split collapses onto the surviving pane, and the coordinator resets.
    assert [pane["id"] for pane in view["panes"]] == ["pane-kept"]
    assert view["root"] == {"kind": "leaf", "pane_id": "pane-kept"}
    assert view["coordinator_kind"] == "none"
    assert view["coordinator_node_id"] is None
    assert view["coordinator_port"] is None


def test_ports_migration_composes_transport_through_a_boundary() -> None:
    callee = _ports_graph(
        "callee",
        nodes=[
            _boundary_input("in", "rows"),
            _ports_node("collect", "table.collect"),
            _ports_node("emit", "table.emit"),
            _boundary_output("out", "result"),
        ],
        edges=[
            _ports_edge(
                "e-in",
                "in",
                "value",
                "collect",
                "items",
                conversion_path=[{"id": "csv.to_table", "version": 1}],
            ),
            _ports_edge(
                "e-out",
                "emit",
                "result",
                "out",
                "value",
                projection={"path": ["rows"]},
                conversion_path=[{"id": "table.to_csv", "version": 1}],
            ),
        ],
    )
    main = _ports_graph(
        "main",
        nodes=[
            _ports_node("source", "scalar.text"),
            _call_node("call", "callee"),
            _ports_node("sink", "table.merge"),
        ],
        edges=[
            _ports_edge(
                "x-in",
                "source",
                "value",
                "call",
                "rows",
                collection_mode="map",
                conversion_path=[{"id": "text.to_csv", "version": 1}],
            ),
            _ports_edge(
                "x-out",
                "call",
                "result",
                "sink",
                "rows",
                conversion_path=[{"id": "csv.to_rows", "version": 1}],
            ),
        ],
    )

    migrated = _migrate_ports_project({"graphs": [main, callee]})

    edges = {edge["id"]: edge for edge in migrated["graphs"][0]["document"]["edges"]}
    x_in = edges["x-in"]
    assert x_in["to_port"] == "items"
    assert x_in["collection_mode"] == "map"
    assert x_in["conversion_path"] == [
        {"id": "text.to_csv", "version": 1},
        {"id": "csv.to_table", "version": 1},
    ]
    x_out = edges["x-out"]
    assert x_out["from_port"] == "result"
    # The inner edge's transport comes first on an outgoing caller edge.
    assert x_out["projection"] == {"path": ["rows"]}
    assert x_out["conversion_path"] == [
        {"id": "table.to_csv", "version": 1},
        {"id": "csv.to_rows", "version": 1},
    ]


def test_ports_migration_keeps_a_conflicting_projection_transport_unresolved() -> None:
    callee = _ports_graph(
        "callee",
        nodes=[_boundary_input("in", "rows"), _ports_node("collect", "table.collect")],
        edges=[
            _ports_edge(
                "e-in", "in", "value", "collect", "items", projection={"path": ["rows"]}
            )
        ],
    )
    main = _ports_graph(
        "main",
        nodes=[
            _ports_node("source", "scalar.text"),
            _call_node("call-edge", "callee"),
            _call_node("call-origin", "callee"),
        ],
        edges=[
            _ports_edge(
                "x-in",
                "source",
                "value",
                "call-edge",
                "rows",
                conversion_path=[{"id": "text.to_csv", "version": 1}],
            )
        ],
        origins=[_ports_origin("o-in", "call-origin", "rows")],
    )

    migrated = _migrate_ports_project({"graphs": [main, callee]})

    main_doc = migrated["graphs"][0]["document"]
    # A caller transport followed by an inner projection fits no single edge,
    # and an origin cannot carry a projection at all.
    edge = main_doc["edges"][0]
    assert edge["to_port"] == "rows@in"
    assert edge["conversion_path"] == [{"id": "text.to_csv", "version": 1}]
    assert main_doc["origins"][0]["to_port"] == "rows@in"


def test_ports_migration_rewrites_references_at_every_call_depth() -> None:
    inner = _ports_graph(
        "inner",
        nodes=[_boundary_input("in", "rows"), _ports_node("collect", "table.collect")],
        edges=[_ports_edge("e1", "in", "value", "collect", "items")],
    )
    middle = _ports_graph(
        "middle",
        nodes=[_ports_node("source", "scalar.text"), _call_node("c", "inner")],
        edges=[_ports_edge("e-m", "source", "value", "c", "rows")],
    )
    main = _ports_graph("main", nodes=[_call_node("m", "middle")])

    migrated = _migrate_ports_project({"graphs": [main, middle, inner]})

    assert migrated["graphs"][1]["document"]["edges"][0]["to_port"] == "items"


# What the migrated documents mean: the same reading a Run gives them (ADR 0040).

PORTS_NUMBER = ArtifactTypeKey(id="scalar.integer", schema_version=1)


def _fake_input(name: str, **options: Any) -> InputPortSpec:
    return InputPortSpec(name=name, accepts=PORTS_NUMBER, required=False, **options)


def _fake_output(name: str) -> OutputPortSpec:
    return OutputPortSpec(name=name, produces=PORTS_NUMBER)


PORTS_CATALOG = FakePorts(
    {
        "test.source": FakeOperator("Source", outputs=(_fake_output("result"),)),
        "test.step": FakeOperator(
            "Step",
            inputs=(_fake_input("rows"), _fake_input("extra")),
            outputs=(_fake_output("table"),),
        ),
        "test.collect": FakeOperator(
            "Collect",
            inputs=(_fake_input("items", variadic=True, instance_plugs=True),),
            outputs=(_fake_output("list"),),
        ),
        "gis.geonames.lookup": FakeOperator(
            "GeoNames",
            inputs=(_fake_input("name"), _fake_input("near")),
            outputs=(_fake_output("candidates"),),
        ),
    }
)


@dataclass(frozen=True)
class _PortsReading:
    """A migrated Project as a Run of one of its Graphs reads it."""

    canvas: MigratedCanvas
    expanded: ExpandedGraph
    root: str


def _expand_ports(migrated: dict[str, Any], graph_id: str) -> _PortsReading:
    canvas = canvas_of(migrated)
    expanded = canvas.expand(PORTS_PROJECT_ID, PORTS_CATALOG)
    return _PortsReading(canvas, expanded, graph_id)


def _values_at(
    reading: _PortsReading, graph_id: str, node_id: str, *call_path: str
) -> list[tuple[str, str]]:
    """What reaches one step as ``(port, source)``, lists in the order they are read.

    A source is the id of the step an edge reads, or of the origin held there.
    """
    canvas = reading.canvas
    key = canvas.instance(PORTS_PROJECT_ID, reading.root, call_path, node_id)
    assert key.node_id == canvas.new_id(graph_id, node_id)
    instance = reading.expanded.instances[key]
    plugs = [plug.id for plug in instance.node.input_plugs]
    values = [
        (
            connection.edge.to_port,
            connection.edge.to_plug,
            canvas.old_id(connection.source.node_id),
        )
        for connection in instance.connections
    ]
    values += [
        (origin.to_port, origin.to_plug, origin.id) for origin in instance.origins
    ]
    values.sort(key=lambda item: (item[0], plugs.index(item[1]) if item[1] else -1))
    return [(port, source) for port, _plug, source in values]


def _conversions(*ids: str) -> list[dict[str, Any]]:
    return [{"id": step, "version": 1} for step in ids]


def _ports_view(
    *sources: dict[str, Any], coordinator: tuple[str, str] | None = None
) -> dict[str, Any]:
    """A View with one pane per source, ``pane-0`` first."""
    panes = [
        {"id": f"pane-{index}", "source": source}
        for index, source in enumerate(sources)
    ]
    root: dict[str, Any] = {"kind": "leaf", "pane_id": "pane-0"}
    for index in range(1, len(panes)):
        root = {
            "kind": "split",
            "id": f"split-{index}",
            "axis": "row",
            "first": root,
            "second": {"kind": "leaf", "pane_id": f"pane-{index}"},
        }
    view: dict[str, Any] = {
        "id": "view-1",
        "title": "View",
        "root": root,
        "panes": panes,
    }
    if coordinator is not None:
        view["coordinator_kind"] = "sequence-review"
        view["coordinator_node_id"], view["coordinator_port"] = coordinator
    return view


def _ports_presentation(
    *,
    views: list[dict[str, Any]] | None = None,
    links: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    links = links or []
    return {
        "cards": [
            {"id": link["target_card_id"], "position": {"x": 0, "y": 0}}
            for link in links
        ],
        "links": links,
        "bindings": [],
        "annotations": [],
        "views": views or [],
    }


def _pane_sources(migrated: dict[str, Any], index: int = 0) -> list[dict[str, Any]]:
    document = migrated["graphs"][index]["document"]
    return [pane["source"] for pane in document["presentation"]["views"][0]["panes"]]


def _collect_graph(*, origins: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """A Graph that lists its ``first`` input before its ``second``."""
    return _ports_graph(
        "lib",
        nodes=[
            _boundary_input("in-1", "first", required=False),
            _boundary_input("in-2", "second", required=False),
            _ports_node(
                "collect",
                "test.collect",
                plugs=[{"id": "a", "port": "items"}, {"id": "b", "port": "items"}],
            ),
        ],
        edges=[
            _ports_edge("l1", "in-1", "value", "collect", "items", to_plug="a"),
            _ports_edge("l2", "in-2", "value", "collect", "items", to_plug="b"),
        ],
        origins=origins,
    )


def test_ports_migration_keeps_list_order_when_the_caller_stored_edges_reversed() -> (
    None
):
    main = _ports_graph(
        "main",
        nodes=[
            _ports_node("x", "test.source"),
            _ports_node("y", "test.source"),
            _call_node("k", "lib"),
        ],
        edges=[
            _ports_edge("e2", "y", "result", "k", "second"),
            _ports_edge("e1", "x", "result", "k", "first"),
        ],
    )

    migrated = _migrate_ports_project({"graphs": [main, _collect_graph()]})

    expanded = _expand_ports(migrated, "main")
    assert _values_at(expanded, "lib", "collect", "k") == [
        ("items", "x"),
        ("items", "y"),
    ]


def test_ports_migration_keeps_list_order_when_an_origin_comes_before_an_edge() -> None:
    main = _ports_graph(
        "main",
        nodes=[_ports_node("y", "test.source"), _call_node("k", "lib")],
        edges=[_ports_edge("e2", "y", "result", "k", "second")],
        origins=[_ports_origin("held-x", "k", "first")],
    )

    migrated = _migrate_ports_project({"graphs": [main, _collect_graph()]})

    expanded = _expand_ports(migrated, "main")
    assert _values_at(expanded, "lib", "collect", "k") == [
        ("items", "held-x"),
        ("items", "y"),
    ]


def test_ports_migration_puts_a_default_in_its_place_in_the_callers_list() -> None:
    main = _ports_graph(
        "main",
        nodes=[_ports_node("y", "test.source"), _call_node("k", "lib")],
        edges=[_ports_edge("e2", "y", "result", "k", "second")],
    )
    lib = _collect_graph(origins=[_ports_origin("default", "in-1", "value")])

    migrated = _migrate_ports_project({"graphs": [main, lib]})

    expanded = _expand_ports(migrated, "main")
    assert _values_at(expanded, "lib", "collect", "k") == [
        ("items", "default"),
        ("items", "y"),
    ]


def _step_graph(
    graph_id: str = "lib",
    *,
    origins: list[dict[str, Any]] | None = None,
    **transport: Any,
) -> dict[str, Any]:
    """A Graph whose ``p`` input feeds ``step.rows`` and ``res`` publishes its table."""
    return _ports_graph(
        graph_id,
        nodes=[
            _boundary_input("in", "p", required=False),
            _ports_node("step", "test.step"),
            _boundary_output("out", "res"),
        ],
        edges=[
            _ports_edge("l-in", "in", "value", "step", "rows", **transport),
            _ports_edge("l-out", "step", "table", "out", "value"),
        ],
        origins=origins,
    )


def _feeding_and_open_callers() -> dict[str, Any]:
    """``k1`` feeds ``p`` and ``k2`` leaves it to the default."""
    return _ports_graph(
        "main",
        nodes=[
            _ports_node("x", "test.source"),
            _call_node("k1", "lib"),
            _call_node("k2", "lib"),
        ],
        edges=[_ports_edge("e1", "x", "result", "k1", "p")],
    )


def test_ports_migration_gives_a_default_only_to_callers_that_leave_it_open() -> None:
    default = _ports_origin("default", "in", "value")
    default["source_card_ids"] = ["card-of-lib"]
    lib = _step_graph(
        origins=[default],
        conversion_path=_conversions("to-table"),
        collection_mode="map",
    )

    migrated = _migrate_ports_project({"graphs": [_feeding_and_open_callers(), lib]})

    expanded = _expand_ports(migrated, "main")
    assert _values_at(expanded, "lib", "step", "k1") == [("rows", "x")]
    assert _values_at(expanded, "lib", "step", "k2") == [("rows", "default")]
    # The boundary's own edge is gone, so the held copy carries what it did.
    held = migrated["graphs"][0]["document"]["origins"][0]
    assert held["value"] == PORTS_ARTIFACT_REF
    assert held["conversion_path"] == _conversions("to-table")
    assert held["collection_mode"] == "map"
    # The card is on the callee's canvas, so it owns nothing here.
    assert held["source_card_ids"] == [None]


def test_ports_migration_keeps_a_standalone_default_with_its_transport() -> None:
    default = _ports_origin("default", "in", "value")
    default["conversion_path"] = _conversions("to-csv")
    lib = _step_graph(
        origins=[default],
        conversion_path=_conversions("to-table"),
        collection_mode="map",
    )

    migrated = _migrate_ports_project({"graphs": [lib]})

    expanded = _expand_ports(migrated, "lib")
    assert _values_at(expanded, "lib", "step") == [("rows", "default")]
    held = migrated["graphs"][0]["document"]["origins"][0]
    assert held["conversion_path"] == _conversions("to-csv", "to-table")
    assert held["collection_mode"] == "map"


@pytest.mark.parametrize(
    "transport",
    [
        {"projection": {"path": ["rows"]}},
        {"conversion_path": _conversions(*(f"c{index}" for index in range(8)))},
    ],
    ids=["projection", "too-many-conversions"],
)
def test_ports_migration_logs_a_standalone_default_it_cannot_place(
    transport: dict[str, Any], caplog: pytest.LogCaptureFixture
) -> None:
    default = _ports_origin("default", "in", "value")
    default["conversion_path"] = _conversions("to-csv")
    lib = _step_graph(origins=[default], **transport)

    with caplog.at_level(logging.WARNING):
        migrated = _migrate_ports_project({"graphs": [lib]})

    assert migrated["graphs"][0]["document"]["origins"] == []
    artifact_id = PORTS_ARTIFACT_REF["artifact_id"]
    assert f"held value default (artifact {artifact_id}) on input p" in caplog.text


def test_ports_migration_keeps_an_unplaceable_default_visible_at_the_call(
    caplog: pytest.LogCaptureFixture,
) -> None:
    lib = _step_graph(
        origins=[_ports_origin("default", "in", "value")],
        projection={"path": ["rows"]},
    )

    with caplog.at_level(logging.WARNING):
        migrated = _migrate_ports_project(
            {"graphs": [_feeding_and_open_callers(), lib]}
        )

    # An origin has no projection. The edge into k1 does, and still works.
    expanded = _expand_ports(migrated, "main")
    assert _values_at(expanded, "lib", "step", "k1") == [("rows", "x")]
    held = migrated["graphs"][0]["document"]["origins"][0]
    assert (held["to_node"], held["to_port"]) == ("k2", "p@in")
    assert held["value"] == PORTS_ARTIFACT_REF
    assert "held value default" in caplog.text


def test_ports_migration_logs_a_default_every_caller_overrides(
    caplog: pytest.LogCaptureFixture,
) -> None:
    main = _ports_graph(
        "main",
        nodes=[_ports_node("x", "test.source"), _call_node("k", "lib")],
        edges=[_ports_edge("e1", "x", "result", "k", "p")],
    )
    lib = _step_graph(origins=[_ports_origin("default", "in", "value")])

    with caplog.at_level(logging.WARNING):
        migrated = _migrate_ports_project({"graphs": [main, lib]})

    assert _values_at(_expand_ports(migrated, "main"), "lib", "step", "k") == [
        ("rows", "x")
    ]
    assert "graph lib: held value default" in caplog.text


def test_ports_migration_unresolves_a_conversion_path_over_the_stored_limit(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caller_path = _conversions(*(f"caller-{index}" for index in range(5)))
    main = _ports_graph(
        "main",
        nodes=[
            _ports_node("x", "test.source"),
            _call_node("k", "lib"),
            _ports_node("sink", "test.step"),
        ],
        edges=[
            _ports_edge("e-in", "x", "result", "k", "p", conversion_path=caller_path),
            _ports_edge("e-out", "k", "res", "sink", "rows"),
        ],
    )
    lib = _step_graph(
        conversion_path=_conversions(*(f"inner-{index}" for index in range(5)))
    )

    with caplog.at_level(logging.WARNING):
        migrated = _migrate_ports_project({"graphs": [main, lib]})

    edges = {edge["id"]: edge for edge in migrated["graphs"][0]["document"]["edges"]}
    assert edges["e-in"]["to_port"] == "p@in"
    assert edges["e-in"]["conversion_path"] == caller_path
    assert edges["e-out"]["from_port"] == "table"
    assert "graph lib: 1 reference(s)" in caplog.text


def test_ports_migration_keeps_an_agent_port_within_its_shorter_limit(
    caplog: pytest.LogCaptureFixture,
) -> None:
    long_id = "n" * 150
    lib = _ports_graph(
        "lib",
        nodes=[
            _ports_node(long_id, "test.step"),
            _ports_node("other", "test.step"),
            _boundary_output("o" * 150, "res"),
            _boundary_output("out-2", "res_2"),
        ],
        edges=[
            _ports_edge("l1", long_id, "table", "o" * 150, "value"),
            _ports_edge("l2", "other", "table", "out-2", "value"),
        ],
    )
    context = [
        {"id": f"ctx-{port}", "kind": "node_output", "node_id": "k", "port": port}
        for port in ("res", "res_2")
    ]
    main = _ports_graph(
        "main",
        nodes=[_call_node("k", "lib"), _ports_node("sink", "test.step")],
        edges=[_ports_edge("e1", "k", "res", "sink", "rows")],
        agents=[{"id": "agent-1", "name": "Reader", "context": context, "tools": []}],
    )

    with caplog.at_level(logging.WARNING):
        migrated = _migrate_ports_project({"graphs": [main, lib]})

    document = migrated["graphs"][0]["document"]
    lost, kept = (link["port"] for link in document["agents"][0]["context"])
    assert kept == "table@other"
    assert len(lost) <= 128
    assert lost.startswith("res@")
    # An edge holds the longer name, so the same output still resolves there.
    assert document["edges"][0]["from_port"] == f"table@{long_id}"
    assert "graph lib: 1 reference(s)" in caplog.text


def test_ports_migration_shortens_an_unresolved_name_over_the_stored_limit() -> None:
    long_id = "b" * 255
    lib = _ports_graph(
        "lib",
        nodes=[_boundary_input(long_id, "p"), _boundary_output("out", "res")],
        edges=[_ports_edge("l1", long_id, "value", "out", "value")],
    )
    main = _ports_graph(
        "main",
        nodes=[_ports_node("x", "test.source"), _call_node("k", "lib")],
        edges=[_ports_edge("e1", "x", "result", "k", "p")],
    )

    first = _migrate_ports_project({"graphs": [main, lib]})
    second = _migrate_ports_project({"graphs": [main, lib]})

    port = first["graphs"][0]["document"]["edges"][0]["to_port"]
    assert port.startswith("p@")
    assert len(port) <= 255
    assert second == first


def test_ports_migration_unresolves_a_derived_name_too_long_to_expose() -> None:
    long_id = "n" * 252
    lib = _ports_graph(
        "lib",
        nodes=[
            _boundary_input("in", "p"),
            _ports_node(long_id, "test.step"),
            _ports_node("short", "test.step"),
        ],
        edges=[
            _ports_edge("l1", "in", "value", long_id, "rows"),
            _ports_edge("l2", "in", "value", "short", "rows"),
        ],
    )
    main = _ports_graph(
        "main",
        nodes=[_ports_node("x", "test.source"), _call_node("k", "lib")],
        edges=[_ports_edge("e1", "x", "result", "k", "p")],
    )

    migrated = _migrate_ports_project({"graphs": [main, lib]})

    assert migrated["graphs"][0]["document"]["edges"][0]["to_port"] == "p@in"


def test_ports_migration_keeps_ids_of_copies_within_the_stored_limit() -> None:
    lib = _ports_graph(
        "lib",
        nodes=[
            _boundary_input("in", "p"),
            _ports_node("one", "test.step"),
            _ports_node("two", "test.step"),
        ],
        edges=[
            _ports_edge("l1", "in", "value", "one", "rows"),
            _ports_edge("l2", "in", "value", "two", "rows"),
        ],
    )
    main = _ports_graph(
        "main",
        nodes=[_ports_node("x", "test.source"), _call_node("k", "lib")],
        edges=[_ports_edge("e" * 255, "x", "result", "k", "p")],
    )

    migrated = _migrate_ports_project({"graphs": [main, lib]})

    edge_ids = [edge["id"] for edge in migrated["graphs"][0]["document"]["edges"]]
    assert edge_ids == ["e" * 255, "e" * 253 + "#2"]


def test_ports_migration_survives_an_edge_and_an_origin_meeting_at_one_input() -> None:
    lib = _ports_graph(
        "lib",
        nodes=[
            _boundary_input("in-1", "p"),
            _boundary_input("in-2", "q"),
            _ports_node("step", "test.step"),
        ],
        edges=[
            _ports_edge("l1", "in-1", "value", "step", "rows"),
            _ports_edge("l2", "in-2", "value", "step", "rows"),
        ],
    )
    main = _ports_graph(
        "main",
        nodes=[_ports_node("x", "test.source"), _call_node("k", "lib")],
        edges=[_ports_edge("e1", "x", "result", "k", "p")],
        origins=[_ports_origin("held", "k", "q")],
    )

    migrated = _migrate_ports_project({"graphs": [main, lib]})

    # The document refuses an origin on an input an edge already satisfies.
    document = migrated["graphs"][0]["document"]
    assert document["edges"][0]["to_port"] == "rows"
    assert document["origins"][0]["to_port"] == "q@in-2"


def _nested_project(graph_order: tuple[str, ...]) -> dict[str, Any]:
    """``a`` calls ``b``, whose boundaries are all wired to a call of ``lib``."""
    lib = _collect_graph()
    lib["document"]["nodes"].append(_boundary_output("lib-out", "listed"))
    lib["document"]["edges"].append(
        _ports_edge(
            "l3",
            "collect",
            "list",
            "lib-out",
            "value",
            conversion_path=_conversions("lib-out"),
        )
    )
    lib["document"]["edges"][0]["conversion_path"] = _conversions("lib-in")
    b = _ports_graph(
        "b",
        nodes=[
            _boundary_input("bi-2", "beta", required=False),
            _boundary_input("bi-1", "alpha", required=False),
            _call_node("c", "lib"),
            _boundary_output("bo", "res"),
        ],
        edges=[
            _ports_edge("b2", "bi-2", "value", "c", "second"),
            _ports_edge(
                "b1",
                "bi-1",
                "value",
                "c",
                "first",
                conversion_path=_conversions("b-in"),
            ),
            _ports_edge(
                "b3",
                "c",
                "listed",
                "bo",
                "value",
                conversion_path=_conversions("b-out"),
            ),
        ],
    )
    a = _ports_graph(
        "a",
        nodes=[
            _ports_node("x", "test.source"),
            _ports_node("y", "test.source"),
            _call_node("m", "b"),
            _ports_node("sink", "test.step"),
        ],
        edges=[
            _ports_edge("a2", "y", "result", "m", "beta"),
            _ports_edge(
                "a1", "x", "result", "m", "alpha", conversion_path=_conversions("a-in")
            ),
            _ports_edge("a3", "m", "res", "sink", "rows"),
        ],
    )
    graphs = {"a": a, "b": b, "lib": lib}
    return {"graphs": [graphs[graph_id] for graph_id in graph_order]}


@pytest.mark.parametrize("order", [("a", "b", "lib"), ("lib", "b", "a")])
def test_ports_migration_resolves_boundaries_wired_to_a_call(
    order: tuple[str, ...], caplog: pytest.LogCaptureFixture
) -> None:
    with caplog.at_level(logging.WARNING):
        migrated = _migrate_ports_project(_nested_project(order))

    expanded = _expand_ports(migrated, "a")
    assert _values_at(expanded, "lib", "collect", "m", "c") == [
        ("items", "x"),
        ("items", "y"),
    ]
    assert _values_at(expanded, "a", "sink") == [("rows", "collect")]
    assert expanded.expanded.broken == ()
    assert caplog.text == ""
    a = migrated["graphs"][order.index("a")]["document"]
    paths = {edge["id"]: edge["conversion_path"] for edge in a["edges"]}
    assert paths == {
        "a1": _conversions("a-in", "b-in", "lib-in"),
        "a2": [],
        "a3": _conversions("lib-out", "b-out"),
    }


def test_ports_migration_passes_a_nested_default_up_to_the_outer_call() -> None:
    lib = _step_graph()
    b = _ports_graph(
        "b",
        nodes=[_boundary_input("bi", "q", required=False), _call_node("c", "lib")],
        edges=[_ports_edge("b1", "bi", "value", "c", "p")],
        origins=[_ports_origin("default", "bi", "value")],
    )
    a = _ports_graph(
        "a",
        nodes=[
            _ports_node("x", "test.source"),
            _call_node("m1", "b"),
            _call_node("m2", "b"),
        ],
        edges=[_ports_edge("a1", "x", "result", "m1", "q")],
    )

    migrated = _migrate_ports_project({"graphs": [a, b, lib]})

    expanded = _expand_ports(migrated, "a")
    assert _values_at(expanded, "lib", "step", "m1", "c") == [("rows", "x")]
    assert _values_at(expanded, "lib", "step", "m2", "c") == [("rows", "default")]


def test_ports_migration_gives_a_callees_default_to_a_call_inside_a_template() -> None:
    lib = _step_graph(origins=[_ports_origin("default", "in", "value")])
    b = _ports_graph(
        "b",
        nodes=[_call_node("c", "lib"), _boundary_output("bo", "res")],
        edges=[_ports_edge("b1", "c", "res", "bo", "value")],
    )
    a = _ports_graph("a", nodes=[_call_node("m", "b")])

    migrated = _migrate_ports_project({"graphs": [a, b, lib]})

    expanded = _expand_ports(migrated, "a")
    assert _values_at(expanded, "lib", "step", "m", "c") == [("rows", "default")]


def test_ports_migration_ends_on_graphs_that_call_each_other() -> None:
    project = {
        "graphs": [
            _ports_graph(
                graph_id,
                nodes=[_boundary_input("in", "p"), _call_node("c", callee)],
                edges=[_ports_edge("e", "in", "value", "c", "p")],
            )
            for graph_id, callee in (("a", "b"), ("b", "a"))
        ]
    }

    changed = _ports_migration()._upgrade_document(PORTS_PROJECT_ID, project)

    # No valid document holds a cycle; the migration still has to come back.
    assert changed
    assert [len(graph["document"]["nodes"]) for graph in project["graphs"]] == [1, 1]


def test_ports_migration_rewrites_every_view_reference_to_a_call_node() -> None:
    lib = _ports_graph(
        "lib",
        nodes=[
            _ports_node("step", "test.step"),
            _ports_node("collect", "test.collect"),
            _boundary_output("out-1", "res"),
            _boundary_output("out-2", "all"),
        ],
        edges=[
            _ports_edge("l1", "step", "table", "out-1", "value"),
            _ports_edge("l2", "collect", "list", "out-2", "value"),
        ],
    )
    view = _ports_view(
        {"kind": "output", "node_id": "k", "port": "res"},
        {"kind": "live-tool", "node_id": "k", "output_port": "all"},
        {"kind": "live-tool", "node_id": "k"},
        {"kind": "live-tool", "graph_id": "main", "node_id": "k", "output_port": "all"},
        {"kind": "output", "node_id": "step", "port": "res"},
        coordinator=("k", "all"),
    )
    main = _ports_graph(
        "main",
        nodes=[_call_node("k", "lib"), _ports_node("step", "test.step")],
        presentation=_ports_presentation(views=[view]),
    )

    migrated = _migrate_ports_project({"graphs": [main, lib]})

    sources = _pane_sources(migrated)
    assert sources[0]["port"] == "table"
    assert [source["output_port"] for source in sources[1:4]] == [
        "list",
        "table",
        "list",
    ]
    # A step that is no call keeps the port it names.
    assert sources[4]["port"] == "res"
    migrated_view = migrated["graphs"][0]["document"]["presentation"]["views"][0]
    assert migrated_view["coordinator_port"] == "list"


def test_ports_migration_unresolves_view_references_to_an_output_read_inside(
    caplog: pytest.LogCaptureFixture,
) -> None:
    lib = _step_graph()
    lib["document"]["nodes"].append(_ports_node("reader", "test.step"))
    lib["document"]["edges"].append(
        _ports_edge("l-use", "step", "table", "reader", "rows")
    )
    view = _ports_view(
        {"kind": "output", "node_id": "k", "port": "res"},
        {"kind": "live-tool", "node_id": "k"},
        coordinator=("k", "res"),
    )
    main = _ports_graph(
        "main",
        nodes=[_call_node("k", "lib")],
        presentation=_ports_presentation(views=[view]),
    )

    with caplog.at_level(logging.WARNING):
        migrated = _migrate_ports_project({"graphs": [main, lib]})

    sources = _pane_sources(migrated)
    assert sources[0]["port"] == "res@out"
    assert sources[1]["output_port"] == "res@out"
    migrated_view = migrated["graphs"][0]["document"]["presentation"]["views"][0]
    assert migrated_view["coordinator_port"] == "res@out"
    assert "graph lib: 3 reference(s)" in caplog.text


def test_ports_migration_unresolves_a_pane_on_an_output_the_boundary_converted() -> (
    None
):
    lib = _step_graph()
    lib["document"]["edges"][1]["conversion_path"] = _conversions("to-text")
    main = _ports_graph(
        "main",
        nodes=[_call_node("k", "lib"), _ports_node("sink", "test.step")],
        edges=[_ports_edge("e1", "k", "res", "sink", "rows")],
        presentation=_ports_presentation(
            views=[_ports_view({"kind": "output", "node_id": "k", "port": "res"})]
        ),
    )

    migrated = _migrate_ports_project({"graphs": [main, lib]})

    # The edge carries the conversion. A pane cannot, and would show another value.
    edge = migrated["graphs"][0]["document"]["edges"][0]
    assert edge["from_port"] == "table"
    assert edge["conversion_path"] == _conversions("to-text")
    assert _pane_sources(migrated)[0]["port"] == "res@out"


def _config_project(*, feed: bool) -> dict[str, Any]:
    lib = _ports_graph(
        "lib",
        nodes=[_boundary_input("in", "limit"), _ports_node("step", "test.step")],
        edges=[_ports_edge("l1", "in", "value", "step", "config.limit")],
        origins=[] if feed else [_ports_origin("default", "in", "value")],
    )
    main = _ports_graph(
        "main",
        nodes=[_ports_node("x", "test.source"), _call_node("k", "lib")],
        edges=[_ports_edge("e1", "x", "result", "k", "limit")] if feed else [],
    )
    return {"graphs": [main, lib]}


def test_ports_migration_unresolves_an_input_that_set_a_config_field(
    caplog: pytest.LogCaptureFixture,
) -> None:
    project = _config_project(feed=True)

    with caplog.at_level(logging.WARNING):
        migrated = _migrate_ports_project(project)

    assert migrated["graphs"][0]["document"]["edges"][0]["to_port"] == "limit@in"
    assert "graph lib: 1 reference(s)" in caplog.text


def test_ports_migration_keeps_a_default_for_a_config_field_inside() -> None:
    migrated = _migrate_ports_project(_config_project(feed=False))

    # No call can reach a setting, so the value stays where it was read.
    expanded = _expand_ports(migrated, "main")
    assert _values_at(expanded, "lib", "step", "k") == [("config.limit", "default")]


def test_ports_migration_rewrites_disabled_caller_edges() -> None:
    lib = _step_graph()
    lib["document"]["nodes"] += [
        _boundary_input("in-2", "through"),
        _boundary_output("out-2", "passed"),
    ]
    lib["document"]["edges"].append(
        _ports_edge("l-pass", "in-2", "value", "out-2", "value")
    )
    main = _ports_graph(
        "main",
        nodes=[
            _ports_node("x", "test.source"),
            _call_node("k", "lib"),
            _ports_node("sink", "test.step"),
        ],
        edges=[
            _ports_edge("e-in", "x", "result", "k", "p", enabled=False),
            _ports_edge("e-out", "k", "res", "sink", "rows", enabled=False),
            _ports_edge("e-lost", "x", "result", "k", "through", enabled=False),
        ],
    )

    migrated = _migrate_ports_project({"graphs": [main, lib]})

    edges = {edge["id"]: edge for edge in migrated["graphs"][0]["document"]["edges"]}
    assert not any(edge["enabled"] for edge in edges.values())
    assert edges["e-in"]["to_port"] == "rows"
    assert edges["e-out"]["from_port"] == "table"
    assert edges["e-lost"]["to_port"] == "through@in-2"

    # Enabling them again reads what they read before.
    for edge_id in ("e-in", "e-out"):
        edges[edge_id]["enabled"] = True
    expanded = _expand_ports(migrated, "main")
    assert _values_at(expanded, "lib", "step", "k") == [("rows", "x")]
    assert _values_at(expanded, "main", "sink") == [("rows", "step")]


def test_ports_migration_adds_no_list_slot_for_a_disabled_second_feed() -> None:
    main = _ports_graph(
        "main",
        nodes=[
            _ports_node("x", "test.source"),
            _ports_node("y", "test.source"),
            _call_node("k", "lib"),
        ],
        edges=[
            _ports_edge("e-off", "y", "result", "k", "first", enabled=False),
            _ports_edge("e-on", "x", "result", "k", "first"),
        ],
    )

    migrated = _migrate_ports_project({"graphs": [main, _collect_graph()]})

    # A list slot nothing feeds blocks the Run on some steps.
    document = migrated["graphs"][0]["document"]
    call = next(node for node in document["nodes"] if node["id"] == "k")
    assert call["input_plugs"] == [{"id": "a", "port": "items"}]
    assert [edge["to_plug"] for edge in document["edges"]] == [None, "a"]


def test_ports_migration_never_binds_a_name_the_graph_did_not_have() -> None:
    main = _ports_graph(
        "main",
        nodes=[
            _ports_node("x", "test.source"),
            _call_node("k", "lib"),
            _ports_node("sink", "test.step"),
        ],
        edges=[
            _ports_edge("e-in", "x", "result", "k", "rows"),
            _ports_edge("e-out", "k", "table", "sink", "rows"),
        ],
    )

    migrated = _migrate_ports_project({"graphs": [main, _step_graph()]})

    # Both edges were dead: ``rows`` and ``table`` were never public names.
    edges = migrated["graphs"][0]["document"]["edges"]
    assert (edges[0]["to_port"], edges[1]["from_port"]) == ("rows@", "table@")
    expanded = _expand_ports(migrated, "main")
    assert _values_at(expanded, "lib", "step", "k") == []
    assert _values_at(expanded, "main", "sink") == []


@pytest.mark.parametrize(
    ("inner", "stored", "port", "projection"),
    [
        ({"projection": {"path": ["name"]}}, None, "table", {"path": ["name"]}),
        ({}, {"path": ["name"]}, "table", {"path": ["name"]}),
        (
            {"projection": {"path": ["name"]}},
            {"path": ["first"]},
            "res@out",
            {"path": ["first"]},
        ),
        ({"conversion_path": _conversions("to-text")}, None, "res@out", None),
        ({"collection_mode": "map"}, None, "res@out", None),
    ],
    ids=["inner", "link", "both", "conversion", "map"],
)
def test_ports_migration_keeps_what_a_card_link_showed(
    inner: dict[str, Any],
    stored: dict[str, Any] | None,
    port: str,
    projection: dict[str, Any] | None,
) -> None:
    lib = _step_graph()
    lib["document"]["edges"][1].update(inner)
    link = {
        "id": "card-link-1",
        "source_node_id": "k",
        "source_port_name": "res",
        "target_card_id": "card-1",
        "projection": stored,
    }
    main = _ports_graph(
        "main",
        nodes=[_call_node("k", "lib")],
        presentation=_ports_presentation(links=[link]),
    )

    migrated = _migrate_ports_project({"graphs": [main, lib]})

    migrated_link = migrated["graphs"][0]["document"]["presentation"]["links"][0]
    assert migrated_link["source_port_name"] == port
    assert migrated_link["projection"] == projection


def _place_lookup(*, with_near: bool) -> dict[str, Any]:
    """The Graph the Web generated for a GeoNames lookup, with or without a point."""
    nodes = [
        _boundary_input("input-name", "name", required=True),
        _ports_node("geonames-lookup", "gis.geonames.lookup"),
        _boundary_output("output-candidates", "candidates"),
    ]
    edges = [
        _ports_edge("edge-name", "input-name", "value", "geonames-lookup", "name"),
        _ports_edge(
            "edge-candidates",
            "geonames-lookup",
            "candidates",
            "output-candidates",
            "value",
        ),
    ]
    if with_near:
        nodes.append(_boundary_input("input-near", "near", required=False))
        edges.append(
            _ports_edge("edge-near", "input-near", "value", "geonames-lookup", "near")
        )
    return _ports_graph("lookup", nodes=nodes, edges=edges)


@pytest.mark.parametrize(
    ("with_near", "columns", "ignored"),
    [
        (False, {}, True),
        (True, {}, False),
        (False, {"query_lon_column": "lon", "query_lat_column": "lat"}, False),
    ],
    ids=["name-only", "with-near", "chosen-columns"],
)
def test_ports_migration_keeps_a_name_only_lookup_pane_name_only(
    with_near: bool, columns: dict[str, str], ignored: bool
) -> None:
    source = {"kind": "live-tool", "graph_id": "lookup", **columns}
    main = _ports_graph(
        "main", presentation=_ports_presentation(views=[_ports_view(source)])
    )

    migrated = _migrate_ports_project(
        {"graphs": [main, _place_lookup(with_near=with_near)]}
    )

    pane = _pane_sources(migrated)[0]
    assert pane["output_port"] == "candidates"
    assert pane.get("query_ignore_coordinates", False) is ignored


def test_ports_migration_keeps_a_wrapped_name_only_lookup_name_only() -> None:
    wrapper = _ports_graph(
        "wrapper",
        nodes=[
            _boundary_input("in", "place"),
            _call_node("c", "lookup"),
            _boundary_output("out", "found"),
        ],
        edges=[
            _ports_edge("w1", "in", "value", "c", "name"),
            _ports_edge("w2", "c", "candidates", "out", "value"),
        ],
    )
    main = _ports_graph(
        "main",
        presentation=_ports_presentation(
            views=[_ports_view({"kind": "live-tool", "graph_id": "wrapper"})]
        ),
    )

    migrated = _migrate_ports_project(
        {"graphs": [main, wrapper, _place_lookup(with_near=False)]}
    )

    pane = _pane_sources(migrated)[0]
    assert pane["output_port"] == "candidates"
    assert pane["query_ignore_coordinates"] is True


def test_ports_migration_leaves_projects_without_boundary_nodes_untouched() -> None:
    migration = _ports_migration()
    projects = [
        {
            "graphs": [
                _ports_graph(
                    "main",
                    nodes=[
                        _ports_node("a", "scalar.text"),
                        _ports_node("b", "table.merge"),
                    ],
                )
            ]
        },
        {
            "graphs": [
                _ports_graph("main", nodes=[_call_node("c", "other")]),
                _ports_graph("other", nodes=[_ports_node("a", "scalar.text")]),
            ]
        },
    ]
    for project in projects:
        migrated = deepcopy(project)
        assert not migration._upgrade_document(PORTS_PROJECT_ID, migrated)
        assert migrated == project


PORTS_MALFORMED_PROJECTS: list[object] = [
    None,
    [],
    "text",
    1,
    {},
    {"graphs": None},
    {"graphs": {}},
    {"graphs": [None, "text", {}]},
    {"graphs": [{"id": "main", "document": None}]},
    {"graphs": [{"id": "main", "document": []}]},
    {
        "graphs": [
            {"id": "main", "document": {"nodes": None, "edges": {}, "origins": "text"}}
        ]
    },
    {"graphs": [{"id": "main", "document": {"nodes": [None, "text", {}]}}]},
    {
        "graphs": [
            {
                "id": "main",
                "document": {
                    "nodes": [{"id": "a", "operator_id": "scalar.text"}],
                    "edges": [None, {"from_node": "a"}],
                },
            }
        ]
    },
    {
        "graphs": [
            {"id": "main", "document": {"presentation": {"views": "text", "links": {}}}}
        ]
    },
    {
        "graphs": [
            {
                "id": "main",
                "document": {
                    "presentation": {
                        "views": [{"panes": None}, {"panes": [None, {"source": None}]}]
                    }
                },
            }
        ]
    },
    {
        "graphs": [
            {"id": "main", "document": {"agents": [{"context": None, "tools": {}}]}}
        ]
    },
]


@pytest.mark.parametrize("project", PORTS_MALFORMED_PROJECTS)
def test_ports_migration_leaves_malformed_shapes_alone(project: object) -> None:
    migration = _ports_migration()
    migrated = deepcopy(project)

    assert not migration._upgrade_document(PORTS_PROJECT_ID, migrated)
    assert migrated == project


PORTS_MALFORMED_BOUNDARY_PROJECTS: list[object] = [
    {"graphs": [{"id": "g", "document": {"nodes": [{"operator_id": "graph.input"}]}}]},
    {
        "graphs": [
            {
                "id": "g",
                "document": {
                    "nodes": [
                        {"id": "in", "operator_id": "graph.input", "config": None}
                    ]
                },
            }
        ]
    },
    {
        "graphs": [
            {
                "id": "g",
                "document": {
                    "nodes": [
                        {
                            "id": "in",
                            "operator_id": "graph.input",
                            "config": {"public_name": 1},
                        }
                    ],
                    "edges": "text",
                },
            }
        ]
    },
    {
        "graphs": [
            {
                "id": "g",
                "document": {
                    "nodes": [
                        {
                            "id": "in",
                            "operator_id": "graph.input",
                            "config": {"public_name": "p"},
                        }
                    ],
                    "edges": [
                        {
                            "from_node": "in",
                            "from_port": "value",
                            "to_node": "gone",
                            "to_port": "x",
                        },
                        None,
                    ],
                    "origins": [{"id": "o", "to_node": "in", "to_port": "value"}],
                },
            }
        ]
    },
    {
        "graphs": [
            {
                "id": "g",
                "refresh_generations": None,
                "document": {
                    "nodes": [
                        {
                            "id": "in",
                            "operator_id": "graph.input",
                            "config": {"public_name": "p"},
                        },
                        {
                            "id": "out",
                            "operator_id": "graph.output",
                            "config": {"public_name": "q"},
                        },
                    ],
                    "edges": [
                        {
                            "enabled": True,
                            "from_node": "in",
                            "from_port": "value",
                            "to_node": "out",
                            "to_port": "value",
                        }
                    ],
                    "presentation": {
                        "views": [
                            {
                                "panes": [
                                    {
                                        "id": "p1",
                                        "source": {"kind": "output", "node_id": "in"},
                                    }
                                ],
                                "root": None,
                            }
                        ]
                    },
                },
            }
        ]
    },
    # Unhashable stored values (lists used as ids) must not raise on membership
    # tests; the shapes are left alone instead.
    {
        "graphs": [
            {
                "id": "g",
                "document": {
                    "nodes": [
                        {
                            "id": "in",
                            "operator_id": "graph.input",
                            "config": {"public_name": "p"},
                        },
                        {"id": "weird", "operator_id": ["list"]},
                    ],
                    "edges": [
                        {
                            "from_node": "in",
                            "from_port": "value",
                            "to_node": ["list"],
                            "to_port": "x",
                        }
                    ],
                    "presentation": {
                        "annotations": [
                            {
                                "id": "annotation-a",
                                "kind": "section",
                                "member_ids": [["list"], "in"],
                            }
                        ],
                        "views": [
                            {
                                "panes": [
                                    {
                                        "id": ["list"],
                                        "source": {"kind": "node", "node_id": "in"},
                                    }
                                ],
                                "root": {"kind": "leaf", "pane_id": ["list"]},
                            }
                        ],
                    },
                },
            }
        ]
    },
]


@pytest.mark.parametrize("project", PORTS_MALFORMED_BOUNDARY_PROJECTS)
def test_ports_migration_survives_malformed_boundary_nodes(project: object) -> None:
    _ports_migration()._upgrade_document(PORTS_PROJECT_ID, deepcopy(project))


def test_ports_migration_round_trips_heads_and_checkpoints(
    round_trip_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GRAFY_DATABASE_URL", round_trip_url)
    get_settings.cache_clear()
    config = _alembic_config()
    before = _ports_lookup_project()
    expected = deepcopy(before)
    assert _ports_migration()._upgrade_document(PORTS_PROJECT_ID, expected)
    try:
        command.upgrade(config, "0014_presentation_cards")
        asyncio.run(_seed_project_document(round_trip_url, before))

        command.upgrade(config, "0015_derived_graph_ports")
        after_upgrade = asyncio.run(_stored_project_documents(round_trip_url))
        assert after_upgrade == [expected] * 102
        for document in after_upgrade:
            canvas_of(document)

        # The downgrade changes nothing in the documents.
        command.downgrade(config, "0014_presentation_cards")
        assert (
            asyncio.run(_stored_project_documents(round_trip_url)) == [expected] * 102
        )

        # Re-upgrading an already migrated document changes nothing either.
        command.upgrade(config, "0015_derived_graph_ports")
        assert (
            asyncio.run(_stored_project_documents(round_trip_url)) == [expected] * 102
        )
    finally:
        get_settings.cache_clear()


def test_ports_migration_writes_only_the_rows_it_changes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database_path = tmp_path / "ports.sqlite3"
    database_url = f"sqlite+aiosqlite:///{database_path}"
    monkeypatch.setenv("GRAFY_DATABASE_URL", database_url)
    get_settings.cache_clear()
    config = _alembic_config()
    engine = create_engine(f"sqlite:///{database_path}")
    clean = {"graphs": [_ports_graph("main", nodes=[_ports_node("a", "scalar.text")])]}
    try:
        command.upgrade(config, "0014_presentation_cards")
        asyncio.run(_seed_project_document(database_url, clean))
        with engine.begin() as connection:
            connection.execute(
                text(
                    "UPDATE project_checkpoints SET document = :doc WHERE revision = 101"
                ),
                {"doc": json.dumps(_ports_lookup_project())},
            )
            connection.exec_driver_sql("CREATE TABLE writes (source TEXT)")
            for table in ("project_heads", "project_checkpoints"):
                connection.exec_driver_sql(f"""
                    CREATE TRIGGER count_{table} AFTER UPDATE OF document ON {table}
                    BEGIN INSERT INTO writes VALUES ('{table}'); END
                """)

        command.upgrade(config, "0015_derived_graph_ports")

        with engine.connect() as connection:
            writes = connection.scalars(text("SELECT source FROM writes")).all()
        assert writes == ["project_checkpoints"]
    finally:
        engine.dispose()
        get_settings.cache_clear()
