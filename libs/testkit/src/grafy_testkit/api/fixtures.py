"""Fixtures for API integration tests (full-app workbench clients)."""

import asyncio
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from grafy_api.bootstrap.workbench import (
    build_workbench_components,
)
from grafy_api.shared.settings import Settings
from grafy_persistence.database import create_database
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_shared.config import AppConfig
from pydantic import SecretStr

from grafy_testkit.api.app import client_with_overrides
from grafy_testkit.api.runs import RoomHarness, room_harness
from grafy_testkit.api.sdk import TestSDK, sdk
from grafy_testkit.api.system_plugins import (
    build_selected_system_plugin_deployment,
)
from grafy_testkit.api.workbench import workbench_dependency_overrides
from grafy_testkit.identity import create_schema


@pytest.fixture
def builtin_client(tmp_path: Path) -> Iterator[TestClient]:
    database_url = f"sqlite+aiosqlite:///{tmp_path / 'api.sqlite3'}"
    asyncio.run(create_schema(database_url))
    deployment = build_selected_system_plugin_deployment()
    components = build_workbench_components(
        plugin_registry=deployment.registry,
        workspace=tmp_path / "workbench",
        unit_of_work=SqlAlchemyUnitOfWork(create_database(database_url).sessions),
    )
    with client_with_overrides(
        settings=Settings(
            app=AppConfig(
                workspace=tmp_path / "workbench",
                database_url=SecretStr(database_url),
            )
        ),
        overrides=workbench_dependency_overrides(components),
    ) as client:
        yield client


@pytest.fixture
def builtin_sdk(builtin_client: TestClient) -> TestSDK:
    """A typed browser actor on the builtin workbench, scoped to this test."""
    return sdk(builtin_client)


@pytest.fixture
def project_room(tmp_path: Path, settings: Settings) -> Iterator[RoomHarness]:
    """Run an isolated collaborative project with a controllable node runner."""
    with room_harness(tmp_path, settings, concurrency=4) as room:
        yield room
