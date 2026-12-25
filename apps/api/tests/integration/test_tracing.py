"""What the running application exports, seen through the production redaction."""

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from grafy_api.shared.settings import Settings
from grafy_testkit.api.app import client_with_overrides
from opentelemetry import propagate, trace
from opentelemetry.instrumentation.httpx import (
    HTTPX2ClientInstrumentor,
    HTTPXClientInstrumentor,
)
from opentelemetry.instrumentation.sqlalchemy import (  # pyright: ignore[reportMissingTypeStubs]
    SQLAlchemyInstrumentor,
)
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from opentelemetry.trace import SpanKind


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


def test_tracing_is_off_by_default_and_leaves_no_global_state(
    settings: Settings, exporter: InMemorySpanExporter
) -> None:
    propagator = propagate.get_global_textmap()

    with client_with_overrides(settings=settings) as client:
        client.get("/v1/auth/session")
    with client_with_overrides(settings=settings, span_exporter=exporter) as client:
        client.get("/v1/auth/session")

    for instrumentor in (
        HTTPXClientInstrumentor(),
        HTTPX2ClientInstrumentor(),
        SQLAlchemyInstrumentor(),
    ):
        assert not instrumentor.is_instrumented_by_opentelemetry
    assert propagate.get_global_textmap() is propagator
    assert type(trace.get_tracer_provider()).__name__ == "ProxyTracerProvider"
