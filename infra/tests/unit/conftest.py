"""Databases for the migration tests: SQLite always, PostgreSQL when one is given."""

import asyncio
import os
from collections.abc import Iterator
from pathlib import Path

import pytest
from sqlalchemy import inspect, text
from sqlalchemy.ext.asyncio import create_async_engine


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
    if asyncio.run(_postgresql_tables(database_url)):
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


async def _postgresql_tables(database_url: str) -> list[str]:
    engine = create_async_engine(database_url)
    try:
        async with engine.connect() as connection:
            return await connection.run_sync(
                lambda sync_connection: inspect(sync_connection).get_table_names()
            )
    finally:
        await engine.dispose()


@pytest.fixture(params=["sqlite", "postgresql"])
def round_trip_url(request: pytest.FixtureRequest, tmp_path: Path) -> str:
    if request.param == "postgresql":
        return request.getfixturevalue("empty_postgres_url")
    return f"sqlite+aiosqlite:///{tmp_path / 'round-trip.sqlite3'}"
