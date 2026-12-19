"""Test harness for the Grafy API.

This module provides typed, reusable helpers that replace the two
distinct injection mechanisms with a single coherent harness:

* ``create_app(settings)`` — application composition (lifespan resources)
* ``app.dependency_overrides`` — request-scoped FastAPI ``Depends()`` graph

The harness keeps those concerns separate so tests can replace
either one without confusion.
"""

from collections.abc import Callable, Iterator
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
from typing import Any, AsyncGenerator
from uuid import UUID

from pydantic import BaseModel
from fastapi import FastAPI
from fastapi.testclient import TestClient

from grafy_api.main import create_app
from grafy_api.shared.settings import Settings
from grafy_core.domain import (
    User,
    Workspace,
    WorkspaceMembership,
    WorkspaceKind,
    WorkspaceRole,
)
from grafy_persistence.unit_of_work import SqlAlchemyUnitOfWork
from grafy_persistence.database import Database, create_database
from grafy_persistence.orm import metadata
from sqlalchemy.ext.asyncio import async_sessionmaker, AsyncSession
from grafy_testkit.factories.identity import IdentitySeeder
from grafy_testkit.identity import TEST_USER_ID, WORKSPACE_ID, seed_default_packs

# ---------------------------------------------------------------------------
# Public type aliases
# ---------------------------------------------------------------------------

type AppDependency = Callable[..., Any]
"""A FastAPI dependency callable used as ``Depends(callable)`` in a route."""

type DependencyOverride = Callable[..., Any]
"""A replacement callable registered via ``app.dependency_overrides[dep]``."""


# ---------------------------------------------------------------------------
# Application factory
# ---------------------------------------------------------------------------


def app_with_overrides(
    *,
    settings: Settings,
    overrides: dict[AppDependency, DependencyOverride] | None = None,
) -> FastAPI:
    """Create a FastAPI app with the given *settings* and optional overrides.

    ``settings`` is forwarded directly to ``create_app()``, so every
    application-level resource (database, storage, plugin registry)
    is built from those values.

    ``overrides`` are bulk-applied to ``app.dependency_overrides``
    after the app is created.  They only affect the FastAPI
    ``Depends(...)`` graph, not the resources constructed during
    lifespan.
    """
    app = create_app(settings)

    if overrides:
        app.dependency_overrides.update(overrides)

    return app


# ---------------------------------------------------------------------------
# Synchronous TestClient context manager
# ---------------------------------------------------------------------------


@contextmanager
def client_with_overrides(
    *,
    settings: Settings,
    overrides: dict[AppDependency, DependencyOverride] | None = None,
) -> Iterator[TestClient]:
    """Create an app, enter its lifespan, and yield a ``TestClient``.

    The context manager form is required because Starlette only
    invokes lifespan events when ``TestClient`` is entered via
    ``with``.  Constructing ``TestClient(app)`` without entering it
    skips startup, so ``app.state.resources`` would be missing.

    Usage::

        with client_with_overrides(settings=test_settings) as client:
            response = client.get("/ready")
    """
    app = app_with_overrides(
        settings=settings,
        overrides=overrides,
    )

    with TestClient(app) as client:
        yield client


async def seed(
    session_factory: async_sessionmaker[AsyncSession],
) -> tuple[User, Workspace, WorkspaceMembership]:
    seeder = IdentitySeeder(lambda: SqlAlchemyUnitOfWork.from_factory(session_factory))
    user = await seeder.user()
    workspace = await seeder.workspace(
        kind=WorkspaceKind.PERSONAL, personal_owner_user_id=user.id
    )
    membership = await seeder.membership(
        user=user, workspace=workspace, role=WorkspaceRole.OWNER
    )
    return user, workspace, membership


async def seed_shared_workspace(
    database: Database,
    *,
    user_id: UUID = TEST_USER_ID,
    workspace_id: UUID = WORKSPACE_ID,
) -> tuple[User, Workspace, WorkspaceMembership]:
    """Seed the fixed-ID owner behind the built-in workbench clients.

    ``TEST_USER_ID`` and ``WORKSPACE_ID`` are the identities the shared
    browser-actor override and the workspace URL helpers assume; the
    workspace is shared and therefore carries no personal owner.
    """

    user = User(id=user_id, email="owner@example.test", display_name="Owner")
    workspace = Workspace(
        id=workspace_id,
        slug="team",
        name="Team",
        kind=WorkspaceKind.SHARED,
    )
    membership = WorkspaceMembership(
        workspace_id=workspace_id,
        user_id=user_id,
        role=WorkspaceRole.OWNER,
    )
    async with SqlAlchemyUnitOfWork(database.sessions) as uow:
        await uow.identity.add_user(user)
        await uow.identity.add_workspace(workspace)
        await seed_default_packs(uow.workspace_packs, workspace)
        await uow.identity.add_membership(membership)
        await uow.commit()
    return user, workspace, membership


@asynccontextmanager
async def db(database_url: str) -> AsyncGenerator[Database]:
    database = create_database(database_url)
    async with database.engine.begin() as connection:
        await connection.run_sync(metadata.create_all)

        yield database
    await database.dispose()


def create_db_url(tmp_path: Path, test_name: str) -> str:
    return f"sqlite+aiosqlite:///{tmp_path / test_name}"


def with_setting_values(settings: Settings, **values: object) -> Settings:
    """Return ``settings`` with flat field values applied to their owning sections.

    ``Settings`` composes nine sections, so a test that only wants to move one knob
    still has to say which section owns it. This routes by field name derived from
    the sections themselves, so it cannot drift from them: an unknown or renamed
    field raises instead of silently leaving the old value in place.
    """

    field_owners: dict[str, str] = {}
    for section_name in Settings.model_fields:
        section = getattr(settings, section_name)
        if not isinstance(section, BaseModel):
            raise TypeError(f"Expected settings section {section_name}")
        for field in type(section).model_fields:
            field_owners[field] = section_name
    updates: dict[str, dict[str, object]] = {}
    for name, value in values.items():
        section_name = field_owners[name]
        updates.setdefault(section_name, {})[name] = value
    return settings.model_copy(
        update={
            section_name: getattr(settings, section_name).model_copy(
                update=section_values
            )
            for section_name, section_values in updates.items()
        }
    )
