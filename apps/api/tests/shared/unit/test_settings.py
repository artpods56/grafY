"""Settings composition, validation and redaction in the API."""

import json
from pathlib import Path

import pytest
from grafy_api.bootstrap.application import workbench_egress_policy
from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.shared.settings import Settings
from grafy_core.domain.identity import parse_oidc_domain_workspace_grants
from grafy_core.providers.egress import TRUSTED_DESTINATIONS_ENVIRONMENT_VARIABLE
from grafy_shared.config import (
    AgentsConfig,
    AppConfig,
    AuthConfig,
    EgressConfig,
    KeysConfig,
    RealtimeConfig,
    StorageConfig,
)
from pydantic import SecretStr, ValidationError


def test_parent_rejects_a_field_name_owned_by_a_section() -> None:
    # Before the split, Settings(workspace=...) meant "use this workspace". As a plain
    # BaseModel with extra="ignore" it would still build, silently keeping the default
    # AppConfig, so the app ran against the wrong workspace and database while every
    # assertion about them passed. A flat name has to fail at the call that has it.
    with pytest.raises(ValidationError, match="workspace"):
        Settings.model_validate({"workspace": Path("/tmp/grafy-flat")})

    # The parent reads no environment, so forwarding the section-only knob here is a bug
    # too: a caller would believe it had suppressed a developer .env.
    with pytest.raises(ValidationError, match="_env_file"):
        Settings(_env_file=None)  # pyright: ignore[reportCallIssue]


def test_oidc_domain_workspaces_stay_raw_for_the_api_to_parse() -> None:  # pyright: ignore[reportCallIssue]
    # grafy-shared is a leaf, so it cannot import grafy_core's grant type. The API
    # owns the parse; the section owns only the deployment strings.
    config = AuthConfig(
        _env_file=None,  # pyright: ignore[reportCallIssue]
        oidc_domain_workspaces="ihpan.edu.pl:ihpan:IHPAN",  # pyright: ignore[reportCallIssue]
    )

    grants = parse_oidc_domain_workspace_grants(config.oidc_domain_workspaces)

    assert len(grants) == 1
    assert grants[0].email_domain == "ihpan.edu.pl"
    assert grants[0].workspace_slug == "ihpan"
    assert grants[0].workspace_name == "IHPAN"


def test_oidc_domain_workspaces_parse_from_environment(
    monkeypatch: pytest.MonkeyPatch,  # pyright: ignore[reportCallIssue]
) -> None:
    monkeypatch.setenv("GRAFY_OIDC_DOMAIN_WORKSPACES", "ihpan.edu.pl:ihpan:IHPAN")

    config = AuthConfig(_env_file=None)  # pyright: ignore[reportCallIssue]
    grants = parse_oidc_domain_workspace_grants(config.oidc_domain_workspaces)

    assert grants[0].workspace_slug == "ihpan"


def test_oidc_domain_workspaces_reject_malformed_grants() -> None:
    config = AuthConfig(_env_file=None, oidc_domain_workspaces="ihpan.edu.pl")  # pyright: ignore[reportCallIssue]

    with pytest.raises(ValueError, match="domain:slug"):
        parse_oidc_domain_workspace_grants(config.oidc_domain_workspaces)


def test_database_url_is_redacted_from_serialized_settings() -> None:
    database_url = "sqlite+aiosqlite:///sensitive-database-name.sqlite3"
    settings = Settings(app=AppConfig(database_url=SecretStr(database_url)))

    assert settings.app.resolved_database_url == database_url
    assert database_url not in repr(settings)
    assert database_url not in str(settings.model_dump())
    assert database_url not in settings.model_dump_json()


def test_s3_credentials_are_redacted_from_serialized_settings() -> None:
    access_key = "sensitive-access-key"
    secret_key = "sensitive-secret-key"
    settings = Settings(
        storage=StorageConfig(
            storage_backend="s3",
            s3_access_key_id=SecretStr(access_key),
            s3_secret_access_key=SecretStr(secret_key),
        )
    )

    assert access_key not in repr(settings)
    assert secret_key not in repr(settings)
    assert access_key not in str(settings.model_dump())
    assert secret_key not in settings.model_dump_json()
    assert secret_key not in settings.model_dump_json()


