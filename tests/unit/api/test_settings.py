"""Configuration sections, their environment binding, and the composed parent."""

import json
import re
from pathlib import Path

import pytest
from pydantic import SecretStr, ValidationError

from grafy_shared.config import (
    AgentsConfig,
    AppConfig,
    AuthConfig,
    CatalogConfig,
    EgressConfig,
    ExecutionConfig,
    FeedbackConfig,
    KeysConfig,
    ProviderCacheConfig,
    ProviderSecretsConfig,
    RealtimeConfig,
    StorageConfig,
    TilerConfig,
    UploadConfig,
)
from grafy_api.bootstrap.application import workbench_egress_policy
from grafy_api.realtime.hub import ProjectRoomHub
from grafy_api.shared.settings import Settings
from grafy_core.domain.identity import parse_oidc_domain_workspace_grants
from grafy_core.egress import TRUSTED_DESTINATIONS_ENVIRONMENT_VARIABLE

REPO_ROOT = Path(__file__).resolve().parents[3]

CONFIG_SECTIONS: tuple[
    type[
        AgentsConfig
        | AppConfig
        | AuthConfig
        | CatalogConfig
        | KeysConfig
        | ExecutionConfig
        | ProviderCacheConfig
        | ProviderSecretsConfig
        | RealtimeConfig
        | StorageConfig
        | TilerConfig
        | UploadConfig
        | EgressConfig
        | FeedbackConfig
    ],
    ...,
] = (
    AgentsConfig,
    AppConfig,
    AuthConfig,
    CatalogConfig,
    KeysConfig,
    ExecutionConfig,
    ProviderCacheConfig,
    ProviderSecretsConfig,
    RealtimeConfig,
    StorageConfig,
    TilerConfig,
    UploadConfig,
    EgressConfig,
    FeedbackConfig,
)


def test_no_setting_field_is_owned_by_more_than_one_section() -> None:
    # A field in two sections would bind one GRAFY_ variable twice and let one section
    # silently shadow another's value.
    owned = [name for section in CONFIG_SECTIONS for name in section.model_fields]

    assert len(owned) == len(set(owned)), "a field is owned by two sections"


def test_every_advertised_environment_variable_resolves_to_one_section() -> None:
    advertised = {
        match.group(1)
        for line in (REPO_ROOT / ".env.example").read_text().splitlines()
        for match in [re.match(r"\s*#?\s*(GRAFY_[A-Z0-9_]+)\s*=", line)]
        if match
    }
    owner_counts = {
        name: sum(
            1
            for section in CONFIG_SECTIONS
            if name.removeprefix("GRAFY_").lower() in section.model_fields
        )
        for name in advertised
    }

    assert {name for name, count in owner_counts.items() if count != 1} == set()


def test_no_section_uses_a_nested_environment_delimiter() -> None:
    # GRAFY_STORAGE_BUCKET would become GRAFY_STORAGE__BUCKET: an operator-visible
    # break paid for an internal refactor.
    for section in CONFIG_SECTIONS:
        assert section.model_config.get("env_nested_delimiter") is None
        assert section.model_config.get("env_prefix") == "GRAFY_"
        assert section.model_config.get("extra") == "ignore"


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


def test_default_workspace_does_not_reuse_legacy_data(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.chdir(tmp_path)  # pyright: ignore[reportCallIssue]
    legacy_workspace = tmp_path / ".notarius-artifacts" / "workbench"
    legacy_workspace.mkdir(parents=True)

    config = AppConfig(_env_file=None)  # pyright: ignore[reportCallIssue]

    assert config.workspace == Path(".grafy-artifacts/workbench")


# pyright: ignore[reportCallIssue]


def test_database_url_does_not_reuse_legacy_database(tmp_path: Path) -> None:  # pyright: ignore[reportCallIssue]
    legacy_database = tmp_path / "notarius.sqlite3"
    legacy_database.touch()

    config = AppConfig(_env_file=None, workspace=tmp_path)  # pyright: ignore[reportCallIssue]

    expected_database = (tmp_path / "grafy.sqlite3").resolve()
    assert config.resolved_database_url == f"sqlite+aiosqlite:///{expected_database}"


def test_map_max_concurrency_can_be_selected_from_the_environment(
    monkeypatch: pytest.MonkeyPatch,  # pyright: ignore[reportCallIssue]
) -> None:
    monkeypatch.setenv("GRAFY_MAP_MAX_CONCURRENCY", "7")

    assert ExecutionConfig(_env_file=None).map_max_concurrency == 7  # pyright: ignore[reportCallIssue]


# pyright: ignore[reportCallIssue]


def test_the_map_item_memo_is_on_and_can_be_switched_off_from_the_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    assert ExecutionConfig(_env_file=None).map_item_memo is True  # pyright: ignore[reportCallIssue]

    monkeypatch.setenv("GRAFY_MAP_ITEM_MEMO", "false")

    assert ExecutionConfig(_env_file=None).map_item_memo is False  # pyright: ignore[reportCallIssue]


def test_map_max_concurrency_must_be_positive() -> None:
    with pytest.raises(ValidationError):
        ExecutionConfig(_env_file=None, map_max_concurrency=0)  # pyright: ignore[reportCallIssue]


def test_project_computation_concurrency_can_be_selected_from_the_environment(
    monkeypatch: pytest.MonkeyPatch,  # pyright: ignore[reportCallIssue]
) -> None:
    monkeypatch.setenv("GRAFY_PROJECT_COMPUTATION_CONCURRENCY", "6")

    assert ExecutionConfig(_env_file=None).project_computation_concurrency == 6  # pyright: ignore[reportCallIssue]


# pyright: ignore[reportCallIssue]
@pytest.mark.parametrize("value", [0, 33])
def test_project_computation_concurrency_is_bounded(value: int) -> None:
    with pytest.raises(ValidationError):
        ExecutionConfig(_env_file=None, project_computation_concurrency=value)  # pyright: ignore[reportCallIssue]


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


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (
            "ops@example.org, second@example.org",
            ("ops@example.org", "second@example.org"),
        ),
        ("", ()),
    ],
    ids=["comma-separated", "empty-means-nobody"],
)
def test_operator_emails_parse_from_environment(
    monkeypatch: pytest.MonkeyPatch,
    raw: str,
    expected: tuple[str, ...],
) -> None:
    monkeypatch.setenv("GRAFY_OPERATOR_EMAILS", raw)

    config = AuthConfig(_env_file=None)  # pyright: ignore[reportCallIssue]

    assert config.operator_emails == expected


