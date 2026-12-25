"""Opt-in tracing: whether spans leave this process, and where they go.

Tracing is off until ``GRAFY_OTEL_ENABLED`` is true. The destination uses the names
every OpenTelemetry tool reads, and a shell or a container host may set those for
something else, so a destination on its own exports nothing.
"""

from typing import ClassVar

from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

from grafy_shared.config.base import SECTION_SETTINGS


class ObservabilityConfig(BaseSettings):
    model_config: ClassVar[SettingsConfigDict] = {
        **SECTION_SETTINGS,
        "env_ignore_empty": True,
        "hide_input_in_errors": True,
    }

    otel_enabled: bool = False
    otel_sample_ratio: float = Field(default=1.0, ge=0.0, le=1.0)

    # A validation alias replaces the GRAFY_ prefix, so these four are read under
    # their standard names. Each alias repeats the field name, which keeps
    # ObservabilityConfig(logfire_token=...) working in tests.
    otel_exporter_otlp_endpoint: str | None = Field(
        default=None, validation_alias="otel_exporter_otlp_endpoint"
    )
    otel_exporter_otlp_headers: SecretStr | None = Field(
        default=None, validation_alias="otel_exporter_otlp_headers"
    )
    otel_service_name: str = Field(
        default="grafy-api", min_length=1, validation_alias="otel_service_name"
    )
    logfire_token: SecretStr | None = Field(
        default=None, validation_alias="logfire_token"
    )
