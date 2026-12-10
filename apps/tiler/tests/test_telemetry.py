"""The tiler continues the API's trace, and is silent unless a destination is set."""

from collections.abc import Callable

import httpx
import pytest
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from grafy_tiler import telemetry as telemetry_module
from grafy_tiler.app import create_app
from grafy_tiler.settings import Settings
from grafy_tiler.telemetry import (
    ObservabilitySettings,
    Telemetry,
    create_telemetry,
    new_provider,
)
from tests.conftest import Writer

TRACE_ID = "4bf92f3577b34da6a3ce929d0e0e4736"
PARENT_ID = "00f067aa0ba902b7"


def _telemetry() -> tuple[Telemetry, InMemorySpanExporter]:
    exporter = InMemorySpanExporter()
    return Telemetry(provider=new_provider(SimpleSpanProcessor(exporter))), exporter


async def test_a_request_with_a_traceparent_continues_the_callers_trace(
    settings: Settings,
    auth: Callable[..., dict[str, str]],
    gray8: Writer,
) -> None:
    telemetry, exporter = _telemetry()
    app = create_app(settings, telemetry=telemetry)
    headers = {
        **auth(gray8().name),
        "traceparent": f"00-{TRACE_ID}-{PARENT_ID}-01",
    }

    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://tiler"
        ) as http,
    ):
        response = await http.get("/tiles/11/2/1.jpg", headers=headers)

    assert response.status_code == 200
    spans = {span.name: span for span in exporter.get_finished_spans()}
    server = next(span for span in spans.values() if span.kind.name == "SERVER")
    assert server.context is not None and server.parent is not None
    assert format(server.context.trace_id, "032x") == TRACE_ID
    assert format(server.parent.span_id, "016x") == PARENT_ID
    render = spans["tiler.render"]
    assert render.context is not None
    assert format(render.context.trace_id, "032x") == TRACE_ID
    assert render.parent is not None
    assert render.parent.span_id == server.context.span_id
    # The grant that authorizes the read is a credential: it is never a span attribute.
    recorded = " ".join(
        str(value)
        for span in spans.values()
        for value in (span.attributes or {}).values()
    )
    assert headers["X-Grafy-Grant"] not in recorded


async def test_health_is_not_traced(settings: Settings) -> None:
    telemetry, exporter = _telemetry()
    app = create_app(settings, telemetry=telemetry)

    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://tiler"
        ) as http,
    ):
        assert (await http.get("/health")).status_code == 200

    assert exporter.get_finished_spans() == ()


def test_nothing_is_built_when_no_destination_is_configured(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def refuse(*_: object, **__: object) -> None:
        raise AssertionError("an exporter was built with tracing off")

    monkeypatch.setattr(telemetry_module, "OTLPSpanExporter", refuse)
    monkeypatch.setattr(telemetry_module, "TracerProvider", refuse)
    for name in ("OTEL_EXPORTER_OTLP_ENDPOINT", "LOGFIRE_TOKEN", "OTEL_SDK_DISABLED"):
        monkeypatch.delenv(name, raising=False)

    assert create_telemetry(ObservabilitySettings(_env_file=None)) is None  # pyright: ignore[reportCallIssue]
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "https://collector.example")
    monkeypatch.setenv("OTEL_SDK_DISABLED", "true")
    assert create_telemetry(ObservabilitySettings(_env_file=None)) is None  # pyright: ignore[reportCallIssue]


def test_a_logfire_token_alone_selects_logfire_as_the_otlp_backend(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("OTEL_EXPORTER_OTLP_ENDPOINT", raising=False)
    monkeypatch.setenv("LOGFIRE_TOKEN", "write-token")

    config = ObservabilitySettings(_env_file=None)  # pyright: ignore[reportCallIssue]

    assert config.otlp_endpoint == "https://logfire-api.pydantic.dev"
    assert config.otlp_headers == {"Authorization": "write-token"}
    assert "write-token" not in repr(config)


def test_the_logfire_token_is_never_sent_to_a_collector_of_the_operators_own(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LOGFIRE_TOKEN", "write-token")
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://localhost:4318")

    config = ObservabilitySettings(_env_file=None)  # pyright: ignore[reportCallIssue]

    assert config.otlp_endpoint == "http://localhost:4318"
    assert config.otlp_headers == {}


async def test_an_unhandled_error_reaches_the_span_as_a_type_and_never_its_message(
    settings: Settings,
) -> None:
    telemetry, exporter = _telemetry()
    app = create_app(settings, telemetry=telemetry)

    @app.get("/boom")
    async def boom() -> None:
        raise ValueError("text quoted from a private document")

    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app, raise_app_exceptions=False),
            base_url="http://tiler",
        ) as http,
    ):
        assert (await http.get("/boom")).status_code == 500

    (server,) = [
        span for span in exporter.get_finished_spans() if span.kind.name == "SERVER"
    ]
    assert "private document" not in (server.status.description or "")
    assert [event.name for event in server.events] == []