def test_oidc_domain_workspaces_treat_empty_environment_as_unset(
    monkeypatch: pytest.MonkeyPatch,  # pyright: ignore[reportCallIssue]
) -> None:
    monkeypatch.setenv("GRAFY_OIDC_DOMAIN_WORKSPACES", "")

    assert AuthConfig(_env_file=None).oidc_domain_workspaces == ()  # pyright: ignore[reportCallIssue]


def test_feedback_github_repository_and_token_are_required_together(
    monkeypatch: pytest.MonkeyPatch,  # pyright: ignore[reportCallIssue]
) -> None:
    monkeypatch.delenv("GRAFY_FEEDBACK_GITHUB_REPOSITORY", raising=False)
    monkeypatch.delenv("GRAFY_FEEDBACK_GITHUB_TOKEN", raising=False)

    monkeypatch.setenv("GRAFY_FEEDBACK_GITHUB_REPOSITORY", "octo/private")
    with pytest.raises(ValidationError, match="GRAFY_FEEDBACK_GITHUB"):
        FeedbackConfig(_env_file=None)  # pyright: ignore[reportCallIssue]

    monkeypatch.delenv("GRAFY_FEEDBACK_GITHUB_REPOSITORY")
    monkeypatch.setenv("GRAFY_FEEDBACK_GITHUB_TOKEN", "token")
    with pytest.raises(ValidationError, match="GRAFY_FEEDBACK_GITHUB"):
        FeedbackConfig(_env_file=None)  # pyright: ignore[reportCallIssue]

    monkeypatch.setenv("GRAFY_FEEDBACK_GITHUB_REPOSITORY", "octo/private")
    config = FeedbackConfig(_env_file=None)  # pyright: ignore[reportCallIssue]
    assert config.feedback_github_repository == "octo/private"
    assert config.feedback_github_token is not None
    assert config.feedback_github_token.get_secret_value() == "token"


def test_feedback_github_empty_strings_count_as_unset(
    monkeypatch: pytest.MonkeyPatch,  # pyright: ignore[reportCallIssue]
) -> None:
    monkeypatch.setenv("GRAFY_FEEDBACK_GITHUB_REPOSITORY", "")
    monkeypatch.setenv("GRAFY_FEEDBACK_GITHUB_TOKEN", "")

    config = FeedbackConfig(_env_file=None)  # pyright: ignore[reportCallIssue]

    assert config.feedback_github_repository is None
    assert config.feedback_github_token is None
    # An empty token next to a repository is one half set, so it is refused too.
    with pytest.raises(ValidationError, match="GRAFY_FEEDBACK_GITHUB"):
        FeedbackConfig(  # pyright: ignore[reportCallIssue]
            _env_file=None,  # pyright: ignore[reportCallIssue]
            feedback_github_repository="octo/private",
            feedback_github_token=SecretStr(""),
        )


def test_feedback_github_repository_must_be_an_owner_and_a_name() -> None:
    with pytest.raises(ValidationError):
        FeedbackConfig(  # pyright: ignore[reportCallIssue]
            _env_file=None,  # pyright: ignore[reportCallIssue]
            feedback_github_repository="not-a-repository",
            feedback_github_token=SecretStr("token"),
        )


def test_oidc_domain_workspaces_reject_malformed_grants() -> None:
    config = AuthConfig(_env_file=None, oidc_domain_workspaces="ihpan.edu.pl")  # pyright: ignore[reportCallIssue]

    with pytest.raises(ValueError, match="domain:slug"):
        parse_oidc_domain_workspace_grants(config.oidc_domain_workspaces)


# pyright: ignore[reportCallIssue]


