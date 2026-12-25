"""Build the API's tracing and run it for the length of one lifespan."""

import asyncio
import logging
from collections.abc import AsyncIterator, Iterator, MutableMapping, Sequence
from contextlib import asynccontextmanager, contextmanager
from typing import Any

import httpx
from fastapi import FastAPI
from grafy_shared.config import ObservabilityConfig
from grafy_telemetry.export import batch_processor, otlp_destination
from grafy_telemetry.redaction import RedactingSpanExporter
from opentelemetry import propagate
from opentelemetry.context import Context, get_current
from opentelemetry.instrumentation.asgi import (  # pyright: ignore[reportMissingTypeStubs]
    OpenTelemetryMiddleware,
)
from opentelemetry.instrumentation.httpx import (
    HTTPX2ClientInstrumentor,
    HTTPXClientInstrumentor,
    RequestInfo,
)
from opentelemetry.instrumentation.sqlalchemy import (  # pyright: ignore[reportMissingTypeStubs]
    SQLAlchemyInstrumentor,
)
from opentelemetry.propagators.textmap import (
    CarrierT,
    Getter,
    Setter,
    TextMapPropagator,
    default_getter,
    default_setter,
)
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import SpanProcessor, TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor, SpanExporter
from opentelemetry.sdk.trace.sampling import (
    Decision,
    ParentBased,
    Sampler,
    SamplingResult,
    TraceIdRatioBased,
)
from opentelemetry.trace import Link, Span, SpanKind, TraceState, get_current_span
from opentelemetry.util.http import sanitize_method
from opentelemetry.util.types import Attributes
from pydantic import SecretStr
from sqlalchemy.ext.asyncio import AsyncEngine

from grafy_api.shared.tracing import use_tracer_provider

logger = logging.getLogger(__name__)

# Probes are noise. A room is one request that lasts for hours: it gets a span for
# opening and one per command from its own router.
_UNTRACED_URLS = r"/health$,/ready$,/projects/[^/]+/room$"


class ApplicationTracing:
    """One app's tracer provider. It serves one lifespan, like the app's database."""

    def __init__(
        self,
        config: ObservabilityConfig,
        *,
        environment: str,
        span_exporter: SpanExporter | None = None,
    ) -> None:
        self._span_exporter = span_exporter
        # Resolved before anything starts, so an unusable destination refuses startup.
        self._destination = (
            None
            if span_exporter is not None
            else otlp_destination(
                endpoint=config.otel_exporter_otlp_endpoint,
                headers=_revealed(config.otel_exporter_otlp_headers),
                logfire_token=_revealed(config.logfire_token),
            )
        )
        self._provider = TracerProvider(
            sampler=_SkipOrphanedClientSpans(
                ParentBased(TraceIdRatioBased(config.otel_sample_ratio))
            ),
            resource=Resource.create(
                {
                    "service.name": config.otel_service_name,
                    "deployment.environment.name": environment,
                }
            ),
            shutdown_on_exit=False,
        )

    def add_middleware(self, application: FastAPI) -> None:
        """Trace requests. Add this last: the last middleware added runs first."""

        application.add_middleware(
            OpenTelemetryMiddleware,
            tracer_provider=self._provider,
            default_span_details=_request_span_details,
            excluded_urls=_UNTRACED_URLS,
            exclude_spans=["receive", "send"],
        )

    @asynccontextmanager
    async def running(self, engine: AsyncEngine) -> AsyncIterator[None]:
        """Export spans until the block ends, then flush them and undo every patch."""

        # Batch export starts a thread, so it starts here and not in create_app().
        self._provider.add_span_processor(self._processor())
        try:
            HTTPXClientInstrumentor().instrument(
                tracer_provider=self._provider, async_request_hook=_name_server
            )
            HTTPX2ClientInstrumentor().instrument(
                tracer_provider=self._provider, async_request_hook=_name_server
            )
            SQLAlchemyInstrumentor().instrument(
                engine=engine.sync_engine, tracer_provider=self._provider
            )
            if self._destination is not None:
                logger.info("tracing_enabled url=%s", self._destination.traces_url)
            with use_tracer_provider(self._provider):
                yield
        finally:
            SQLAlchemyInstrumentor().uninstrument()
            HTTPX2ClientInstrumentor().uninstrument()
            HTTPXClientInstrumentor().uninstrument()
            await asyncio.to_thread(self._provider.shutdown)

    def _processor(self) -> SpanProcessor:
        if self._destination is not None:
            return batch_processor(self._destination)
        assert self._span_exporter is not None
        return SimpleSpanProcessor(RedactingSpanExporter(self._span_exporter))


