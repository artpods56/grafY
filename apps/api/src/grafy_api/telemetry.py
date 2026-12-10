"""Installs OpenTelemetry tracing when an operator has configured a destination.

``create_telemetry`` returns ``None`` unless ``ObservabilityConfig`` names an OTLP
endpoint or a Logfire token: no provider, no exporter, no instrumentor, no network.
Logfire is an OTLP backend here, not an SDK (ADR 0031).

Nothing here is registered through the process-global OpenTelemetry provider. The
provider is handed to each instrumentor and to ``grafy_api.tracing``, so a library that
uses the global provider stays silent.
"""

import re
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
from opentelemetry.sdk.trace import ReadableSpan, SpanProcessor, TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor
from opentelemetry.sdk.trace.sampling import ParentBased, TraceIdRatioBased
from opentelemetry.trace import Span as ApiSpan
from opentelemetry.trace import Status
from opentelemetry.trace.propagation.tracecontext import TraceContextTextMapPropagator
from pydantic import HttpUrl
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
            # One request at a time: the next one must be allowed afresh.
            _propagate_here.set(False)
            self._trace_context.inject(carrier, context, setter)

    @property
    def fields(self) -> set[str]:
        return self._trace_context.fields


_TYPE_NAME = re.compile(r"[A-Za-z_][\w.]*")


class _ErrorScrubber(SpanProcessor):
    """Strips what the auto-instrumentors record about a failure beyond its type.

    FastAPI and httpx record the exception with its message, and SQLAlchemy puts
    ``str(exception)`` in the status; a database error can quote a row's values and a
    handler's error can quote the document it read. The SDK has no public way to edit a
    finished span, so this reaches into it. It must be registered before the exporting
    processor, and the tests fail if an SDK upgrade stops this working.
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
    # (host, port) pairs that receive `traceparent`; everything else is traced but not
    # told our ids. The host is as httpx reports it, so an IPv6 address has no brackets.
    propagate_to: frozenset[tuple[str, int]] = frozenset()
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
        try:
            install_tracer_provider(self.provider)
            self._previous_propagator = propagate.get_global_textmap()
            propagate.set_global_textmap(_DestinationPropagator())
            httpx_instrumentor = HTTPXClientInstrumentor()
            httpx_instrumentor.instrument(
                tracer_provider=self.provider,
                request_hook=self._request_hook,
                async_request_hook=self._async_request_hook,
            )
            self._httpx = httpx_instrumentor
            sqlalchemy_instrumentor = SQLAlchemyInstrumentor()
            sqlalchemy_instrumentor.instrument(
                engine=engine,
                tracer_provider=self.provider,
                enable_commenter=False,
            )
            self._sqlalchemy = sqlalchemy_instrumentor
        except BaseException:
            # Whatever was installed must not outlive a startup that did not finish.
            self.uninstall()
            raise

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
        url = request.url
        port = (
            url.port if url.port is not None else (443 if url.scheme == "https" else 80)
        )
        _propagate_here.set((url.host, port) in self.propagate_to)

    async def _async_request_hook(self, span: ApiSpan, request: Any) -> None:
        self._request_hook(span, request)


def create_telemetry(
    config: ObservabilityConfig, *, tiler_url: HttpUrl | None
) -> Telemetry | None:
    """The telemetry the configuration asks for, or ``None`` when it asks for none."""
    endpoint = config.otlp_endpoint
    if not config.enabled or endpoint is None:
        return None
    provider = new_provider(
        BatchSpanProcessor(
            OTLPSpanExporter(
                endpoint=f"{endpoint}/v1/traces",
                headers=config.otlp_headers,
                timeout=_SPAN_EXPORT_TIMEOUT_SECONDS,
            )
        ),
        sampler_ratio=config.otel_traces_sampler_ratio,
    )
    propagate_to: frozenset[tuple[str, int]] = frozenset()
    if tiler_url is not None and tiler_url.host is not None:
        # pydantic keeps the brackets of an IPv6 host; httpx does not.
        host = tiler_url.host.strip("[]")
        propagate_to = frozenset({(host, tiler_url.port or 80)})
    return Telemetry(provider=provider, propagate_to=propagate_to)
