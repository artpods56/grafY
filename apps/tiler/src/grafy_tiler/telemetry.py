"""Opt-in OpenTelemetry tracing for the tiler.

The API sends a W3C ``traceparent`` with every tiler request; with tracing on, the tiler
continues that trace, so one trace reads ``api -> tiler`` end to end. With neither an OTLP
endpoint nor a Logfire token configured (the default) nothing is built, nothing is
exported and no connection is opened. The variables are the same standard ones the API
reads, so one environment file configures both. See
``docs/adr/0031-observability-is-opt-in-opentelemetry.md``.

Like the API, the tiler never registers a process-global provider: the provider is
handed to the instrumentor and to ``tracer`` below.
"""

import re
from dataclasses import dataclass

from fastapi import FastAPI
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
from opentelemetry.sdk.resources import SERVICE_NAME, Resource
from opentelemetry.sdk.trace import ReadableSpan, SpanProcessor, TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.sdk.trace.sampling import ParentBased, TraceIdRatioBased
from opentelemetry.trace import NoOpTracerProvider, Status, Tracer
from opentelemetry.trace import TracerProvider as ApiTracerProvider
from pydantic import AliasChoices, Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict

SERVICE = "grafy-tiler"
LOGFIRE_OTLP_ENDPOINT = "https://logfire-api.pydantic.dev"
_EXPORT_TIMEOUT_SECONDS = 10

_NO_OP: ApiTracerProvider = NoOpTracerProvider()
_provider: ApiTracerProvider = _NO_OP


class ObservabilitySettings(BaseSettings):
    """The standard ``OTEL_*`` and ``LOGFIRE_TOKEN`` variables, not ``TILER_*``."""

    model_config = SettingsConfigDict(
        extra="ignore", frozen=True, env_ignore_empty=True, env_prefix=""
    )

    endpoint: str | None = Field(
        default=None, validation_alias=AliasChoices("OTEL_EXPORTER_OTLP_ENDPOINT")
    )
    headers: SecretStr | None = Field(
        default=None, validation_alias=AliasChoices("OTEL_EXPORTER_OTLP_HEADERS")
    )
    logfire_token: SecretStr | None = Field(
        default=None, validation_alias=AliasChoices("LOGFIRE_TOKEN")
    )
    sdk_disabled: bool = Field(
        default=False, validation_alias=AliasChoices("OTEL_SDK_DISABLED")
    )
    sampler_ratio: float = Field(
        default=1.0,
        ge=0,
        le=1,
        validation_alias=AliasChoices("GRAFY_OTEL_TRACES_SAMPLER_RATIO"),
    )

    @property
    def otlp_endpoint(self) -> str | None:
        if self.sdk_disabled:
            return None
        if self.endpoint is not None:
            return self.endpoint.rstrip("/")
        if self.logfire_token is not None:
            return LOGFIRE_OTLP_ENDPOINT
        return None

    @property
    def otlp_headers(self) -> dict[str, str]:
        headers: dict[str, str] = {}
        if self.headers is not None:
            for pair in self.headers.get_secret_value().split(","):
                name, separator, value = pair.partition("=")
                if separator and name.strip():
                    headers[name.strip()] = value.strip()
        # The token goes to Logfire only, never to a collector of the operator's own.
        if (
            self.logfire_token is not None
            and self.endpoint is None
            and not any(name.lower() == "authorization" for name in headers)
        ):
            headers["Authorization"] = self.logfire_token.get_secret_value()
        return headers


_TYPE_NAME = re.compile(r"[A-Za-z_][\w.]*")


class _ErrorScrubber(SpanProcessor):
    """Strips what the instrumentor records about a failure beyond its type.

    The FastAPI instrumentation records an unhandled exception with its message. The SDK
    has no public way to edit a finished span, so this reaches into it; register it
    before the exporting processor. The tests fail if an SDK upgrade stops it working.
    """

    def on_end(self, span: ReadableSpan) -> None:
        span._events = tuple(  # pyright: ignore[reportPrivateUsage]
            event for event in span.events if event.name != "exception"
        )
        description = span.status.description
        if description is not None and not _TYPE_NAME.fullmatch(description):
            span._status = Status(  # pyright: ignore[reportPrivateUsage]
                span.status.status_code
            )


def new_provider(
    processor: SpanProcessor, *, sampler_ratio: float = 1.0
) -> TracerProvider:
    """A provider whose spans are scrubbed of failure text before ``processor`` sees them."""
    provider = TracerProvider(
        resource=Resource.create({SERVICE_NAME: SERVICE}),
        sampler=ParentBased(TraceIdRatioBased(sampler_ratio)),
    )
    provider.add_span_processor(_ErrorScrubber())
    provider.add_span_processor(processor)
    return provider


def tracer(name: str) -> Tracer:
    """A tracer that is a no-op until a ``Telemetry`` is installed."""
    return _provider.get_tracer(name)


@dataclass(slots=True)
class Telemetry:
    provider: TracerProvider

    def instrument_app(self, app: FastAPI) -> None:
        FastAPIInstrumentor.instrument_app(
            app,
            tracer_provider=self.provider,
            excluded_urls="/health$",
            exclude_spans=["receive", "send"],
        )

    def install(self) -> None:
        global _provider
        _provider = self.provider

    def uninstall(self, app: FastAPI) -> None:
        global _provider
        _provider = _NO_OP
        FastAPIInstrumentor.uninstrument_app(app)
        self.provider.shutdown()


def create_telemetry(settings: ObservabilitySettings | None = None) -> Telemetry | None:
    """The telemetry the environment asks for, or ``None`` when it asks for none."""
    resolved = settings if settings is not None else ObservabilitySettings()
    endpoint = resolved.otlp_endpoint
    if endpoint is None:
        return None
    provider = new_provider(
        BatchSpanProcessor(
            OTLPSpanExporter(
                endpoint=f"{endpoint}/v1/traces",
                headers=resolved.otlp_headers,
                timeout=_EXPORT_TIMEOUT_SECONDS,
            )
        ),
        sampler_ratio=resolved.sampler_ratio,
    )
    return Telemetry(provider=provider)
