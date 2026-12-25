from pathlib import Path

from fastapi.routing import APIRoute
from grafy_api.shared.settings import Settings
from pydantic import SecretStr

from grafy_testkit.api.app import (
    app_with_overrides,
    client_with_overrides,
    create_db_url,
    db,
)
from grafy_testkit.api.app import with_setting_values


def test_public_routes_are_registered_once(settings: Settings) -> None:
    application = app_with_overrides(settings=settings)
    operations = [
        (method, route.path)
        for route in application.routes
        if isinstance(route, APIRoute) and route.path.startswith("/v1")
        for method in route.methods
    ]

    assert len(operations) == len(set(operations))


def test_openapi_contains_exact_public_routes(settings: Settings) -> None:
    schema = app_with_overrides(settings=settings).openapi()

    assert set(schema["paths"]) == {
        "/v1/admin/feedback",
        "/v1/admin/feedback/{report_id}",
        "/v1/admin/feedback/{report_id}/github-issue",
        "/v1/admin/feedback/{report_id}/screenshot",
        "/v1/admin/operator",
        "/v1/admin/users/{user_id}",
        "/v1/admin/users/{user_id}/disable",
        "/v1/admin/users/{user_id}/enable",
        "/v1/auth/oidc/callback",
        "/v1/auth/oidc/login",
        "/v1/auth/session",
        "/v1/auth/sessions",
        "/v1/auth/sessions/{session_id}",
        "/v1/feedback",
        "/v1/me/invitations",
        "/v1/me/invitations/{invitation_id}/accept",
        "/v1/me/invitations/{invitation_id}/decline",
        "/v1/me/projects",
        "/v1/workspaces",
        "/v1/workspaces/{workspace_id}/artifacts",
        "/v1/workspaces/{workspace_id}/artifacts/geo/render",
        "/v1/workspaces/{workspace_id}/artifacts/lineage/related",
        "/v1/workspaces/{workspace_id}/artifacts/lineage/resolve",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/content",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/image/info",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/pdf/info",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/pdf/pages/{page}",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/image/thumbnail",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/regions/diff",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/regions/inspect",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/regions/patch",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/source/info",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/source/region",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/source/view",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/image/tiles/{z}/{x}/{y}.{extension}",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/download",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/geo/patch",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/geo/query",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/geo/render",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/gpkg/layers",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/table/cell",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/table/diff",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/table/patch",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/table/page",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/table/query",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/table/schema",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/table/text-artifacts",
        "/v1/workspaces/{workspace_id}/artifacts/{artifact_id}/thumbnail",
        "/v1/workspaces/{workspace_id}/artifacts/{source_id}/geo/features.geojson",
        "/v1/workspaces/{workspace_id}/artifacts/{source_id}/geo/features/{feature_index}",
        "/v1/workspaces/{workspace_id}/artifacts/{source_id}/geo/raster/tilejson.json",
        "/v1/workspaces/{workspace_id}/artifacts/{source_id}/geo/raster/{z}/{x}/{y}.png",
        "/v1/workspaces/{workspace_id}/invitation-candidates/resolve",
        "/v1/workspaces/{workspace_id}/invitations",
        "/v1/workspaces/{workspace_id}/invitations/{invitation_id}",
        "/v1/workspaces/{workspace_id}/library/artifacts",
        "/v1/workspaces/{workspace_id}/library/artifacts/from-artifact",
        "/v1/workspaces/{workspace_id}/library/artifacts/from-instance",
        "/v1/workspaces/{workspace_id}/library/artifacts/from-upload",
        "/v1/workspaces/{workspace_id}/library/artifacts/{artifact_id}",
        "/v1/workspaces/{workspace_id}/library/folders",
        "/v1/workspaces/{workspace_id}/library/folders/{folder_id}",
        "/v1/workspaces/{workspace_id}/library/folders/{folder_id}/parent",
        "/v1/workspaces/{workspace_id}/library/placements",
        "/v1/workspaces/{workspace_id}/credentials",
        "/v1/workspaces/{workspace_id}/credentials/field-options/{field_name}",
        "/v1/workspaces/{workspace_id}/credentials/verify",
        "/v1/workspaces/{workspace_id}/credentials/{credential_id}",
        "/v1/workspaces/{workspace_id}/credentials/{credential_id}/field-options/{field_name}",
        "/v1/workspaces/{workspace_id}/credentials/{credential_id}/verify",
        "/v1/workspaces/{workspace_id}/members",
        "/v1/workspaces/{workspace_id}/members/{user_id}",
        "/v1/workspaces/{workspace_id}/nodes",
        "/v1/workspaces/{workspace_id}/packs",
        "/v1/workspaces/{workspace_id}/packs/{pack_slug}",
        "/v1/workspaces/{workspace_id}/personal-access-tokens",
        "/v1/workspaces/{workspace_id}/personal-access-tokens/{token_id}",
        "/v1/workspaces/{workspace_id}/project-folders",
        "/v1/workspaces/{workspace_id}/project-folders/{folder_id}",
        "/v1/workspaces/{workspace_id}/projects",
        "/v1/workspaces/{workspace_id}/projects/trash",
        "/v1/workspaces/{workspace_id}/projects/copies",
        "/v1/workspaces/{workspace_id}/projects/import",
        "/v1/workspaces/{workspace_id}/projects/{project_id}",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/restore",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/archive",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/checkpoints",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/checkpoints/{revision}",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/checkpoints/{revision}/restore",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/commands",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/export",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/folder",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/call",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/nodes/{node_id}/call",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/instances",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/agents/{agent_id}/conversations",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/agents/{agent_id}/conversations/{conversation_id}",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/agents/{agent_id}/conversations/{conversation_id}/active-turn",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/agents/{agent_id}/conversations/{conversation_id}/cancel",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/agents/{agent_id}/conversations/{conversation_id}/events",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/agents/{agent_id}/conversations/{conversation_id}/fork",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/agents/{agent_id}/conversations/{conversation_id}/turns",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/agents/{agent_id}/key",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/agents/{agent_id}/model",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/nodes/{node_id}/fields/{field_name}/options",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/nodes/{node_id}/preview-stream",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/nodes/{node_id}/secrets/{name}/shared-binding",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/nodes/{node_id}/secrets/{name}/verify",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/render",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/views/{view_id}/render",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/views/{view_id}/panes/{pane_id}/render",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/reviews/{node_id}/decisions",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/reviews/{node_id}/proposals",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/graphs/{graph_id}/reviews/{node_id}/decisions/handback",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/view-sessions",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/view-sessions/{session_id}",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/head",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/instance-history",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/instance-result",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/instance-results",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/node-secrets",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/opened",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/output-checks",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/runs",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/runs/{run_id}",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/runs/{run_id}/cancel",
        "/v1/workspaces/{workspace_id}/projects/{project_id}/star",
        "/v1/workspaces/{workspace_id}/uploads",
        "/v1/workspaces/{workspace_id}/uploads/{upload_id}/complete",
        "/v1/workspaces/{workspace_id}/uploads/{upload_id}/content",
    }
    assert set(schema["paths"]["/v1/workspaces/{workspace_id}/projects"]) == {
        "get",
        "post",
    }
    assert set(
        schema["paths"]["/v1/workspaces/{workspace_id}/projects/{project_id}/runs"]
    ) == {"get", "post"}
    # An Agent's key has one way in and no way out: the request takes a write-only string and
    # nothing in the schema answers with one, so no generated client can print it by accident.
    agent_key_request = schema["components"]["schemas"]["SetAgentKeyRequest"]
    assert set(agent_key_request["required"]) == {"value"}
    assert agent_key_request["properties"]["value"]["format"] == "password"
    agent_key_path = schema["paths"][
        "/v1/workspaces/{workspace_id}/projects/{project_id}"
        "/graphs/{graph_id}/agents/{agent_id}/key"
    ]
    assert set(agent_key_path) == {"delete", "put"}
    assert "204" in agent_key_path["delete"]["responses"]
    secret_shapes = [
        name
        for name, definition in schema["components"]["schemas"].items()
        if name.startswith("Agent") and "value" in definition.get("properties", {})
    ]
    assert secret_shapes == []
    commands = schema["components"]["schemas"]["SubmitProjectCommandRequest"]
    assert "commands" in commands["required"]
    start_run = schema["components"]["schemas"]["StartRunRequest"]
    assert set(start_run["required"]) == {"graph_id"}
    pat_request_schema = schema["components"]["schemas"][
        "PersonalAccessTokenCreateRequest"
    ]
    pat_scope_schema = schema["components"]["schemas"]["PersonalAccessTokenScope"]
    assert set(pat_scope_schema["enum"]) == {
        "view_project",
        "view_artifacts",
        "view_runs",
        "create_project",
        "edit_project",
        "checkpoint_project",
        "start_run",
        "cancel_run",
        "manage_secrets",
    }
    assert pat_request_schema["properties"]["scopes"]["items"] == {
        "$ref": "#/components/schemas/PersonalAccessTokenScope"
    }
    assert "manage_members" not in pat_scope_schema["enum"]
    assert "manage_secrets" in pat_scope_schema["enum"]
    assert "manage_module_library" not in pat_scope_schema["enum"]
    assert "rename_workspace" not in pat_scope_schema["enum"]

    assert "GeoPageResponse" not in schema["components"]["schemas"]
    geo_render_schema = schema["components"]["schemas"]["GeoRenderResponse"]
    assert set(geo_render_schema["properties"]) == {
        "artifact_id",
        "kind",
        "basemap",
        "initial_bounds",
        "layers",
    }
    assert geo_render_schema["properties"]["layers"]["items"] == {
        "$ref": "#/components/schemas/GeoRenderLayerResponse"
    }
    raster_tilejson_schema = schema["components"]["schemas"][
        "GeoRasterTileJsonResponse"
    ]
    assert set(raster_tilejson_schema["properties"]) == {
        "tilejson",
        "name",
        "tiles",
        "bounds",
        "minzoom",
        "maxzoom",
        "attribution",
        "scheme",
    }
    node_schema = schema["components"]["schemas"]["NodeSpecResponse"]
    assert "config_schema" in node_schema["properties"]
    assert "supported_invocation_modes" not in node_schema["properties"]
    assert "map_inputs" not in node_schema["properties"]

    plugin_schema = schema["components"]["schemas"]["PluginSpecResponse"]
    assert plugin_schema["properties"]["origin"] == {
        "default": "builtin",
        "const": "builtin",
        "title": "Origin",
        "type": "string",
    }
    assert set(plugin_schema["required"]) == {"slug", "title"}
    assert "Plugin" + "Origin" not in schema["components"]["schemas"]
    # A family entry is this build's code: it carries no release identity and
    # nothing that could make it unrunnable.
    assert set(plugin_schema["properties"]) == {
        "slug",
        "title",
        "origin",
        "entry_kind",
    }
    assert "module_graph_id" not in node_schema["properties"]
    assert "module_graph_revision" not in node_schema["properties"]
    assert node_schema["properties"]["catalog_visible"] == {
        "default": True,
        "title": "Catalog Visible",
        "type": "boolean",
    }
    assert node_schema["properties"]["runnable"] == {
        "default": True,
        "title": "Runnable",
        "type": "boolean",
    }
    command_items = schema["components"]["schemas"]["SubmitProjectCommandRequest"][
        "properties"
    ]["commands"]["items"]
    assert command_items["discriminator"]["mapping"]["in_graph"] == (
        "#/components/schemas/InGraphCommand"
    )
    # TODO: Revisit this exact schema assertion; it duplicates the response model by hand.
    assert schema["components"]["schemas"]["ImageUploadItemResponse"] == {
        "properties": {
            "upload_key": {
                "title": "Upload Key",
                "type": "string",
            },
            "filename": {
                "title": "Filename",
                "type": "string",
            },
            "byte_size": {
                "title": "Byte Size",
                "type": "integer",
            },
            "artifact_id": {
                "anyOf": [{"format": "uuid", "type": "string"}, {"type": "null"}],
                "title": "Artifact Id",
            },
            "artifact_type": {
                "anyOf": [{"type": "string"}, {"type": "null"}],
                "title": "Artifact Type",
            },
            "notice": {
                "anyOf": [{"type": "string"}, {"type": "null"}],
                "title": "Notice",
            },
        },
        "required": ["upload_key", "filename", "byte_size"],
        "title": "ImageUploadItemResponse",
        "type": "object",
    }

    port_schema = schema["components"]["schemas"]["PortResponse"]
    assert "title" in port_schema["properties"]
    assert "description" in port_schema["properties"]
    assert port_schema["properties"]["accepted_shapes"]["items"] == {
        "$ref": "#/components/schemas/PortShape"
    }
    assert port_schema["properties"]["instance_plugs"] == {
        "default": False,
        "title": "Instance Plugs",
        "type": "boolean",
    }
    assert port_schema["properties"]["artifact_type"]["anyOf"] == [
        {"$ref": "#/components/schemas/ArtifactTypeKeyResponse"},
        {"type": "null"},
    ]
    assert port_schema["properties"]["artifact_type_variable"]["anyOf"] == [
        {"type": "string", "minLength": 1, "maxLength": 255},
        {"type": "null"},
    ]

    saved_node_schema = schema["components"]["schemas"]["GraphNode"]
    assert saved_node_schema["properties"]["input_plugs"]["items"] == {
        "$ref": "#/components/schemas/GraphInputPlug"
    }
    assert saved_node_schema["properties"]["artifact_type_bindings"]["items"] == {
        "$ref": "#/components/schemas/GraphArtifactTypeBinding"
    }
    saved_edge_schema = schema["components"]["schemas"]["GraphEdge"]
    assert "to_plug" in saved_edge_schema["properties"]
    assert saved_edge_schema["properties"]["enabled"]["default"] is True