def test_oidc_signing_algorithms_are_strictly_allowlisted() -> None:
    with pytest.raises(ValidationError):
        AuthConfig(_env_file=None, oidc_allowed_signing_algorithms=("none",))  # pyright: ignore[reportCallIssue]


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("oidc_client_id", ""),
        ("oidc_auth_wrapping_key", SecretStr("")),
        ("oidc_client_secret", SecretStr("")),
    ],
)
def test_oidc_configuration_rejects_empty_security_values(
    field: str,
    value: str | SecretStr,
) -> None:
    configured: dict[str, object] = {
        "oidc_issuer": "https://issuer.example.test",
        "oidc_client_id": "grafy-web",
        "oidc_auth_wrapping_key": SecretStr("wrapping-key"),
    }
    configured[field] = value

    with pytest.raises(ValidationError):
        AuthConfig.model_validate(configured)  # pyright: ignore[reportCallIssue]


def test_oidc_callback_url_joins_the_deployment_origin() -> None:
    config = AuthConfig(_env_file=None)  # pyright: ignore[reportCallIssue]

    assert (
        config.resolved_callback_url("https://grafy.example.test")
        == "https://grafy.example.test/api/v1/auth/oidc/callback"
    )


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


# pyright: ignore[reportCallIssue]
def test_agent_default_model_is_a_whole_choice_or_none() -> None:
    """Half a deployment default is not a default, and the missing part is named.

    A model name with no endpoint would dial api.openai.com by SDK accident, so the
    resolver refuses to guess and says which variable the operator still owes.
    """

    complete = AgentsConfig(
        _env_file=None,  # pyright: ignore[reportCallIssue]
        agent_default_base_url="https://models.internal/v1",
        agent_default_model="gpt-5-mini",
        agent_default_api_key=SecretStr("deployment-key"),
    )
    assert complete.is_configured
    assert complete.incomplete_default() is None

    # A private endpoint is a configuration the egress authority decides about, not here.
    assert complete.agent_default_base_url is not None
    assert complete.agent_default_base_url.host == "models.internal"

    no_model = AgentsConfig(
        _env_file=None,  # pyright: ignore[reportCallIssue]
        agent_default_base_url="https://models.internal/v1",
        agent_default_api_key=SecretStr("deployment-key"),
    )
    assert no_model.incomplete_default() == "GRAFY_AGENT_DEFAULT_MODEL"
    no_endpoint = AgentsConfig(
        _env_file=None,  # pyright: ignore[reportCallIssue]
        agent_default_model="gpt-5-mini",
        agent_default_api_key=SecretStr("deployment-key"),
    )
    assert no_endpoint.incomplete_default() == "GRAFY_AGENT_DEFAULT_BASE_URL"
    empty_key = AgentsConfig(
        _env_file=None,  # pyright: ignore[reportCallIssue]
        agent_default_base_url="https://models.internal/v1",
        agent_default_model="gpt-5-mini",
        agent_default_api_key=SecretStr("   "),
    )
    assert empty_key.incomplete_default() == "GRAFY_AGENT_DEFAULT_API_KEY"


@pytest.mark.parametrize(
    ("endpoint", "refusal"),
    [
        ("https://user:hunter2@models.example/v1", "embedded credentials"),
        ("https://models.example/v1?key=leak", "query-free service endpoint"),
        ("ftp://models.example/v1", "URL scheme"),
    ],
)
def test_a_malformed_agent_default_endpoint_is_refused_at_startup(
    endpoint: str, refusal: str
) -> None:
    """A wrong default fails the process that was configured wrong, and says so."""

    with pytest.raises(ValidationError, match=refusal):
        AgentsConfig(  # pyright: ignore[reportCallIssue]
            _env_file=None,  # pyright: ignore[reportCallIssue]
            agent_default_base_url=endpoint,
        )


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


def test_command_hmac_key_is_redacted_and_resolved() -> None:
    hmac_key = "sensitive-command-hmac-key"
    keys = KeysConfig(
        _env_file=None,  # pyright: ignore[reportCallIssue]
        command_hmac_key=SecretStr(hmac_key),
        command_hmac_key_version=2,  # pyright: ignore[reportCallIssue]
    )

    assert keys.resolved_command_hmac_key() == hmac_key.encode("utf-8")
    assert keys.command_hmac_key_version == 2
    assert hmac_key not in repr(keys)
    assert hmac_key not in keys.model_dump_json()  # pyright: ignore[reportCallIssue]


def test_command_hmac_key_fails_closed_when_missing() -> None:
    keys = KeysConfig(_env_file=None, command_hmac_key=None)  # pyright: ignore[reportCallIssue]
    with pytest.raises(ValueError, match="GRAFY_COMMAND_HMAC_KEY"):
        keys.resolved_command_hmac_key()  # pyright: ignore[reportCallIssue]


def test_command_hmac_key_fails_closed_when_empty() -> None:
    keys = KeysConfig(_env_file=None, command_hmac_key=SecretStr(""))  # pyright: ignore[reportCallIssue]
    with pytest.raises(ValueError, match="is missing or empty"):
        keys.resolved_command_hmac_key()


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

    The destination grammar belongs to `grafy_core.egress`; the operator still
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
