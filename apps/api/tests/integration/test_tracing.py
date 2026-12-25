"""What the running application exports, seen through the production redaction."""

import base64
import logging
import threading
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from threading import Thread
from types import ModuleType
from typing import cast

import httpx
import httpx2
import pytest
from fastapi.testclient import TestClient
from grafy_api.main import create_app
from grafy_api.shared.settings import Settings
from grafy_api.shared.tracing import tracer
from grafy_client import wire
from grafy_testkit.api.app import (
    app_with_overrides,
    client_with_overrides,
    with_setting_values,
)
from grafy_testkit.api.mcp import ACCEPT, call_mcp_tool
from grafy_testkit.api.runs import room_harness
from opentelemetry import propagate, trace
from opentelemetry.instrumentation.asgi import (  # pyright: ignore[reportMissingTypeStubs]
    OpenTelemetryMiddleware,
)
from opentelemetry.instrumentation.httpx import (
    HTTPX2ClientInstrumentor,
    HTTPXClientInstrumentor,
)
from opentelemetry.instrumentation.sqlalchemy import (  # pyright: ignore[reportMissingTypeStubs]
    SQLAlchemyInstrumentor,
)
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from opentelemetry.trace import SpanKind
from PIL import Image
from pydantic import HttpUrl, SecretStr

INSTRUMENTORS = (
    HTTPXClientInstrumentor,
    HTTPX2ClientInstrumentor,
    SQLAlchemyInstrumentor,
)


