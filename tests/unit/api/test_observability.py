"""Opt-in tracing: off by default, request spans, log correlation, tiler propagation."""

import json
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import cast
from uuid import UUID
from threading import Thread

import anyio
import httpx
import pytest
import structlog
from fastapi.testclient import TestClient
from opentelemetry.sdk.trace import ReadableSpan
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from pydantic import SecretStr
from starlette.testclient import WebSocketDenialResponse

from grafy_api import telemetry as telemetry_module
from grafy_api.artifacts.images import TiffSource
from grafy_api.artifacts.tiler_client import HttpTiler
from grafy_api.main import create_app
from grafy_api.settings import Settings
from grafy_api.telemetry import Telemetry, create_telemetry, new_provider
from grafy_api.tracing import tracer
from grafy_shared.config import AppConfig, ObservabilityConfig, TilerConfig


@pytest.fixture
def exporter() -> InMemorySpanExporter:
    return InMemorySpanExporter()


@pytest.fixture
def telemetry(exporter: InMemorySpanExporter) -> Telemetry:
    return Telemetry(provider=new_provider(SimpleSpanProcessor(exporter)))


def _settings(tmp_path: Path) -> Settings:
    return Settings(
        app=AppConfig(
            _env_file=None,  # pyright: ignore[reportCallIssue]
            workspace=tmp_path / "workbench",
            database_url=SecretStr(f"sqlite+aiosqlite:///{tmp_path / 'grafy.sqlite3'}"),
            log_renderer="json",
        ),
    )


@pytest.fixture
def client(tmp_path: Path, telemetry: Telemetry) -> Iterator[TestClient]:
    app = create_app(_settings(tmp_path), telemetry=telemetry)
    with TestClient(app) as test_client:
        yield test_client


def _named(exporter: InMemorySpanExporter, fragment: str) -> list[ReadableSpan]:
    return [span for span in exporter.get_finished_spans() if fragment in span.name]


def test_a_request_produces_a_server_span_carrying_the_request_id(
    client: TestClient, exporter: InMemorySpanExporter
) -> None:
    response = client.get("/v1/workspaces?secret=do-not-record")

    request_id = response.headers["X-Request-ID"]
    spans = [
        span
        for span in exporter.get_finished_spans()
        if span.attributes.get("grafy.request_id") == request_id
    ]
    assert len(spans) == 1
    span = spans[0]
    assert span.name.startswith("GET")
    assert span.attributes is not None
    assert span.attributes["http.status_code"] == response.status_code
    assert "do-not-record" not in json.dumps(
        {key: str(value) for key, value in span.attributes.items()}
    )