async def test_app_health_is_ok(tmp_path: Path, settings: Settings) -> None:
    database_url = create_db_url(tmp_path, "health.sqlite3")
    async with db(database_url):
        app_settings = with_setting_values(
            settings, database_url=SecretStr(database_url)
        )

        with client_with_overrides(settings=app_settings) as client:
            response = client.get("/health")

            assert response.status_code == 200
            assert response.json() == {"status": "ok"}


async def test_app_allows_local_web_origin(tmp_path: Path, settings: Settings) -> None:
    database_url = create_db_url(tmp_path, "cors-origin.sqlite3")
    async with db(database_url):
        app_settings = with_setting_values(
            settings, database_url=SecretStr(database_url)
        )

        with client_with_overrides(settings=app_settings) as client:
            response = client.options(
                "/v1/workspaces/{workspace_id}/nodes",
                headers={
                    "Origin": "http://localhost:3000",
                    "Access-Control-Request-Method": "GET",
                },
            )

            assert response.status_code == 200
            assert response.headers["access-control-allow-origin"] == (
                "http://localhost:3000"
            )


def test_framework_documentation_routes_are_disabled_but_openapi_is_callable(
    settings: Settings,
) -> None:
    application = app_with_overrides(settings=settings)

    assert {
        route.path for route in application.routes if isinstance(route, APIRoute)
    }.isdisjoint({"/docs", "/redoc", "/openapi.json", "/docs/oauth2-redirect"})
    schema = application.openapi()
    assert schema["openapi"].startswith("3.")