@contextmanager
def _loopback_host(*, status: int = 200) -> Iterator[tuple[str, list[dict[str, str]]]]:
    """A real server that keeps the headers of each GET, by lower-cased name.

    A mock transport is not instrumented, so it cannot show what really leaves.
    """

    received: list[dict[str, str]] = []

    class _Host(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            received.append(
                {name.lower(): value for name, value in self.headers.items()}
            )
            self.send_response(status)
            self.send_header("Content-Length", "0")
            self.end_headers()

        def log_message(self, format: str, *args: object) -> None:
            return None

    server = ThreadingHTTPServer(("127.0.0.1", 0), _Host)
    thread = Thread(target=server.serve_forever, args=(0.05,), daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}", received
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def _event_records(
    caplog: pytest.LogCaptureFixture, event: str
) -> list[Mapping[str, object]]:
    """The structured log messages whose "event" key matches, as typed mappings.

    `LogRecord.msg` is declared `str | Any`, so narrow through `object`
    and a cast instead of isinstance on the member directly.
    """
    records: list[Mapping[str, object]] = []
    for record in caplog.records:
        raw_message = cast(object, record.msg)
        if not isinstance(raw_message, Mapping):
            continue
        message = cast(Mapping[str, object], raw_message)
        if message.get("event") == event:
            records.append(message)
    return records


@pytest.fixture
def exporter() -> InMemorySpanExporter:
    return InMemorySpanExporter()


@pytest.fixture
def traced_client(
    settings: Settings, exporter: InMemorySpanExporter
) -> Iterator[TestClient]:
    with client_with_overrides(settings=settings, span_exporter=exporter) as client:
        yield client


def test_a_request_span_carries_its_route_and_request_id(
    traced_client: TestClient, exporter: InMemorySpanExporter
) -> None:
    response = traced_client.get(
        "/v1/auth/oidc/callback?code=PLANTED&state=PLANTED",
        headers={
            "Authorization": "Bearer PLANTED",
            "Cookie": "grafy=PLANTED",
            "User-Agent": "PLANTED",
            "traceparent": f"00-{'a' * 32}-{'b' * 16}-01",
        },
        follow_redirects=False,
    )

    (span,) = [s for s in exporter.get_finished_spans() if s.kind is SpanKind.SERVER]
    assert span.name == "GET /v1/auth/oidc/callback"
    assert span.attributes is not None
    assert span.attributes["grafy.request_id"] == response.headers["X-Request-ID"]
    assert span.attributes["http.status_code"] == response.status_code
    # A caller of the public API does not choose the trace.
    assert span.parent is None
    exported = " ".join(s.to_json() for s in exporter.get_finished_spans())
    assert "PLANTED" not in exported


def test_an_unknown_path_and_a_probe_leave_no_path_behind(
    traced_client: TestClient, exporter: InMemorySpanExporter
) -> None:
    traced_client.get("/ready")
    traced_client.get("/health")
    traced_client.get("/nowhere/PLANTED")

    names = [span.name for span in exporter.get_finished_spans()]

    assert names == ["GET unmatched"]


def test_an_app_with_tracing_off_adds_nothing_while_it_runs(settings: Settings) -> None:
    # A destination on its own switches nothing on.
    configured = with_setting_values(
        settings, otel_exporter_otlp_endpoint="http://127.0.0.1:9"
    )
    app = app_with_overrides(settings=configured)
    threads_before = set(threading.enumerate())

    with TestClient(app) as client:
        client.get("/v1/auth/session")
        instrumented = [
            instrumentor.__name__
            for instrumentor in INSTRUMENTORS
            if instrumentor().is_instrumented_by_opentelemetry
        ]
        export_threads = [
            thread.name
            for thread in set(threading.enumerate()) - threads_before
            if thread.name.startswith("OtelBatch")
        ]

    assert instrumented == []
    assert export_threads == []
    assert OpenTelemetryMiddleware not in [
        middleware.cls for middleware in app.user_middleware
    ]


def test_a_traced_app_undoes_what_it_patched(
    settings: Settings, exporter: InMemorySpanExporter
) -> None:
    propagator = propagate.get_global_textmap()

    with client_with_overrides(settings=settings, span_exporter=exporter) as client:
        client.get("/v1/auth/session")

    for instrumentor in INSTRUMENTORS:
        assert not instrumentor().is_instrumented_by_opentelemetry
    assert propagate.get_global_textmap() is propagator
    assert type(trace.get_tracer_provider()).__name__ == "ProxyTracerProvider"


@pytest.mark.parametrize("traced", [True, False])
def test_a_failed_startup_restores_the_propagator(
    traced: bool,
    settings: Settings,
    exporter: InMemorySpanExporter,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def fail_to_build(**_: object) -> None:
        raise RuntimeError("startup failed")

    monkeypatch.setattr(
        "grafy_api.bootstrap.lifespan.build_app_resources", fail_to_build
    )
    propagator = propagate.get_global_textmap()
    app = create_app(settings, span_exporter=exporter if traced else None)

    with pytest.raises(RuntimeError, match="startup failed"), TestClient(app):
        pass

    assert propagate.get_global_textmap() is propagator
    for instrumentor in INSTRUMENTORS:
        assert not instrumentor().is_instrumented_by_opentelemetry


def test_a_tool_call_cannot_choose_a_trace_id_while_tracing_is_off(
    tmp_path: Path, settings: Settings, caplog: pytest.LogCaptureFixture
) -> None:
    trace_id = "a" * 32
    with BytesIO() as buffer, Image.new("L", (4, 4)) as image:
        image.save(buffer, "TIFF")
        scan = base64.b64encode(buffer.getvalue()).decode()

    with _loopback_host(status=422) as (tiler_url, asked_tiler):
        configured = with_setting_values(
            settings,
            tiler_url=HttpUrl(tiler_url),
            tiler_shared_key=SecretStr("k" * 32),
        )
        with room_harness(tmp_path, configured) as harness:
            issued = harness.api.workspaces.create_personal_access_token(
                workspace_id=harness.workspace_id,
                body=wire.PersonalAccessTokenCreateRequest(
                    label="tracing-test",
                    scopes=["view_project", "view_artifacts", "edit_project"],
                    expires_at=datetime.now(UTC) + timedelta(hours=1),
                ),
            )
            token = issued.data.token
            uploaded = call_mcp_tool(
                harness.api,
                token,
                "upload_file",
                {"filename": "scan.tif", "content_base64": scan},
            )
            artifact_id = uploaded["structuredContent"]["artifact_id"]
            asked_before = len(asked_tiler)
            caplog.clear()

            with caplog.at_level(logging.INFO):
                harness.api.raw.post(
                    "/mcp",
                    json={
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "tools/call",
                        "params": {
                            "name": "get_source_info",
                            "arguments": {"artifact_id": artifact_id},
                            "_meta": {"traceparent": f"00-{trace_id}-{'b' * 16}-01"},
                        },
                    },
                    headers={"Accept": ACCEPT, "Authorization": f"Bearer {token}"},
                )

    (asked,) = asked_tiler[asked_before:]
    assert "traceparent" not in asked
    completed = _event_records(caplog, "http_request_completed")
    # The tool's own REST call and the MCP request around it.
    assert len(completed) == 2
    assert not any("trace_id" in line or "span_id" in line for line in completed)


@pytest.mark.parametrize("library", [httpx, httpx2])
async def test_an_outbound_call_is_traced_and_carries_no_trace_context(
    library: ModuleType, settings: Settings, exporter: InMemorySpanExporter
) -> None:
    app = create_app(settings, span_exporter=exporter)

    with _loopback_host() as (url, received):
        async with app.router.lifespan_context(app):
            with tracer().start_as_current_span("node.execute"):
                async with library.AsyncClient(trust_env=False) as client:
                    await client.get(url)

    (headers,) = received
    assert "traceparent" not in headers
    (span,) = [s for s in exporter.get_finished_spans() if s.kind is SpanKind.CLIENT]
    assert span.attributes is not None
    assert span.attributes["server.address"] == "127.0.0.1"
    assert span.attributes["http.status_code"] == 200


@pytest.mark.parametrize("library", [httpx, httpx2])
async def test_an_unparseable_host_header_does_not_fail_the_traced_call(
    library: ModuleType, settings: Settings, exporter: InMemorySpanExporter
) -> None:
    app = create_app(settings, span_exporter=exporter)

    with _loopback_host() as (url, _):
        async with app.router.lifespan_context(app):
            with tracer().start_as_current_span("node.execute"):
                async with library.AsyncClient(trust_env=False) as client:
                    response = await client.get(url, headers={"Host": "[::1"})

    assert response.status_code == 200
    (span,) = [s for s in exporter.get_finished_spans() if s.kind is SpanKind.CLIENT]
    assert span.attributes is not None
    assert "server.address" not in span.attributes
