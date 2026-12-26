"""The one gate every span passes on its way out of a Grafy process.

Instrumentation libraries put URLs with their query strings, client addresses,
database names and exception text on spans. Nothing here tries to recognise a
secret. A span keeps the attributes named below and loses everything else, so an
attribute that a library upgrade adds stays inside the process until someone
allows it. See docs/adr/0039-observability-opentelemetry-tracing.md.
"""

import re
from collections.abc import Mapping, Sequence

from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import Event, ReadableSpan
from opentelemetry.sdk.trace.export import SpanExporter, SpanExportResult
from opentelemetry.trace import Link, Status
from opentelemetry.util.types import AttributeValue

# Both generations of the HTTP and database conventions: which one a library
# emits depends on OTEL_SEMCONV_STABILITY_OPT_IN. Never add http.url, http.target,
# url.full, url.path, url.query, db.user, db.name, client.address or a header.
_ALLOWED_ATTRIBUTES = frozenset(
    {
        "http.method",
        "http.request.method",
        "http.status_code",
        "http.response.status_code",
        "http.route",
        "server.address",
        "db.system",
        "db.system.name",
        "error.type",
    }
)
_SQL_ATTRIBUTES = frozenset({"db.statement", "db.query.text"})
_SQL_MAX_LENGTH = 2_000
# A quoted or dollar-quoted literal, or a comment: the places where a statement can
# hold text that was not bound. A bind placeholder such as $1 is not one.
_SQL_FREE_TEXT = re.compile(r"'|\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$|--|/\*")

# The resource describes the process. OTEL_RESOURCE_ATTRIBUTES and the SDK's
# detectors can put a user, a host name or a command line on it.
_ALLOWED_RESOURCE_ATTRIBUTES = frozenset(
    {
        "service.name",
        "service.version",
        "service.namespace",
        "service.instance.id",
        "deployment.environment.name",
        "telemetry.sdk.name",
        "telemetry.sdk.language",
        "telemetry.sdk.version",
    }
)

_GRAFY_ATTRIBUTES = frozenset(
    {
        "grafy.request_id",
        "grafy.workspace_id",
        "grafy.project_id",
        "grafy.graph_id",
        "grafy.scope_graph_id",
        "grafy.node_id",
        "grafy.run_id",
        "grafy.upload_id",
        "grafy.room_session_id",
        "grafy.command_id",
        "grafy.command_count",
        "grafy.command_outcome",
        "grafy.operator_id",
        "grafy.operator_version",
        "grafy.artifact_type",
        "grafy.byte_size",
        "grafy.tile_operation",
    }
)
# An identifier or a code. A name, an email address, a path or a sentence is not
# one, so a value like that is dropped even under an allowed key.
_IDENTIFIER = re.compile(r"[A-Za-z0-9_.:-]{1,128}")


class RedactingSpanExporter(SpanExporter):
    """Hand another exporter copies of the spans that hold only allowed values."""

    def __init__(self, exporter: SpanExporter) -> None:
        self._exporter = exporter

    def export(self, spans: Sequence[ReadableSpan]) -> SpanExportResult:
        return self._exporter.export([redacted_span(span) for span in spans])

    def shutdown(self) -> None:
        self._exporter.shutdown()

    def force_flush(self, timeout_millis: int = 30_000) -> bool:
        return self._exporter.force_flush(timeout_millis)


def redacted_span(span: ReadableSpan) -> ReadableSpan:
    attributes = _allowed(span.attributes or {})
    return ReadableSpan(
        name=_name(span.name, attributes),
        context=span.get_span_context(),
        parent=span.parent,
        resource=_allowed_resource(span.resource),
        attributes=attributes,
        events=[
            _exception_type(event) for event in span.events if event.name == "exception"
        ],
        links=[Link(link.context) for link in span.links],
        kind=span.kind,
        # The description is the exception's message. PostgreSQL puts the values
        # of the offending row in it.
        status=Status(span.status.status_code),
        start_time=span.start_time,
        end_time=span.end_time,
        instrumentation_scope=span.instrumentation_scope,
    )


def _allowed_resource(resource: Resource) -> Resource:
    kept: dict[str, AttributeValue] = {}
    for key, value in resource.attributes.items():
        if key not in _ALLOWED_RESOURCE_ATTRIBUTES or not isinstance(value, str):
            continue
        if _IDENTIFIER.fullmatch(value):
            kept[key] = value
    # Resource.create() would run the detectors again and add back what was dropped.
    return Resource(kept, resource.schema_url)


def _allowed(attributes: Mapping[str, AttributeValue]) -> dict[str, AttributeValue]:
    kept: dict[str, AttributeValue] = {}
    for key, value in attributes.items():
        exported = _exported_value(key, value)
        if exported is not None:
            kept[key] = exported
    return kept


def _exported_value(key: str, value: AttributeValue) -> AttributeValue | None:
    if key in _ALLOWED_ATTRIBUTES:
        return value
    if key in _GRAFY_ATTRIBUTES and isinstance(value, int):
        return value
    if not isinstance(value, str):
        return None
    if key in _GRAFY_ATTRIBUTES and _IDENTIFIER.fullmatch(value):
        return value
    # Values are bound, so they are placeholders here. Free text means that somebody
    # wrote it into the statement.
    if key in _SQL_ATTRIBUTES and not _SQL_FREE_TEXT.search(value):
        return value[:_SQL_MAX_LENGTH]
    return None


def _name(name: str, attributes: Mapping[str, AttributeValue]) -> str:
    route = attributes.get("http.route")
    if route is not None:
        method = attributes.get("http.method") or attributes.get("http.request.method")
        return f"{method} {route}"
    if "db.system" in attributes or "db.system.name" in attributes:
        # "SELECT /home/someone/grafy.sqlite3" names the database file.
        return name.split(" ", 1)[0]
    return name


def _exception_type(event: Event) -> Event:
    kind = (event.attributes or {}).get("exception.type")
    return Event(
        "exception",
        {} if kind is None else {"exception.type": kind},
        event.timestamp,
    )
