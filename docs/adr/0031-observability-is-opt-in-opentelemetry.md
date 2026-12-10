# ADR 0031: Observability is opt-in OpenTelemetry, and Logfire is a backend

- **Status:** Accepted
- **Implements:** grafY issue #423
- **Related:** [ADR 0011](0011-shared-configuration-is-a-leaf-package.md)
  (configuration section), [ADR 0017](0017-plugins-are-application-code-in-process.md)
  (node families run in the API process), [ADR 0023](0023-mcp-is-a-pat-only-adapter-over-the-rest-api.md)
  (MCP calls go back through REST)

## Context

A Run crosses the web app, the gateway, the API, the Run service and scheduler,
provider calls over httpx, the tiler, the database, and object storage. The API
had JSON logs (structlog) and an `X-Request-ID`, and nothing that joined one
request across those hops.

Two shapes were on the table: the `logfire` SDK as the instrumentation layer,
or the OpenTelemetry SDK with Logfire as one more OTLP backend. A second
opinion from Gemini agreed with the second and raised most of the traps below.

## Decision

1. **Plain OpenTelemetry, OTLP over HTTP.** `opentelemetry-sdk`,
   `opentelemetry-exporter-otlp-proto-http`, and the FastAPI, httpx and
   SQLAlchemy instrumentations in the API; the SDK, exporter and FastAPI
   instrumentation in the tiler. Logfire is reached as an OTLP backend:
   `LOGFIRE_TOKEN` alone selects `https://logfire-api.pydantic.dev` and sends the
   token as the `Authorization` header. Any other collector (Jaeger, Tempo,
   Grafana, a vendor) works with `OTEL_EXPORTER_OTLP_ENDPOINT`.

2. **Off unless a destination is named.** `ObservabilityConfig`
   (`libs/shared`, ADR 0011 pattern, secrets as `SecretStr`) keeps the standard
   variable names (`OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`,
   `LOGFIRE_TOKEN`, `OTEL_SDK_DISABLED`) so an operator's existing collector
   settings work, plus `GRAFY_OTEL_TRACES_SAMPLER_RATIO`. With neither an endpoint
   nor a token, or with `OTEL_SDK_DISABLED=true`, `create_telemetry` returns `None`:
   no provider, no exporter, no instrumentor, no thread, no connection. The tiler
   reads the same variables.

3. **No process-global provider.** The provider is passed to each instrumentor and
   to `grafy_api.tracing`; `opentelemetry.trace.set_tracer_provider` is never called.
   A library that emits spans through the global provider stays silent, and tests
   build a provider per test instead of fighting a set-once global.

4. **`grafy_api.tracing` is the only thing the run runtime, uploads and the room
   import.** It uses the OpenTelemetry API alone, so the architecture tests that keep
   execution and plugin hosting free of HTTP still hold, and a span is a no-op until
   `grafy_api.telemetry` installs a provider. `tracing.span` never records an
   exception's message, only its type, because a node's or a parser's message can
   quote the document it read.

5. **What is traced.** One server span per HTTP request, named by route template,
   with `grafy.request_id` set to the `X-Request-ID`; httpx client spans;
   SQLAlchemy statements (placeholders only, never bound values); and manual spans
   `run.start`, `node.execute`, `upload.receive`, `upload.complete`, `tiler.<operation>`,
   and for the room `room.open`, `room.hydrate` and `room.command`. `/health`,
   `/ready` and the `/room` socket are excluded from automatic spans, so the socket
   does not become one hours-long span and heartbeats and presence cost nothing.
   structlog stamps `trace_id` and `span_id` on every record made inside a span.

6. **Spans carry identifiers, sizes and outcomes.** Not query strings (OIDC `code`
   and `state`, presigned URLs), client addresses, headers, tokens, PATs, file names,
   file contents, or exception messages. SQLAlchemy's commenter is off.
   The FastAPI, httpx and SQLAlchemy instrumentations record exceptions with their
   message, so a span processor registered ahead of the exporter drops exception
   events and any status text that is more than an exception's type name.
   `LOGFIRE_TOKEN` is sent only to Logfire: with an endpoint of the operator's own it
   is never put in a header.

7. **`traceparent` goes to the tiler and nowhere else.** The httpx instrumentation
   injects into every outbound request, which would tell OpenAI, Mistral, Reducto and
   an operator's model host our trace ids. A destination-aware propagator injects
   only for the tiler's host and port; other calls are still traced as client spans. The tiler
   continues the trace as a child of the API's httpx span.

## Considered alternatives

**The `logfire` SDK.** Rejected. `logfire.configure()` defaults to sending and to a
console exporter, and its Pydantic and Pydantic AI instrumentation records validation
inputs and agent prompts, which is exactly the content we keep out of spans. It
would pull a vendor SDK into two lock files (Python 3.14 and the tiler's 3.13) and
tie the config to one backend. Everything it adds over OpenTelemetry (its UI,
auto-instrumentation) is available by pointing OTLP at Logfire. Today's lock holds
only `logfire-api`, the no-op shim, and it stays that way.

**The gRPC exporter.** Rejected for the weight of `grpcio` wheels in both images; HTTP
is accepted by every backend named above.

**Global instrumentation with propagation everywhere.** Rejected: see 7.

**Starting the SDK in `lifespan`.** The provider is built in `create_app` because
the FastAPI middleware must be added before the app serves; instrumentors are
installed and removed in `lifespan`, and `uninstall` flushes the exporter.

## Consequences

- **Compose.** `infra/docker/compose.yaml` passes the four variables to the API and
  the tiler, empty by default. `infra/docker/compose.observability.yaml` (Jaeger,
  in memory) and `just observability-up` are for local development only.
- **Background work keeps its parent.** A task inherits the span that was current
  when it was created, so a Run's node spans join the trace of the request that
  started it. The scheduler shares one Project budget across Runs, so a node
  started by an earlier Run's task can hang under that Run's trace. That is a
  known imprecision, not a leak. Long-lived tasks (heartbeat, sender loop, cleanup)
  open no manual spans.
- **Room traces are separate.** `/room` is excluded, so `room.open` and each
  `room.command` are their own root traces. A command is not linked to the browser
  action that sent it until the web sends trace context.
- **Not yet propagated.** MCP tool calls re-enter the API over loopback (ADR 0023)
  and plugins run in process, so neither needs it; the browser does not yet send
  `traceparent`. Coalesced tiler renders (single flight) belong to the first caller's
  trace, and joiners are marked `grafy.tiler.single_flight=joined`.
- **Frontend error tracking connects here later.** The error boundary thread's
  reports should carry the `X-Request-ID` of the failed call, which the API already
  returns and exposes to the browser. Once the web wraps `fetch` to send a W3C
  `traceparent` (or runs the OpenTelemetry web SDK), the gateway passes the header
  through, CORS already allows it, and the FastAPI instrumentation continues the
  browser's trace, so an error report can store a `trace_id` and open the same trace.
  No Sentry SDK is added here.
- **Tests.** `tests/unit/api/test_observability.py` and `apps/tiler/tests/test_telemetry.py`
  use `InMemorySpanExporter`. Tracing-off is asserted by making exporter and provider
  construction fail.
