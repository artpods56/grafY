"""Installs OpenTelemetry tracing when an operator has configured a destination.

``create_telemetry`` returns ``None`` unless ``ObservabilityConfig`` names an OTLP
endpoint or a Logfire token: no provider, no exporter, no instrumentor, no network.
Logfire is an OTLP backend here, not an SDK (ADR 0031).

Nothing here is registered through the process-global OpenTelemetry provider. The
provider is handed to each instrumentor and to ``grafy_api.tracing``, so a library that
uses the global provider stays silent.
"""

from collections.abc import Mapping
from contextvars import ContextVar
from dataclasses import dataclass, field
from typing import Any

from fastapi import FastAPI
from grafy_shared.config import ObservabilityConfig
from opentelemetry import propagate
from opentelemetry.context import Context
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor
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
from opentelemetry.sdk.resources import SERVICE_NAME, Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.sdk.trace.sampling import ParentBased, TraceIdRatioBased
from opentelemetry.trace import Span as ApiSpan
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator
from sqlalchemy.engine import Engine

from grafy_api.tracing import install_tracer_provider

SERVICE = "grafy-api"
# Paths that would only add noise: probes, and the long-lived room socket, whose
# commands get their own short spans instead of one span for the whole connection.
_EXCLUDED_URLS = "/health$,/ready$,/room$"
_URL_ATTRIBUTES = ("http.url", "url.full", "http.target")
# The caller's address is personal data and answers no question a trace is for.
_CLIENT_ADDRESS_ATTRIBUTES = (
    "net.peer.ip",
    "http.client_ip",
    "client.address",
    "network.peer.address",
)
_SPAN_EXPORT_TIMEOUT_SECONDS = 10

# Whether the request the httpx instrumentor is about to send may carry `traceparent`.
# The httpx hook decides it for the destination, and the propagator reads it.
_propagate_here: ContextVar[bool] = ContextVar("grafy_propagate_trace", default=False)


class _DestinationPropagator(TextMapPropagator):
    """W3C trace context, injected only where the httpx hook allowed it.

    Provider calls (OpenAI, Mistral, Reducto, an operator's model host) must not learn our
    trace ids; the tiler is the one service whose spans join ours.
    """

    def __init__(self) -> None:
        self._trace_context = TraceContextTextMapPropagator()

    def extract(
        self,
        carrier: CarrierT,
        context: Context | None = None,
        getter: Getter[CarrierT] = default_getter,
    ) -> Context:
        return self._trace_context.extract(carrier, context, getter)

    def inject(
        self,
        carrier: CarrierT,
        context: Context | None = None,
        setter: Setter[CarrierT] = default_setter,
    ) -> None:
        if _propagate_here.get():
            self._trace_context.inject(carrier, context, setter)

    @property
    def fields(self) -> set[str]:
        return self._trace_context.fields


def _without_query(url: str) -> str:
    return url.partition("?")[0]


def _scrub_url_attributes(span: ApiSpan) -> None:
    """Drop the query string: OIDC ``code``/``state`` and presigned URLs live there."""
    attributes: Mapping[str, Any] | None = getattr(span, "attributes", None)
    if not attributes:
        return
    for key in _CLIENT_ADDRESS_ATTRIBUTES:
        if key in attributes:
            span.set_attribute(key, "redacted")
    for key in _URL_ATTRIBUTES:
        value = attributes.get(key)
        if isinstance(value, str) and "?" in value:
            span.set_attribute(key, _without_query(value))
    query = attributes.get("url.query")
    if query is not None:
        span.set_attribute("url.query", "")


def _server_request_hook(span: ApiSpan, scope: dict[str, Any]) -> None:
    _scrub_url_attributes(span)


@dataclass(slots=True)
class Telemetry:
    """A live tracer provider and the instrumentors wired to it."""

    provider: TracerProvider
    # Hosts that receive `traceparent`. Everything else is traced but not told our ids.
    propagate_to_hosts: frozenset[str] = frozenset()
    _httpx: HTTPXClientInstrumentor | None = field(default=None, init=False)
    _sqlalchemy: SQLAlchemyInstrumentor | None = field(default=None, init=False)
    _previous_propagator: TextMapPropagator | None = field(default=None, init=False)
    _app: FastAPI | None = field(default=None, init=False)

    def instrument_app(self, app: FastAPI) -> None:
        """Trace every HTTP request of ``app``. Call before the app starts serving."""
        FastAPIInstrumentor.instrument_app(
            app,
            tracer_provider=self.provider,
            server_request_hook=_server_request_hook,
            excluded_urls=_EXCLUDED_URLS,
            # One span per request, not three more per response chunk.
            exclude_spans=["receive", "send"],
        )
        self._app = app

    def install(self, engine: Engine) -> None:
        """Start tracing httpx calls and database statements of ``engine``."""
        install_tracer_provider(self.provider)
        self._previous_propagator = propagate.get_global_textmap()
        propagate.set_global_textmap(_DestinationPropagator())
        self._httpx = HTTPXClientInstrumentor()
        self._httpx.instrument(
            tracer_provider=self.provider,
            request_hook=self._request_hook,
            async_request_hook=self._async_request_hook,
        )
        self._sqlalchemy = SQLAlchemyInstrumentor()
        self._sqlalchemy.instrument(
            engine=engine,
            tracer_provider=self.provider,
            enable_commenter=False,
        )

    def uninstall(self) -> None:
        """Stop instrumenting and flush what the exporter still holds."""
        if self._sqlalchemy is not None:
            self._sqlalchemy.uninstrument()
            self._sqlalchemy = None
        if self._httpx is not None:
            self._httpx.uninstrument()
            self._httpx = None
        if self._previous_propagator is not None:
            propagate.set_global_textmap(self._previous_propagator)
            self._previous_propagator = None
        if self._app is not None:
            FastAPIInstrumentor.uninstrument_app(self._app)
            self._app = None
        install_tracer_provider(None)
        self.provider.shutdown()

    def _request_hook(self, span: ApiSpan, request: Any) -> None:
        _scrub_url_attributes(span)
        _propagate_here.set(request.url.host in self.propagate_to_hosts)

    async def _async_request_hook(self, span: ApiSpan, request: Any) -> None:
        self._request_hook(span, request)


def create_telemetry(
    config: ObservabilityConfig, *, tiler_host: str | None
) -> Telemetry | None:
    """The telemetry the configuration asks for, or ``None`` when it asks for none."""
    endpoint = config.otlp_endpoint
    if not config.enabled or endpoint is None:
        return None
    provider = TracerProvider(
        resource=Resource.create({SERVICE_NAME: SERVICE}),
        sampler=ParentBased(TraceIdRatioBased(config.otel_traces_sampler_ratio)),
    )
    provider.add_span_processor(
        BatchSpanProcessor(
            OTLPSpanExporter(
                endpoint=f"{endpoint}/v1/traces",
                headers=config.otlp_headers,
                timeout=_SPAN_EXPORT_TIMEOUT_SECONDS,
            )
        )
    )
    return Telemetry(
        provider=provider,
        propagate_to_hosts=frozenset()
        if tiler_host is None
        else frozenset({tiler_host}),
    )
