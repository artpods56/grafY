import os
from collections.abc import Iterator
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread

import pytest
from grafy_telemetry.export import OtlpDestination, batch_processor, otlp_destination
from opentelemetry.proto.collector.trace.v1.trace_service_pb2 import (
    ExportTraceServiceRequest,
)
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.trace import Status, StatusCode


@pytest.fixture(autouse=True)
def plain_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    """The exporter and its HTTP client read the environment themselves."""

    for name in tuple(os.environ):
        if name.upper().startswith("OTEL_") or name.upper().endswith("_PROXY"):
            monkeypatch.delenv(name)


Received = tuple[str, dict[str, str], bytes]
"""A request's path, headers by lower-cased name, and body."""


@contextmanager
def _loopback_collector() -> Iterator[tuple[str, list[Received]]]:
    received: list[Received] = []

    class _Collector(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            body = self.rfile.read(int(self.headers["Content-Length"]))
            headers = {name.lower(): value for name, value in self.headers.items()}
            received.append((self.path, headers, body))
            self.send_response(200)
            self.send_header("Content-Length", "0")
            self.end_headers()

        def log_message(self, format: str, *args: object) -> None:
            return None

    server = ThreadingHTTPServer(("127.0.0.1", 0), _Collector)
    thread = Thread(target=server.serve_forever, args=(0.05,), daemon=True)
    thread.start()
    try:
        yield f"http://127.0.0.1:{server.server_port}", received
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def _logfire_token(region: str, suffix: str = "example") -> str:
    return f"pylf_v1_{region}_{suffix}"


@pytest.mark.parametrize(
    "endpoint", ["http://localhost:4318", "http://localhost:4318/"]
)
def test_the_endpoint_is_a_base_url(endpoint: str) -> None:
    destination = otlp_destination(
        endpoint=endpoint, headers="x-key=a%20b, y=z==", logfire_token=None
    )

    assert destination.traces_url == "http://localhost:4318/v1/traces"
    assert destination.headers == {"x-key": "a b", "y": "z=="}


@pytest.mark.parametrize("region", ["us", "eu"])
def test_a_logfire_token_names_its_region(region: str) -> None:
    token = _logfire_token(region, "x")

    destination = otlp_destination(endpoint=None, headers=None, logfire_token=token)

    assert destination.traces_url == f"https://logfire-{region}.pydantic.dev/v1/traces"
    assert destination.headers == {"Authorization": token}


def test_a_token_read_from_a_file_loses_its_newline() -> None:
    token = _logfire_token("eu")

    destination = otlp_destination(
        endpoint=None, headers=None, logfire_token=f"{token}\n"
    )

    assert destination.headers == {"Authorization": token}


def test_a_named_collector_wins_and_never_sees_the_logfire_token() -> None:
    token = _logfire_token("eu")

    destination = otlp_destination(
        endpoint="http://collector:4318",
        headers=None,
        logfire_token=token,
    )

    assert destination.traces_url == "http://collector:4318/v1/traces"
    assert destination.headers == {}


@pytest.mark.parametrize(
    ("endpoint", "headers", "logfire_token"),
    [
        (None, None, None),
        (None, None, _logfire_token("mars", "planted")),
        ("collector:4318", None, None),
        ("http://user:planted@collector:4318", None, None),
        ("http://collector:4318?key=planted", None, None),
        ("http://collector:4318", "planted", None),
        ("http://collector:4318", "Authorization: Bearer planted=", None),
        ("http://collector:4318", "x-key=planted%0A", None),
        ("http://collector:4318", "x-key=planted;tail", None),
        ("http://collector:4318", 'x-key=planted"tail', None),
        ("http://collector:4318", "x-key=planted\\tail", None),
        (None, None, _logfire_token("eu", "planted") + "\ninjected"),
        (None, "x-key=planted", _logfire_token("eu", "planted")),
    ],
)
def test_an_unusable_destination_is_refused_without_repeating_it(
    endpoint: str | None, headers: str | None, logfire_token: str | None
) -> None:
    with pytest.raises(ValueError) as refused:
        otlp_destination(
            endpoint=endpoint, headers=headers, logfire_token=logfire_token
        )

    assert "planted" not in str(refused.value)


def test_a_destination_does_not_print_its_headers() -> None:
    token = _logfire_token("eu", "planted")

    destination = otlp_destination(endpoint=None, headers=None, logfire_token=token)

    assert "planted" not in repr(destination)


def test_a_host_that_cannot_be_parsed_is_refused_without_the_password() -> None:
    endpoint = "http://user:PLANTED\u2100@collector:4318"

    with pytest.raises(ValueError) as refused:
        otlp_destination(endpoint=endpoint, headers=None, logfire_token=None)

    assert "PLANTED" not in str(refused.value)


@pytest.mark.parametrize(
    ("endpoint", "logfire_token"),
    [
        ("http://collector:4318", None),
        (None, _logfire_token("eu")),
    ],
)
def test_the_traces_headers_variable_is_refused_without_its_value(
    endpoint: str | None,
    logfire_token: str | None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_TRACES_HEADERS", "x-key=PLANTED")

    with pytest.raises(ValueError) as refused:
        otlp_destination(endpoint=endpoint, headers=None, logfire_token=logfire_token)

    assert "OTEL_EXPORTER_OTLP_TRACES_HEADERS" in str(refused.value)
    assert "PLANTED" not in str(refused.value)


def test_no_exporter_is_built_while_the_traces_headers_variable_is_set(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    destination = OtlpDestination("http://collector:4318/v1/traces")
    monkeypatch.setenv("OTEL_EXPORTER_OTLP_TRACES_HEADERS", "x-key=PLANTED")

    with pytest.raises(ValueError) as refused:
        batch_processor(destination)

    assert "PLANTED" not in str(refused.value)


def test_a_batch_reaches_the_collector_redacted_and_with_only_the_named_headers() -> (
    None
):
    resource = Resource(
        {"service.name": "grafy-test", "user.email": "PLANTED@example.test"}
    )

    with _loopback_collector() as (url, received):
        destination = otlp_destination(
            endpoint=url,
            headers="x-collector-key=expected",
            logfire_token=None,
        )
        provider = TracerProvider(shutdown_on_exit=False, resource=resource)
        provider.add_span_processor(batch_processor(destination))
        span = provider.get_tracer("test").start_span(
            "GET https://files.example/PLANTED",
            attributes={
                "http.method": "GET",
                "http.route": "/v1/uploads/{upload_id}",
                "grafy.upload_id": "upload-1",
                "url.full": "https://files.example/?signature=PLANTED",
                "http.request.header.authorization": "Bearer PLANTED",
                "PLANTED.unlisted": "PLANTED",
            },
        )
        span.record_exception(ValueError("PLANTED"))
        span.set_status(Status(StatusCode.ERROR, "PLANTED"))
        span.end()

        provider.shutdown()

    ((path, headers, body),) = received
    assert path == "/v1/traces"
    assert set(headers) == {
        "accept",
        "accept-encoding",
        "connection",
        "content-length",
        "content-type",
        "host",
        "user-agent",
        "x-collector-key",
    }
    assert headers["x-collector-key"] == "expected"
    assert b"PLANTED" not in body
    (resource_spans,) = ExportTraceServiceRequest.FromString(body).resource_spans
    (scope_spans,) = resource_spans.scope_spans
    (exported,) = scope_spans.spans
    assert exported.name == "GET /v1/uploads/{upload_id}"
    assert {item.key: item.value.string_value for item in exported.attributes} == {
        "http.method": "GET",
        "http.route": "/v1/uploads/{upload_id}",
        "grafy.upload_id": "upload-1",
    }
    assert [item.key for item in resource_spans.resource.attributes] == ["service.name"]
