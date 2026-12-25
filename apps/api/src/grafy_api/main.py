from collections.abc import Awaitable, Callable

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from opentelemetry.sdk.trace.export import SpanExporter

from grafy_api.bootstrap.application import application_database, build_app_identity
from grafy_api.bootstrap.errors import register_http_error_handlers
from grafy_api.bootstrap.families import build_application_registry
from grafy_api.bootstrap.lifespan import create_lifespan
from grafy_api.bootstrap.routers import build_mcp_endpoint, register_routes
from grafy_api.bootstrap.tracing import build_tracing
from grafy_api.features.auth.dependencies import AuthService
from grafy_api.shared.app_state import get_identity
from grafy_api.shared.logging_setup import configure_logging
from grafy_api.shared.settings import Settings, get_settings


def create_app(
    settings: Settings | None = None,
    *,
    span_exporter: SpanExporter | None = None,
) -> FastAPI:
    resolved_settings = settings or get_settings()
    configure_logging(
        level=resolved_settings.app.log_level,
        renderer=resolved_settings.app.log_renderer,
    )
    tracing = build_tracing(
        resolved_settings.observability,
        environment=resolved_settings.app.environment,
        span_exporter=span_exporter,
    )
    database = application_database(resolved_settings)
    registry = build_application_registry()
    identity = build_app_identity(
        resolved_settings, database, auth_factory=AuthService, registry=registry
    )
    # Built after diagnostics so the SDK's logging setup finds handlers in place.
    mcp_endpoint = build_mcp_endpoint()
    lifespan = create_lifespan(
        settings=resolved_settings,
        database=database,
        registry=registry,
        identity=identity,
        mcp_endpoint=mcp_endpoint,
        tracing=tracing,
    )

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
            "X-Grafy-Derived-From",
            "X-Request-ID",
        ],
    )
    if tracing is not None:
        tracing.add_middleware(application)
    register_routes(application, mcp_endpoint)
    return application


app = create_app()
