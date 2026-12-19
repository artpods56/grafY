import asyncio
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from grafy_core.plugins import PluginRegistry
from grafy_persistence.database import Database
from starlette.types import Lifespan

from grafy_api.adapters.mcp import McpEndpoint
from grafy_api.bootstrap.application import (
    acquire_api_owner_lease,
    build_app_resources,
    run_periodic_cleanup,
)
from grafy_api.shared.app_state import AppIdentity
from grafy_api.shared.settings import Settings


def create_lifespan(
    *,
    settings: Settings,
    database: Database,
    registry: PluginRegistry,
    identity: AppIdentity,
    mcp_endpoint: McpEndpoint,
) -> Lifespan[FastAPI]:
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncGenerator[None]:
        owner_lease = acquire_api_owner_lease(
            settings.app.workspace,
            required=settings.app.require_single_api_owner,
        )
        try:
            resources = await build_app_resources(
                settings=settings,
                database=database,
                owner_lease=owner_lease,
                registry=registry,
            )
            try:
                app.state.resources = resources
                cleanup_task = asyncio.create_task(
                    run_periodic_cleanup(
                        settings=settings,
                        auth_service=identity.auth_service,
                        resources=resources,
                    )
                )
                try:
                    async with mcp_endpoint.serving():
                        yield
                finally:
                    cleanup_task.cancel()
                    await asyncio.gather(cleanup_task, return_exceptions=True)
            finally:
                try:
                    await resources.cleanup()
                finally:
                    if getattr(app.state, "resources", None) is resources:
                        del app.state.resources
        finally:
            try:
                await database.dispose()
            finally:
                if owner_lease is not None:
                    owner_lease.release()

    return lifespan
