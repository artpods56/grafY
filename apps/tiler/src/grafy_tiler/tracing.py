"""The tiler's half of a trace: its requests and its renders.

The API sends ``traceparent``, so these spans join the API's. The provider is passed
around instead of being registered globally, as in the API. See docs/adr/0039.
"""

import asyncio
from collections.abc import AsyncIterator, MutableMapping
from contextlib import asynccontextmanager
from typing import Any

from fastapi.telemetry import TelemetryConfig
from grafy_telemetry.export import batch_processor, otlp_destination
from grafy_telemetry.redaction import RedactingSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import SpanProcessor, TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor, SpanExporter
from opentelemetry.sdk.trace.sampling import ALWAYS_ON, ParentBased
from pydantic import SecretStr

from grafy_tiler.settings import Settings


class TilerTracing:
    """One app's tracer provider. It serves one lifespan."""

    def __init__(self, settings: Settings, span_exporter: SpanExporter | None) -> None:
        self._span_exporter = span_exporter
        self._destination = (
            None
            if span_exporter is not None
            else otlp_destination(
                endpoint=settings.otel_exporter_otlp_endpoint,
                headers=_revealed(settings.otel_exporter_otlp_headers),
                logfire_token=_revealed(settings.logfire_token),
            )
        )
        self.provider = TracerProvider(
            # The API already decided whether this trace is sampled.
            sampler=ParentBased(ALWAYS_ON),
            resource=Resource.create({"service.name": settings.otel_service_name}),
            shutdown_on_exit=False,
        )

    @asynccontextmanager
    async def running(self) -> AsyncIterator[None]:
        self.provider.add_span_processor(self._processor())
        try:
            yield
        finally:
            await asyncio.to_thread(self.provider.shutdown)

    def _processor(self) -> SpanProcessor:
        if self._destination is not None:
            return batch_processor(self._destination)
        assert self._span_exporter is not None
        return SimpleSpanProcessor(RedactingSpanExporter(self._span_exporter))


def build_tracing(
    settings: Settings, span_exporter: SpanExporter | None
) -> TilerTracing | None:
    """The app's tracing, or none. A test passes an exporter to switch it on."""

    if not settings.otel_enabled and span_exporter is None:
        return None
    return TilerTracing(settings, span_exporter)


def request_telemetry(tracing: TilerTracing | None) -> TelemetryConfig:
    """FastAPI's own request spans, and nothing else that it can send.

    ``auto_configure`` is refused even when tracing is off. Left out, FastAPI obeys
    ``FASTAPI_OTEL_AUTO_CONFIGURE`` and exports past the redaction.
    """

    return {
        "tracing": tracing is not None,
        "tracer_provider": None if tracing is None else tracing.provider,
        "metrics": False,
        "logs": False,
        "operation_spans": False,
        "auto_configure": False,
        "exclude": _is_health_probe,
    }


def _is_health_probe(scope: MutableMapping[str, Any]) -> bool:
    return scope.get("path") == "/health"


def _revealed(secret: SecretStr | None) -> str | None:
    return None if secret is None else secret.get_secret_value()
