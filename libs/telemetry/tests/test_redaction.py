import pytest
from grafy_telemetry.redaction import RedactingSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import ReadableSpan, TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from opentelemetry.trace import SpanKind, Tracer


@pytest.fixture
def exporter() -> InMemorySpanExporter:
    return InMemorySpanExporter()


@pytest.fixture
def tracer(exporter: InMemorySpanExporter) -> Tracer:
    provider = TracerProvider(shutdown_on_exit=False)
    provider.add_span_processor(SimpleSpanProcessor(RedactingSpanExporter(exporter)))
    return provider.get_tracer("test")


def _only(exporter: InMemorySpanExporter) -> ReadableSpan:
    (span,) = exporter.get_finished_spans()
    return span


@pytest.mark.parametrize(
    "key",
    [
        "http.url",
        "http.target",
        "url.full",
        "url.path",
        "url.query",
        "client.address",
        "net.peer.ip",
        "user_agent.original",
        "http.request.header.authorization",
        "http.request.header.cookie",
        "http.request.header.x_grafy_grant",
        "db.user",
        "db.name",
        "db.query.parameter.email",
        "grafy.user_id",
        "gen_ai.input.messages",
    ],
)
def test_an_attribute_that_is_not_allowed_never_leaves(
    key: str, tracer: Tracer, exporter: InMemorySpanExporter
) -> None:
    tracer.start_span("work", attributes={key: "planted"}).end()

    span = _only(exporter)

    assert "planted" not in span.to_json()
    assert span.attributes == {}


@pytest.mark.parametrize(
    "value",
    ["jan.kowalski@example.com", "Jan Kowalski", "uploads/scan 1.tif", "x" * 129, "ł"],
)
def test_an_allowed_key_only_carries_identifiers(
    value: str, tracer: Tracer, exporter: InMemorySpanExporter
) -> None:
    tracer.start_span("node.execute", attributes={"grafy.node_id": value}).end()

    assert _only(exporter).attributes == {}


def test_a_statement_keeps_its_placeholders_but_not_a_literal(
    tracer: Tracer, exporter: InMemorySpanExporter
) -> None:
    bound = {"db.system": "sqlite", "db.statement": "SELECT id FROM users WHERE id = ?"}
    literal = {
        "db.system": "sqlite",
        "db.statement": "SELECT 1 WHERE email = 'a@b.example'",
    }

    tracer.start_span("SELECT /home/a/x.sqlite3", attributes=bound).end()
    tracer.start_span("SELECT /home/a/x.sqlite3", attributes=literal).end()

    first, second = exporter.get_finished_spans()
    assert first.name == second.name == "SELECT"
    assert first.attributes == bound
    assert second.attributes == {"db.system": "sqlite"}


@pytest.mark.parametrize(
    "statement",
    [
        "SELECT $$planted$$",
        "SELECT $tag$planted$tag$",
        "SELECT $_t1$planted$_t1$",
        "SELECT 1 -- planted",
        "SELECT /* planted */ 1",
    ],
)
def test_a_statement_with_a_dollar_quote_or_a_comment_is_dropped(
    statement: str, tracer: Tracer, exporter: InMemorySpanExporter
) -> None:
    tracer.start_span("SELECT", attributes={"db.statement": statement}).end()

    assert _only(exporter).attributes == {}


def test_numbered_placeholders_are_not_dollar_quotes(
    tracer: Tracer, exporter: InMemorySpanExporter
) -> None:
    statement = "SELECT id FROM users WHERE id = $1::UUID AND workspace_id = $2::UUID"

    tracer.start_span("SELECT", attributes={"db.query.text": statement}).end()

    assert _only(exporter).attributes == {"db.query.text": statement}


def test_a_resource_keeps_only_what_describes_the_service(
    exporter: InMemorySpanExporter,
) -> None:
    named = {
        "service.name": "grafy-api",
        "service.namespace": "grafy",
        "service.instance.id": "627cc493-f310-47de-96bd-71410b7dec09",
        "deployment.environment.name": "production",
        "telemetry.sdk.name": "opentelemetry",
        "telemetry.sdk.language": "python",
        "telemetry.sdk.version": "1.46.2",
    }
    resource = Resource(
        named
        | {
            "service.version": "planted value",
            "user.email": "planted@example.test",
            "host.name": "planted-host",
            "process.executable.path": "/home/planted/python",
            "process.command_args": ("planted",),
        },
        "https://opentelemetry.io/schemas/1.40.0",
    )
    provider = TracerProvider(shutdown_on_exit=False, resource=resource)
    provider.add_span_processor(SimpleSpanProcessor(RedactingSpanExporter(exporter)))

    provider.get_tracer("test").start_span("work").end()

    span = _only(exporter)
    assert dict(span.resource.attributes) == named
    assert span.resource.schema_url == resource.schema_url
    assert "planted" not in span.to_json()


def test_an_exception_keeps_its_type_and_loses_its_message(
    tracer: Tracer, exporter: InMemorySpanExporter
) -> None:
    with (
        pytest.raises(ValueError),
        tracer.start_as_current_span("upload.complete"),
    ):
        raise ValueError("cannot read jan-kowalski-1943.tif")

    span = _only(exporter)

    assert "kowalski" not in span.to_json()
    assert span.status.description is None
    assert not span.status.is_ok
    (event,) = span.events
    assert event.attributes == {"exception.type": "ValueError"}


def test_a_request_span_is_named_after_its_route(
    tracer: Tracer, exporter: InMemorySpanExporter
) -> None:
    tracer.start_span(
        "GET",
        kind=SpanKind.SERVER,
        attributes={"http.method": "GET", "http.route": "/v1/things/{thing_id}"},
    ).end()

    assert _only(exporter).name == "GET /v1/things/{thing_id}"


def test_identity_and_parentage_survive_redaction(
    tracer: Tracer, exporter: InMemorySpanExporter
) -> None:
    with (
        tracer.start_as_current_span("parent") as parent,
        tracer.start_as_current_span("child", attributes={"grafy.command_count": 2}),
    ):
        pass

    child = exporter.get_finished_spans()[0]
    assert child.parent is not None
    assert child.parent.span_id == parent.get_span_context().span_id
    assert child.attributes == {"grafy.command_count": 2}