def build_tracing(
    config: ObservabilityConfig,
    *,
    environment: str,
    span_exporter: SpanExporter | None = None,
) -> ApplicationTracing | None:
    """The app's tracing, or none. A test passes an exporter to switch it on."""

    if not config.otel_enabled and span_exporter is None:
        return None
    return ApplicationTracing(
        config, environment=environment, span_exporter=span_exporter
    )


@contextmanager
def ignoring_trace_context() -> Iterator[None]:
    """Take no trace context from callers until the block ends.

    Needed with tracing off too. The MCP SDK reads a caller's ``traceparent``
    through the global propagator, and those ids would reach the logs and the tiler.
    """

    previous = propagate.get_global_textmap()
    propagate.set_global_textmap(_NoPropagation())
    try:
        yield
    finally:
        propagate.set_global_textmap(previous)


class _SkipOrphanedClientSpans(Sampler):
    """Drop a query or outbound call that belongs to no traced operation.

    A room's heartbeat revalidates membership every few seconds, and periodic
    cleanup and readiness probes query too. Each would be a trace of its own.
    """

    def __init__(self, sampler: Sampler) -> None:
        self._sampler = sampler

    def should_sample(
        self,
        parent_context: Context | None,
        trace_id: int,
        name: str,
        kind: SpanKind | None = None,
        attributes: Attributes = None,
        links: Sequence[Link] | None = None,
        trace_state: TraceState | None = None,
    ) -> SamplingResult:
        parent = get_current_span(parent_context).get_span_context()
        if kind is SpanKind.CLIENT and not parent.is_valid:
            return SamplingResult(Decision.DROP)
        return self._sampler.should_sample(
            parent_context, trace_id, name, kind, attributes, links, trace_state
        )

    def get_description(self) -> str:
        return f"SkipOrphanedClientSpans({self._sampler.get_description()})"


class _NoPropagation(TextMapPropagator):
    """Take no trace context from callers and give none to providers.

    The httpx instrumentation sends the global propagator's headers to every host
    that a node names, and a public caller could choose its own trace id. HttpTiler
    sends the context itself. CompositePropagator([]) does not do this job: its
    extract() returns None, which fails every request.
    """

    def extract(
        self,
        carrier: CarrierT,
        context: Context | None = None,
        getter: Getter[CarrierT] = default_getter,
    ) -> Context:
        return get_current() if context is None else context

    def inject(
        self,
        carrier: CarrierT,
        context: Context | None = None,
        setter: Setter[CarrierT] = default_setter,
    ) -> None:
        return None

    @property
    def fields(self) -> set[str]:
        return set()


def _request_span_details(
    scope: MutableMapping[str, Any],
) -> tuple[str, dict[str, Any]]:
    # The path is not known to be safe until the router has matched it.
    return sanitize_method(str(scope.get("method", ""))), {}


async def _name_server(span: Span, request: RequestInfo) -> None:
    # The pinned transports dial an address, so the URL no longer has the name.
    host = httpx.Headers(request.headers).get("host")
    if host is None:
        return
    try:
        name = httpx.URL(f"//{host}").host
    except (httpx.InvalidURL, ValueError):
        # An exception here would fail the call that is being traced.
        return
    span.set_attribute("server.address", name)


def _revealed(secret: SecretStr | None) -> str | None:
    return None if secret is None else secret.get_secret_value()
