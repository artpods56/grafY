"""Configuration sections and their environment bindings."""

import re
from pathlib import Path

import pytest
from grafy_shared.config import (
    AppConfig,
    AuthConfig,
    CatalogConfig,
    CodeExecutionConfig,
    EgressConfig,
    ExecutionConfig,
    FeedbackConfig,
    KeysConfig,
    ObservabilityConfig,
    ProviderCacheConfig,
    ProviderSecretsConfig,
    RealtimeConfig,
    StorageConfig,
    TilerConfig,
    UploadConfig,
)
from pydantic import SecretStr, ValidationError

REPO_ROOT = Path(__file__).resolve().parents[4]

CONFIG_SECTIONS: tuple[
    type[
        AppConfig
        | AuthConfig
        | CatalogConfig
        | CodeExecutionConfig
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
        | ObservabilityConfig
    ],
    ...,
] = (
    AppConfig,
    AuthConfig,
    CatalogConfig,
    CodeExecutionConfig,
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
    ObservabilityConfig,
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


def test_default_workspace_does_not_reuse_legacy_data(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.chdir(tmp_path)  # pyright: ignore[reportCallIssue]
    legacy_workspace = tmp_path / ".notarius-artifacts" / "workbench"
    legacy_workspace.mkdir(parents=True)

    config = AppConfig(_env_file=None)  # pyright: ignore[reportCallIssue]

    assert config.workspace == Path(".grafy-artifacts/workbench")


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


@pytest.mark.parametrize("value", [0, 33])
def test_project_computation_concurrency_is_bounded(value: int) -> None:
    with pytest.raises(ValidationError):
        ExecutionConfig(_env_file=None, project_computation_concurrency=value)  # pyright: ignore[reportCallIssue]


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


def test_oidc_stale_if_error_windows_default_to_a_day_and_an_hour() -> None:
    config = AuthConfig(_env_file=None)  # pyright: ignore[reportCallIssue]

    assert config.oidc_discovery_stale_if_error_seconds == 86400
    assert config.oidc_jwks_stale_if_error_seconds == 3600


def test_oidc_stale_if_error_windows_can_be_switched_off_from_the_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("GRAFY_OIDC_DISCOVERY_STALE_IF_ERROR_SECONDS", "0")
    monkeypatch.setenv("GRAFY_OIDC_JWKS_STALE_IF_ERROR_SECONDS", "0")

    config = AuthConfig(_env_file=None)  # pyright: ignore[reportCallIssue]

    assert config.oidc_discovery_stale_if_error_seconds == 0
    assert config.oidc_jwks_stale_if_error_seconds == 0


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("oidc_discovery_stale_if_error_seconds", -1),
        ("oidc_discovery_stale_if_error_seconds", 604801),
        ("oidc_jwks_stale_if_error_seconds", -1),
        ("oidc_jwks_stale_if_error_seconds", 86401),
    ],
)
def test_oidc_stale_if_error_windows_are_bounded(name: str, value: int) -> None:
    with pytest.raises(ValidationError):
        AuthConfig.model_validate({name: value})


def test_oidc_callback_url_joins_the_deployment_origin() -> None:
    config = AuthConfig(_env_file=None)  # pyright: ignore[reportCallIssue]

    assert (
        config.resolved_callback_url("https://grafy.example.test")
        == "https://grafy.example.test/api/v1/auth/oidc/callback"
    )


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


def test_a_standard_destination_is_read_but_does_not_enable_tracing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("GRAFY_OTEL_ENABLED", raising=False)
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://localhost:4318")
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_HEADERS", "x-key=planted")
    monkeypatch.setenv("OTEL_SERVICE_NAME", "grafy-staging")
    region = "eu"
    token = f"pylf_v1_{region}_planted"
    monkeypatch.setenv("LOGFIRE_TOKEN", token)

    config = ObservabilityConfig(_env_file=None)  # pyright: ignore[reportCallIssue]

    assert config.otel_enabled is False
    assert config.otel_exporter_otlp_endpoint == "http://localhost:4318"
    assert config.otel_service_name == "grafy-staging"
    assert config.logfire_token == SecretStr(token)
    assert "planted" not in repr(config)


def test_an_empty_tracing_variable_counts_as_unset(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LOGFIRE_TOKEN", "")
    monkeypatch.setenv("OTEL_SERVICE_NAME", "")

    config = ObservabilityConfig(_env_file=None)  # pyright: ignore[reportCallIssue]

    assert config.logfire_token is None
    assert config.otel_service_name == "grafy-api"


def test_tracing_settings_can_be_constructed_by_field_name() -> None:
    config = ObservabilityConfig(
        otel_enabled=True,
        otel_exporter_otlp_endpoint="http://collector:4318",
        logfire_token=SecretStr("pylf_v1_us_x"),
    )

    assert config.otel_enabled is True
    assert config.otel_exporter_otlp_endpoint == "http://collector:4318"
    assert config.logfire_token == SecretStr("pylf_v1_us_x")


def test_python_environments_replace_the_deployment_allowlist(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("GRAFY_CODE_EXECUTION_ENABLED", "true")
    monkeypatch.setenv(
        "GRAFY_CODE_EXECUTION_ENVIRONMENTS",
        '{"research":{"title":"Research","image":"approved:1","max_cpus":0.5}}',
    )

    section = CodeExecutionConfig()

    assert section.code_execution_enabled
    assert list(section.code_execution_environments) == ["research"]
    assert section.code_execution_environments["research"].max_cpus == 0.5


@pytest.mark.parametrize(
    ("local", "host", "message"),
    [
        (
            None,
            "/srv/runs",
            "GRAFY_CODE_EXECUTION_STAGING_HOST_DIR requires GRAFY_CODE_EXECUTION_STAGING_DIR",
        ),
        ("relative", None, "absolute"),
        ("/runs", "relative", "absolute"),
        ("/runs,unsafe", None, "commas"),
        ("/runs", "/srv/runs,unsafe", "commas"),
    ],
)
def test_invalid_python_staging_directories_are_rejected(
    local: str | None, host: str | None, message: str
) -> None:
    with pytest.raises(ValidationError, match=message):
        CodeExecutionConfig(
            code_execution_staging_dir=Path(local) if local else None,
            code_execution_staging_host_dir=Path(host) if host else None,
        )


def test_python_staging_paths_bind_from_the_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("GRAFY_CODE_EXECUTION_STAGING_DIR", "/runs")
    monkeypatch.setenv("GRAFY_CODE_EXECUTION_STAGING_HOST_DIR", "/srv/runs")
    monkeypatch.delenv("GRAFY_CODE_EXECUTION_ENVIRONMENTS", raising=False)

    section = CodeExecutionConfig()

    assert section.code_execution_staging_dir == Path("/runs")
    assert section.code_execution_staging_host_dir == Path("/srv/runs")
    assert "matplotlib" in section.code_execution_environments["data-science"].packages
