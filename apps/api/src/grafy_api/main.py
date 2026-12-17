import asyncio
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from starlette.routing import Route
from grafy_persistence.database import create_database

from grafy_api.app_state import get_identity
from grafy_api.logging_setup import configure_logging
from grafy_api.health import HealthResponse, health, readiness
from grafy_api.http_errors import register_http_error_handlers
from grafy_api.mcp import MCP_PATH, McpEndpoint, build_mcp_server
from grafy_api.services.application import (
    acquire_api_owner_lease,
    build_app_identity,
    build_app_resources,
    run_periodic_cleanup,
)
from grafy_api.services.families import build_application_registry
from grafy_api.settings import Settings, get_settings
from grafy_api.telemetry import Telemetry, create_telemetry
from grafy_api.v1.routes.admin.views import router as admin_router
from grafy_api.v1.routes.agents.views import router as agents_router
from grafy_api.v1.routes.artifacts.views import router as artifacts_router
from grafy_api.v1.routes.artifacts.images import router as images_router
from grafy_api.v1.routes.artifacts.pdfs import router as pdfs_router
from grafy_api.v1.routes.artifacts.source import router as source_router
from grafy_api.v1.routes.artifacts.thumbnails import router as thumbnails_router
from grafy_api.v1.routes.auth.views import router as auth_router
from grafy_api.v1.routes.catalog.views import router as catalog_router
from grafy_api.v1.routes.credentials.views import router as credentials_router
from grafy_api.v1.routes.feedback.views import admin_router as feedback_admin_router
from grafy_api.v1.routes.feedback.views import router as feedback_router
from grafy_api.v1.routes.library.views import folders_router as library_folders_router
from grafy_api.v1.routes.library.views import router as library_router
from grafy_api.v1.routes.node_fields.views import router as node_fields_router
from grafy_api.v1.routes.node_secrets.views import router as node_secrets_router
from grafy_api.v1.routes.projects.renders import router as renders_router
from grafy_api.v1.routes.projects.reviews import router as reviews_router
from grafy_api.v1.routes.projects.view_sessions import router as view_sessions_router
from grafy_api.v1.routes.projects.views import browser_router as project_browser_router
from grafy_api.v1.routes.projects.views import folder_router as project_folders_router
from grafy_api.v1.routes.projects.views import router as projects_router
from grafy_api.v1.routes.collaboration.views import router as collaboration_router
from grafy_api.v1.routes.runs.views import router as runs_router
from grafy_api.v1.routes.uploads.views import router as uploads_router
from grafy_api.v1.routes.workspaces.views import me_router
from grafy_api.v1.routes.workspaces.views import router as workspaces_router


def create_app(
    settings: Settings | None = None, *, telemetry: Telemetry | None = None
) -> FastAPI:
    """Build the application.

    ``telemetry`` is for tests that bring their own provider. Normally it is built from
    ``settings.observability``, and is ``None`` (no tracing at all) unless an operator
    configured a destination.
    """
    resolved_settings = settings or get_settings()
    configure_logging(
        level=resolved_settings.app.log_level,
        renderer=resolved_settings.app.log_renderer,
    )
    database = create_database(resolved_settings.app.resolved_database_url)
    if telemetry is None:
        telemetry = create_telemetry(
            resolved_settings.observability,
            tiler_url=resolved_settings.tiler.tiler_url,
        )
    registry = build_application_registry()
    identity = build_app_identity(resolved_settings, database, registry=registry)
    # Built after diagnostics so the SDK's logging setup finds handlers in place.
    mcp_endpoint = McpEndpoint(build_mcp_server())

    @asynccontextmanager
    async def _serving(app: FastAPI) -> AsyncGenerator[None]:
        owner_lease = acquire_api_owner_lease(
            resolved_settings.app.workspace,
            required=resolved_settings.app.require_single_api_owner,
        )
        try:
            resources = await build_app_resources(
                settings=resolved_settings,
                database=database,
                owner_lease=owner_lease,
                registry=registry,
            )
            try:
                app.state.resources = resources
                cleanup_task = asyncio.create_task(
                    run_periodic_cleanup(
                        settings=resolved_settings,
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

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncGenerator[None]:
        try:
            if telemetry is not None:
                telemetry.install(database.engine.sync_engine)
            async with _serving(app):
                yield
        finally:
            if telemetry is not None:
                telemetry.uninstall()

    application = FastAPI(
        title="Grafy API",
        version="0.1.0",
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )

    async def browser_abuse_cookie_boundary(
        request: Request,
        call_next: Callable[[Request], Awaitable[Response]],
    ) -> Response:
        response = await call_next(request)
        if "/auth/oidc/" in request.url.path:
            browser_key = getattr(request.state, "auth_browser_key", None)
            if isinstance(browser_key, str):
                get_identity(request.app).auth_service.set_browser_abuse_cookie(
                    response,
                    browser_key,
                )
        return response

    application.middleware("http")(browser_abuse_cookie_boundary)

    application.state.identity = identity
    register_http_error_handlers(application)
    application.add_middleware(
        CORSMiddleware,
        allow_origins=list(resolved_settings.app.allowed_cors_origins),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=[
            "Accept-Ranges",
            "Cache-Control",
            "Content-Length",
            "Content-Range",
            "ETag",
            "X-Request-ID",
        ],
    )
    application.add_api_route(
        "/health",
        health,
        methods=["GET"],
        response_model=HealthResponse,
        include_in_schema=False,
    )

    application.add_api_route(
        "/ready",
        readiness,
        methods=["GET"],
        response_model=HealthResponse,
        include_in_schema=False,
    )
    application.include_router(auth_router, prefix="/v1")
    application.include_router(workspaces_router, prefix="/v1")
    application.include_router(me_router, prefix="/v1")
    application.include_router(admin_router, prefix="/v1")
    application.include_router(feedback_admin_router, prefix="/v1")
    application.include_router(feedback_router, prefix="/v1")
    application.include_router(project_browser_router, prefix="/v1")
    application.include_router(project_folders_router, prefix="/v1")
    application.include_router(projects_router, prefix="/v1")
    application.include_router(view_sessions_router, prefix="/v1")
    application.include_router(renders_router, prefix="/v1")
    application.include_router(reviews_router, prefix="/v1")
    application.include_router(collaboration_router, prefix="/v1")
    application.include_router(runs_router, prefix="/v1")
    application.include_router(agents_router, prefix="/v1")
    application.include_router(node_secrets_router, prefix="/v1")
    application.include_router(node_fields_router, prefix="/v1")
    application.include_router(credentials_router, prefix="/v1")
    application.include_router(catalog_router, prefix="/v1")
    application.include_router(uploads_router, prefix="/v1")
    application.include_router(artifacts_router, prefix="/v1")
    application.include_router(images_router, prefix="/v1")
    application.include_router(pdfs_router, prefix="/v1")
    application.include_router(source_router, prefix="/v1")
    application.include_router(thumbnails_router, prefix="/v1")
    application.include_router(library_router, prefix="/v1")
    application.include_router(library_folders_router, prefix="/v1")
    # Streamable HTTP MCP for external agents (ADR 0023): PAT-only, and every tool
    # call goes back through the routes above.
    application.router.routes.append(
        Route(
            MCP_PATH,
            endpoint=mcp_endpoint,
            methods=["GET", "POST", "DELETE"],
            include_in_schema=False,
        )
    )
    if telemetry is not None:
        # Last, so the request span is outermost and middleware logs inside it.
        telemetry.instrument_app(application)
    return application


app = create_app()
