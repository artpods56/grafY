"""Opt-in trace export to an OpenTelemetry collector or Logfire.

Tracing is off unless an operator names a destination: an OTLP endpoint, or a Logfire
write token. With neither, the API installs no exporter and opens no connection. The
variables keep their standard names (``OTEL_*``, ``LOGFIRE_TOKEN``) instead of taking the
``GRAFY_`` prefix, so an operator's existing collector configuration works unchanged.
See ``docs/adr/0031-observability-is-opt-in-opentelemetry.md``.
"""

from typing import ClassVar, Literal, Self

from pydantic import AliasChoices, Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

from grafy_shared.config.base import SECTION_SETTINGS

LOGFIRE_OTLP_ENDPOINT = "https://logfire-api.pydantic.dev"


class ObservabilityConfig(BaseSettings):
    model_config: ClassVar[SettingsConfigDict] = {
        **SECTION_SETTINGS,
        "env_ignore_empty": True,
        "populate_by_name": True,
    }

    # The collector's base URL. The exporter appends `/v1/traces`.
    otel_exporter_otlp_endpoint: str | None = Field(
        default=None,
        validation_alias=AliasChoices("OTEL_EXPORTER_OTLP_ENDPOINT"),
    )
    # `key=value,key=value` headers for the collector. Secret: it usually carries a token.
    otel_exporter_otlp_headers: SecretStr | None = Field(
        default=None,
        validation_alias=AliasChoices("OTEL_EXPORTER_OTLP_HEADERS"),
    )
    # A Logfire write token. Logfire is an OTLP backend here, not an SDK.
    logfire_token: SecretStr | None = Field(
        default=None,
        validation_alias=AliasChoices("LOGFIRE_TOKEN"),
    )
    # The standard kill switch: it wins over every destination above.
    otel_sdk_disabled: bool = Field(
        default=False,
        validation_alias=AliasChoices("OTEL_SDK_DISABLED"),
    )
    # Fraction of new traces recorded. A parent's decision always wins.
    otel_traces_sampler_ratio: float = Field(
        default=1.0,
        ge=0,
        le=1,
        validation_alias=AliasChoices("GRAFY_OTEL_TRACES_SAMPLER_RATIO"),
    )
    otel_exporter_otlp_protocol: Literal["http/protobuf"] = Field(
        default="http/protobuf",
        validation_alias=AliasChoices("OTEL_EXPORTER_OTLP_PROTOCOL"),
    )

    @model_validator(mode="after")
    def _validate_destination(self) -> Self:
        endpoint = self.otel_exporter_otlp_endpoint
        if endpoint is not None and not endpoint.startswith(("http://", "https://")):
            raise ValueError("OTEL_EXPORTER_OTLP_ENDPOINT must be an http(s) URL")
        return self

    @property
    def enabled(self) -> bool:
        """Whether any destination is configured and the kill switch is not thrown."""
        return not self.otel_sdk_disabled and self.otlp_endpoint is not None

    @property
    def otlp_endpoint(self) -> str | None:
        """The collector base URL, or Logfire's when only its token is set."""
        if self.otel_exporter_otlp_endpoint is not None:
            return self.otel_exporter_otlp_endpoint.rstrip("/")
        if self.logfire_token is not None:
            return LOGFIRE_OTLP_ENDPOINT
        return None

    @property
    def otlp_headers(self) -> dict[str, str]:
        """Exporter headers: the operator's, plus Logfire's token when it is set."""
        headers: dict[str, str] = {}
        raw = self.otel_exporter_otlp_headers
        if raw is not None:
            for pair in raw.get_secret_value().split(","):
                name, separator, value = pair.partition("=")
                if separator and name.strip():
                    headers[name.strip()] = value.strip()
        # The token goes to Logfire only: with an endpoint of the operator's own it is
        # never sent, so keeping it in the environment cannot leak it to a collector.
        if (
            self.logfire_token is not None
            and self.otel_exporter_otlp_endpoint is None
            and not any(name.lower() == "authorization" for name in headers)
        ):
            headers["Authorization"] = self.logfire_token.get_secret_value()
        return headers