def test_logs_written_during_a_request_carry_its_trace_and_span_ids(
    client: TestClient,
    exporter: InMemorySpanExporter,
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level("INFO")
    client.get("/v1/workspaces")

    completed: list[dict[str, object]] = [
        cast(dict[str, object], record.msg)
        for record in caplog.records
        if isinstance(record.msg, dict)
        and cast(dict[str, object], record.msg).get("event") == "http_request_completed"
    ]
    assert completed, "the request-completed log line was not written"
    event = completed[-1]
    span = _named(exporter, "GET")[-1]
    assert span.context is not None
    assert event["trace_id"] == format(span.context.trace_id, "032x")
    assert event["span_id"] == format(span.context.span_id, "016x")


def test_probes_and_the_room_socket_are_not_traced(
    client: TestClient, exporter: InMemorySpanExporter
) -> None:
    client.get("/health")
    client.get("/ready")

    servers = [
        span for span in exporter.get_finished_spans() if span.kind.name == "SERVER"
    ]
    assert servers == []


def test_the_room_socket_is_not_an_automatic_span(
    client: TestClient, exporter: InMemorySpanExporter
) -> None:
    room = f"/v1/workspaces/{UUID(int=1)}/projects/{UUID(int=2)}/room"

    with pytest.raises(WebSocketDenialResponse):
        with client.websocket_connect(room, headers={"Origin": "http://testserver"}):
            pass

    assert [
        span.name
        for span in exporter.get_finished_spans()
        if span.kind.name == "SERVER" and "room" in span.name
    ] == []


@pytest.fixture
def recording_server() -> Iterator[tuple[int, list[tuple[str, dict[str, str]]]]]:
    """A loopback HTTP server that remembers each request's Host and headers."""
    received: list[tuple[str, dict[str, str]]] = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:  # noqa: N802
            received.append((self.headers.get("Host", ""), dict(self.headers.items())))
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("X-Grafy-Renderer", "1")
            self.send_header("Content-Length", "3")
            self.end_headers()
            _ = self.wfile.write(b"png")

        def log_message(self, format: str, *args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield server.server_port, received
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def test_traceparent_goes_to_the_tiler_and_to_no_other_host(
    tmp_path: Path,
    exporter: InMemorySpanExporter,
    recording_server: tuple[int, list[tuple[str, dict[str, str]]]],
) -> None:
    port, received = recording_server
    # `localhost` and `127.0.0.1` reach the same server; only the second is the tiler.
    telemetry = Telemetry(
        provider=new_provider(SimpleSpanProcessor(exporter)),
        propagate_to=frozenset({("127.0.0.1", port)}),
    )
    app = create_app(_settings(tmp_path), telemetry=telemetry)

    async def call_both() -> None:
        async with httpx.AsyncClient(trust_env=False) as http:
            with tracer("test").start_as_current_span("caller") as caller:
                _ = await http.get(f"http://127.0.0.1:{port}/info")
                _ = await http.get(f"http://localhost:{port}/v1/models?key=sk-secret")
                assert caller.get_span_context().is_valid

    with TestClient(app):
        anyio.run(call_both)

    by_host = {host.split(":")[0]: headers for host, headers in received}
    assert "traceparent" in {name.lower() for name in by_host["127.0.0.1"]}
    assert "traceparent" not in {name.lower() for name in by_host["localhost"]}
    recorded = " ".join(
        str(value)
        for span in exporter.get_finished_spans()
        for value in (span.attributes or {}).values()
    )
    assert "sk-secret" not in recorded
    clients = [
        span for span in exporter.get_finished_spans() if span.kind.name == "CLIENT"
    ]
    assert len(clients) >= 2


def test_nothing_is_built_or_exported_when_observability_is_off(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    def refuse(*_: object, **__: object) -> None:
        raise AssertionError("an exporter was constructed with observability off")

    monkeypatch.setattr(telemetry_module, "OTLPSpanExporter", refuse)
    monkeypatch.setattr(telemetry_module, "TracerProvider", refuse)
    for name in ("OTEL_EXPORTER_OTLP_ENDPOINT", "LOGFIRE_TOKEN"):
        monkeypatch.delenv(name, raising=False)

    unconfigured = ObservabilityConfig(_env_file=None)  # pyright: ignore[reportCallIssue]
    killed = ObservabilityConfig(
        _env_file=None,  # pyright: ignore[reportCallIssue]
        OTEL_EXPORTER_OTLP_ENDPOINT="https://collector.example",  # pyright: ignore[reportCallIssue]
        OTEL_SDK_DISABLED=True,  # pyright: ignore[reportCallIssue]
    )

    assert create_telemetry(unconfigured, tiler_url=None) is None
    assert create_telemetry(killed, tiler_url=None) is None

    app = create_app(_settings(tmp_path))
    with TestClient(app) as test_client:
        assert test_client.get("/v1/workspaces").status_code in {401, 403}
    with tracer("test").start_as_current_span("manual") as span:
        assert not span.get_span_context().is_valid
    assert structlog.get_config() is not None


def test_logfire_token_alone_selects_logfire_as_the_otlp_backend() -> None:
    config = ObservabilityConfig(
        _env_file=None,  # pyright: ignore[reportCallIssue]
        LOGFIRE_TOKEN="write-token",  # pyright: ignore[reportCallIssue]
    )

    assert config.enabled
    assert config.otlp_endpoint == "https://logfire-api.pydantic.dev"
    assert config.otlp_headers == {"Authorization": "write-token"}
    assert "write-token" not in repr(config)


def test_database_spans_carry_statements_but_never_bound_values(
    client: TestClient, exporter: InMemorySpanExporter
) -> None:
    # An unauthenticated request writes one audit row; its bound values include
    # the string "authentication_required".
    client.get("/v1/workspaces")

    database_spans = [
        span
        for span in exporter.get_finished_spans()
        if span.instrumentation_scope is not None
        and "sqlalchemy" in span.instrumentation_scope.name
    ]
    assert database_spans
    recorded = " ".join(
        str(value)
        for span in database_spans
        for value in (span.attributes or {}).values()
    )
    assert "security_audit_events" in recorded
    assert "authentication_required" not in recorded


def test_the_tiler_client_sends_a_traceparent_that_continues_its_own_span(
    tmp_path: Path,
    exporter: InMemorySpanExporter,
    recording_server: tuple[int, list[tuple[str, dict[str, str]]]],
) -> None:
    port, received = recording_server
    telemetry = Telemetry(
        provider=new_provider(SimpleSpanProcessor(exporter)),
        propagate_to=frozenset({("127.0.0.1", port)}),
    )
    tiler = HttpTiler(
        TilerConfig(
            _env_file=None,  # pyright: ignore[reportCallIssue]
            tiler_url=f"http://127.0.0.1:{port}",  # pyright: ignore[reportArgumentType]
            tiler_shared_key=SecretStr("k" * 40),
        )
    )
    source = TiffSource(bucket="b", key="k.tif", sha256="0" * 64, byte_size=1, page=0)

    async def fetch() -> None:
        try:
            _ = await tiler.tile(source, z=0, x=0, y=0, extension="png")
        finally:
            await tiler.close()

    with TestClient(create_app(_settings(tmp_path), telemetry=telemetry)):
        anyio.run(fetch)

    headers = {name.lower(): value for name, value in received[0][1].items()}
    _, trace_id, parent_id, _ = headers["traceparent"].split("-")
    by_scope = {span.name: span for span in exporter.get_finished_spans()}
    tiler_span = by_scope["tiler.tiles"]
    assert tiler_span.context is not None
    assert tiler_span.attributes is not None
    assert tiler_span.attributes["grafy.tiler.operation"] == "tiles"
    assert trace_id == format(tiler_span.context.trace_id, "032x")
    http_span = next(
        span
        for span in exporter.get_finished_spans()
        if span.parent is not None
        and span.parent.span_id == tiler_span.context.span_id
        and span.kind.name == "CLIENT"
    )
    assert http_span.context is not None
    assert parent_id == format(http_span.context.span_id, "016x")


def test_an_unhandled_error_reaches_the_span_as_a_type_and_never_its_message(
    tmp_path: Path, telemetry: Telemetry, exporter: InMemorySpanExporter
) -> None:
    app = create_app(_settings(tmp_path), telemetry=telemetry)

    @app.get("/boom")
    async def boom() -> None:  # pyright: ignore[reportUnusedFunction]
        raise ValueError("text quoted from a private document")

    with TestClient(app, raise_server_exceptions=False) as test_client:
        assert test_client.get("/boom").status_code == 500

    (server,) = [
        span
        for span in exporter.get_finished_spans()
        if span.kind.name == "SERVER" and span.name.startswith("GET /boom")
    ]
    assert server.status.status_code.name == "ERROR"
    assert "private document" not in (server.status.description or "")
    assert [event.name for event in server.events] == []
    for span in exporter.get_finished_spans():
        for value in (span.attributes or {}).values():
            assert "private document" not in str(value)


def test_the_logfire_token_is_never_sent_to_a_collector_of_the_operators_own() -> None:
    config = ObservabilityConfig(
        _env_file=None,  # pyright: ignore[reportCallIssue]
        LOGFIRE_TOKEN="write-token",  # pyright: ignore[reportCallIssue]
        OTEL_EXPORTER_OTLP_ENDPOINT="http://localhost:4318",  # pyright: ignore[reportCallIssue]
    )

    assert config.otlp_endpoint == "http://localhost:4318"
    assert config.otlp_headers == {}


def test_traceparent_needs_the_tilers_port_as_well_as_its_host(
    tmp_path: Path,
    exporter: InMemorySpanExporter,
    recording_server: tuple[int, list[tuple[str, dict[str, str]]]],
) -> None:
    port, received = recording_server
    # Another service on the same machine: same host, different port.
    telemetry = Telemetry(
        provider=new_provider(SimpleSpanProcessor(exporter)),
        propagate_to=frozenset({("127.0.0.1", port + 1)}),
    )

    async def call() -> None:
        async with httpx.AsyncClient(trust_env=False) as http:
            _ = await http.get(f"http://127.0.0.1:{port}/info")

    with TestClient(create_app(_settings(tmp_path), telemetry=telemetry)):
        anyio.run(call)

    assert "traceparent" not in {name.lower() for name in received[0][1]}
