from fastapi import FastAPI
from starlette.routing import Route

from grafy_api.adapters.mcp import MCP_PATH, McpEndpoint, build_mcp_server
from grafy_api.features.admin.router import router as admin_router
from grafy_api.features.artifacts.images.router import router as images_router
from grafy_api.features.artifacts.pdfs.router import router as pdfs_router
from grafy_api.features.artifacts.regions.router import router as regions_router
from grafy_api.features.artifacts.router import router as artifacts_router
from grafy_api.features.artifacts.source.router import router as source_router
from grafy_api.features.artifacts.thumbnails.router import router as thumbnails_router
from grafy_api.features.auth.router import router as auth_router
from grafy_api.features.catalog.router import router as catalog_router
from grafy_api.features.collaboration.router import router as collaboration_router
from grafy_api.features.credentials.router import router as credentials_router
from grafy_api.features.feedback.router import admin_router as feedback_admin_router
from grafy_api.features.feedback.router import router as feedback_router
from grafy_api.features.health import HealthResponse, health, readiness
from grafy_api.features.library.router import folders_router as library_folders_router
from grafy_api.features.library.router import router as library_router
from grafy_api.features.node_fields.router import router as node_fields_router
from grafy_api.features.node_secrets.router import router as node_secrets_router
from grafy_api.features.projects.router import browser_router as project_browser_router
from grafy_api.features.projects.router import folder_router as project_folders_router
from grafy_api.features.projects.router import router as projects_router
from grafy_api.features.python_nodes.router import router as python_nodes_router
from grafy_api.features.renders.router import router as renders_router
from grafy_api.features.reviews.router import router as reviews_router
from grafy_api.features.runs.router import router as runs_router
from grafy_api.features.uploads.router import router as uploads_router
from grafy_api.features.view_sessions.router import router as view_sessions_router
from grafy_api.features.workspaces.router import me_router
from grafy_api.features.workspaces.router import router as workspaces_router


def build_mcp_endpoint() -> McpEndpoint:
    return McpEndpoint(build_mcp_server())


def register_routes(application: FastAPI, mcp_endpoint: McpEndpoint) -> None:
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
    application.include_router(python_nodes_router, prefix="/v1")
    application.include_router(renders_router, prefix="/v1")
    application.include_router(reviews_router, prefix="/v1")
    application.include_router(collaboration_router, prefix="/v1")
    application.include_router(runs_router, prefix="/v1")
    application.include_router(node_secrets_router, prefix="/v1")
    application.include_router(node_fields_router, prefix="/v1")
    application.include_router(credentials_router, prefix="/v1")
    application.include_router(catalog_router, prefix="/v1")
    application.include_router(uploads_router, prefix="/v1")
    application.include_router(artifacts_router, prefix="/v1")
    application.include_router(images_router, prefix="/v1")
    application.include_router(pdfs_router, prefix="/v1")
    application.include_router(source_router, prefix="/v1")
    application.include_router(regions_router, prefix="/v1")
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
