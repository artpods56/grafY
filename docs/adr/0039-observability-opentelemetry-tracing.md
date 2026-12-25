# 0039. Tracing with plain OpenTelemetry, off by default

Accepted. Implements issue #423. Adds a section to the configuration of ADR
[0011](0011-shared-configuration-is-a-leaf-package.md).

A Run crosses HTTP, the scheduler, node execution, provider calls and the tiler.
Logs alone could not say which request caused which work, or where its time went.
The API and the tiler now record OpenTelemetry traces and can export them over
OTLP/HTTP.

## Decisions

**Plain OpenTelemetry, not the Logfire SDK.** Logfire accepts OTLP, so it is one
possible destination and not a dependency. `logfire.configure()` registers a global
tracer provider, and installing `logfire` replaces the no-op `logfire-api` shim that
Pydantic AI already depends on. Both would switch on instrumentation we did not
choose. We do not use `logfire-api` either. It is a transitive package that records
nothing without the SDK.

**No global tracer provider.** FastMCP, Pydantic AI and the Mistral SDK look up the
global provider and can put prompts and raw error text on spans. Each application
builds its own provider and hands it to the instrumentation it wants. Nothing calls
`trace.set_tracer_provider`.

**One allowlist decides what leaves.** Instrumentation libraries record full URLs,
client addresses, database names and exception messages, and what they record changes
between versions. `RedactingSpanExporter` in `libs/telemetry` copies each span and
keeps only named attributes, so a new attribute stays inside the process until someone
allows it. The API and the tiler share this package because two copies of a security
rule drift apart. These never leave:

- URLs, paths and query strings, which carry OIDC codes and storage signatures
- headers, cookies, tokens and tiler grants
- user IDs, email addresses, file names, object keys and client addresses
- node configuration, prompts and document content
- SQL bind parameters, which the SQLAlchemy instrumentation does not record, and any
  statement with a quoted or dollar-quoted literal or a comment
- exception messages, of which only the type is kept

The check on statements is not a SQL parser. Numeric constants and double-quoted
identifiers written into a statement are exported.

The resource that describes the process is cut down too, to the service's name,
version, namespace and instance, the deployment environment and the SDK's own name,
language and version, each only when it is an identifier. `OTEL_RESOURCE_ATTRIBUTES`
and the SDK's resource detectors can otherwise add users, host names and command lines.

**The switch is explicit.** `GRAFY_OTEL_ENABLED` and `TILER_OTEL_ENABLED` default to
false. The destination uses the standard names `OTEL_EXPORTER_OTLP_ENDPOINT`,
`OTEL_EXPORTER_OTLP_HEADERS` and `LOGFIRE_TOKEN`, which a shell or host may set for
another tool, so a destination alone exports nothing. Enabling tracing without one
stops startup. With both set, spans go to the endpoint only, and the token is not sent
there. Collector headers without an endpoint also stop startup, because the SDK would
send them to Logfire. `OTEL_EXPORTER_OTLP_TRACES_HEADERS` stops startup as well: the
exporter reads it itself and would add it to either destination. A quote, `;` or `\`
in a header value must be percent-encoded, or the exporter logs the value.

**Trace context goes to the tiler and nowhere else.** The public API ignores an
incoming `traceparent`, because a caller could otherwise choose trace IDs and force
sampling. It does so with tracing off too: the MCP SDK reads one from a tool call
through the global propagator, and the ids would reach the logs and the tiler. Every
API lifespan therefore installs a global propagator that takes and gives nothing.
Requests to providers and to destinations named by node authors carry none.
`HttpTiler` sends it explicitly, and the tiler follows the API's sampling choice.

**A room is not one span.** `room.open` ends when the room becomes active and each
command gets its own trace. Heartbeats and presence have no spans. A database query or
outbound request with no traced parent is dropped, which also covers periodic cleanup.

## Consequences

- To export a new attribute, add it to the allowlist in
  `libs/telemetry/src/grafy_telemetry/redaction.py`. A value that is not an identifier
  or a number is still dropped.
- FastAPI can trace requests by itself from the version the tiler uses. The tiler gives
  it our provider and refuses `auto_configure`, which would export past the allowlist.
  The API's FastAPI is older, so the API uses the ASGI middleware. When the API is
  upgraded, replace that middleware with the same `telemetry=` settings.
- A computation runs in the context of the Run that first demanded it. A second Run
  that shares the computation does not show it in its trace.
- Work that a request leaves behind, such as a delayed checkpoint, can appear under a
  span that has already ended.
- With an unresponsive collector, spans are lost, errors are logged and shutdown waits
  up to 3 seconds for each batch still to send: about 12 seconds for a full queue of
  2,048 spans (four batches of 512), and 3 more when a batch is already on the wire.
  That fits the stop grace periods of 60 seconds for the API and 20 for the tiler.
  Requests do not wait.
- S3 calls and time spent inside GDAL are visible only as the span around them.

## Not included

**Error tracking (Sentry).** It can receive the same spans over OTLP, or run its own
SDK next to this one. That SDK must not register a global tracer provider, and its
events need their own redaction because they bypass this exporter.

**Browser traces.** A browser trace needs the API to accept `traceparent` from our own
frontend. Replace `_NoPropagation` with an extractor that accepts it only from a trusted
origin, and keep ignoring its sampling flag.