def test_credential_encryption_key_is_redacted_from_serialized_settings() -> None:
    encryption_key = "sensitive-node-secret-encryption-key"
    settings = Settings(
        keys=KeysConfig(credential_encryption_key=SecretStr(encryption_key))
    )

    assert encryption_key not in repr(settings)
    assert encryption_key not in str(settings.model_dump())
    assert encryption_key not in settings.model_dump_json()


def test_the_agent_default_key_is_redacted_from_serialized_settings() -> None:
    deployment_key = "sensitive-deployment-agent-key"
    settings = Settings(
        agents=AgentsConfig(
            _env_file=None,  # pyright: ignore[reportCallIssue]
            agent_default_base_url="https://models.example/v1",
            agent_default_model="gpt-5-mini",
            agent_default_api_key=SecretStr(deployment_key),
        )
    )

    assert deployment_key not in repr(settings)
    assert deployment_key not in str(settings.model_dump())
    assert deployment_key not in settings.model_dump_json()


def test_realtime_presence_bounds_are_independent_of_execution(
    monkeypatch: pytest.MonkeyPatch,  # pyright: ignore[reportCallIssue]
) -> None:
    monkeypatch.setenv("GRAFY_GRAPH_ROOM_HEARTBEAT_SECONDS", "3")

    realtime = RealtimeConfig(_env_file=None)  # pyright: ignore[reportCallIssue]
    hub = ProjectRoomHub.from_settings(realtime)

    assert realtime.graph_room_heartbeat_seconds == 3.0
    assert hub.heartbeat_seconds == 3.0


def test_trusted_egress_destinations_are_the_grants_the_workbench_dials_with(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """One variable: the section reads it, the workbench policy acts on it."""

    monkeypatch.setenv(
        TRUSTED_DESTINATIONS_ENVIRONMENT_VARIABLE,
        '["models.internal:11434", "10.0.0.0/8"]',
    )

    policy = workbench_egress_policy(EgressConfig(_env_file=None))  # pyright: ignore[reportCallIssue]

    assert policy.trusts_host("models.internal", 11434) is True
    assert policy.trusts_host("models.internal", 443) is False
    assert policy.trusts_address("10.20.30.40") is True
    assert policy.trusts_address("93.184.216.34") is False


@pytest.mark.parametrize(
    "entry",
    ["models.internal:http", "models.internal:99999", "[models.internal:11434"],
)
def test_a_malformed_trusted_egress_destination_names_the_variable_it_came_from(
    monkeypatch: pytest.MonkeyPatch,
    entry: str,
) -> None:
    """The grant list is read while the app starts, and says where it came from.

    The destination grammar belongs to `grafy_core.providers.egress`; the operator still
    needs to know which variable to fix, and a failure at startup is the only
    moment a malformed grant is cheap to report.
    """

    monkeypatch.setenv(TRUSTED_DESTINATIONS_ENVIRONMENT_VARIABLE, json.dumps([entry]))

    with pytest.raises(ValueError) as raised:
        workbench_egress_policy(EgressConfig(_env_file=None))  # pyright: ignore[reportCallIssue]

    assert TRUSTED_DESTINATIONS_ENVIRONMENT_VARIABLE in str(raised.value)
    assert entry in str(raised.value)


def test_dev_login_is_refused_in_production() -> None:
    with pytest.raises(ValidationError, match="GRAFY_AUTH_DEV_LOGIN"):
        Settings(
            app=AppConfig(environment="production", _env_file=None),  # pyright: ignore[reportCallIssue]
            auth=AuthConfig(auth_dev_login=True, _env_file=None),  # pyright: ignore[reportCallIssue]
        )


def test_catalog_config_binds_deployment_path(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "catalog.toml"
    path.write_text(
        '[defaults]\nworkspace_packs = ["maps"]\n'
        "[packs]\nlabel_studio = false\n"
        '[operators]\n"ocr.filter_tiff_jev" = false\n'
    )
    monkeypatch.setenv("GRAFY_CATALOG_CONFIG", str(path))

    config = Settings().catalog
    assert config.catalog_config == path
    overrides = config.load_overrides()
    assert overrides.defaults.workspace_packs == ["maps"]
    assert overrides.packs == {"label_studio": False}
    assert overrides.operators == {"ocr.filter_tiff_jev": False}
