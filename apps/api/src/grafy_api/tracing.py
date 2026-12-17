"""Where application code gets a tracer, whether or not tracing is on.

This module imports only the OpenTelemetry *API*, so the run runtime, uploads and the
realtime hub can open spans without importing the SDK, an exporter or HTTP. Until
``grafy_api.telemetry`` installs a provider the tracers are no-ops: no thread, no
socket, no export. See ``docs/adr/0031-observability-is-opt-in-opentelemetry.md``.

Spans carry identifiers (workspace, project, run, node type) and sizes. They never carry
user content, document bytes, credentials or PATs.
"""

import asyncio
from collections.abc import Iterator, Mapping
from contextlib import contextmanager

from opentelemetry.trace import (
    NoOpTracerProvider,
    Span,
    SpanKind,
    Status,
    StatusCode,
    Tracer,
    TracerProvider,
)
from opentelemetry.util.types import AttributeValue

_NO_OP: TracerProvider = NoOpTracerProvider()
_provider: TracerProvider = _NO_OP


def install_tracer_provider(provider: TracerProvider | None) -> None:
    """Make ``provider`` the one ``tracer`` hands out, or ``None`` to switch back off.

    Deliberately not ``opentelemetry.trace.set_tracer_provider``: that is set-once and
    process-global, so a library that happens to emit spans through it would start
    exporting without anyone having chosen to.
    """
    global _provider
    _provider = provider if provider is not None else _NO_OP


def tracer(name: str) -> Tracer:
    return _provider.get_tracer(name)


@contextmanager
def span(
    name: str,
    *,
    scope: str,
    attributes: Mapping[str, AttributeValue] | None = None,
    kind: SpanKind = SpanKind.INTERNAL,
) -> Iterator[Span]:
    """Run a block inside a span that never records an exception's message.

    The SDK's own exception recording stores ``str(exc)``, and a node's or a parser's
    message can quote the document it was reading. A failed block is marked with the
    exception's type only; the full error stays in the logs, where redaction already
    applies. A cancellation is not a failure and leaves the status unset.
    """
    with tracer(scope).start_as_current_span(
        name,
        kind=kind,
        attributes=attributes,
        record_exception=False,
        set_status_on_exception=False,
    ) as current:
        try:
            yield current
        except asyncio.CancelledError:
            raise
        except BaseException as error:
            current.set_attribute("error.type", type(error).__qualname__)
            current.set_status(Status(StatusCode.ERROR, type(error).__qualname__))
            raise
