import asyncio
from pathlib import Path

import pytest
from grafy_api.shared.auth_dependencies import browser_actor, workspace_actor
from grafy_api.shared.settings import Settings
from grafy_shared.config import AppConfig
from grafy_testkit.api.app import sdk_with_overrides
from grafy_testkit.identity import (
    WORKSPACE_ID,
    browser_actor_override,
    create_schema,
)
from pydantic import SecretStr


@pytest.mark.parametrize("environment", ["development", "production"])
def test_same_catalog_in_every_environment_without_releases(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    environment: str,
) -> None:
    database_url = f"sqlite+aiosqlite:///{tmp_path / 'catalog.sqlite3'}"
    asyncio.run(create_schema(database_url))
    # A deployment that still carries the retired sandbox variables must not grow a
    # Docker path or gain arbitrary Python/SQL families from them: no section reads
    # them any more, so they are inert.
    monkeypatch.setenv("GRAFY_AUTH_DEV_LOGIN", "false")
    monkeypatch.setenv("GRAFY_DEV_PLUGINS", '["external.python", "external.sql"]')
    monkeypatch.setenv("GRAFY_PLUGIN_RUNTIME_ENABLED", "true")
    monkeypatch.setenv("GRAFY_PLUGIN_DOCKER_BINARY", "/no/docker")
    with sdk_with_overrides(
        settings=Settings(
            app=AppConfig(
                _env_file=None,  # pyright: ignore[reportCallIssue]
                environment=environment,
                workspace=tmp_path / "workbench",
                database_url=SecretStr(database_url),
            ),
        ),
        overrides={
            browser_actor: browser_actor_override,
            workspace_actor: browser_actor_override,
        },
    ) as api:
        response = api.catalog.list_nodes(workspace_id=WORKSPACE_ID)
        assert response.status_code == 200, response.text
        nodes = {node.operator_id: node for node in response.data.nodes}
        assert "gis.raster_scan.import" not in nodes
        origins = {
            node["operator_id"]: node["origin"]
            for node in response.response.json()["nodes"]
        }
        for operator in (
            "schema.import",
            "extract.sequence",
            "table.merge_by_key",
            "table.expand_abbreviations",
            "table.split_records",
        ):
            assert origins[operator] == "builtin"
        assert origins["gis.map.raster_layer"] == "builtin"
        assert origins["image.draw_regions"] == "builtin"
        assert (
            nodes["llm.structured_extractor.provider"].secret_inputs[0].name
            == "api_key"
        )
        assert {
            operator for operator in nodes if operator.startswith(("python.", "sql."))
        } == {"python.execute"}
