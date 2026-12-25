"""The tracer that Grafy's own spans use, and the trace ids that logs carry.

The provider is handed over here instead of being registered with OpenTelemetry.
FastMCP, Pydantic AI and the Mistral SDK all look up the global provider, and with
one registered they would start emitting spans of their own. See docs/adr/0039.
"""

from collections.abc import Iterator
from contextlib import contextmanager

from opentelemetry.trace import (
    NoOpTracerProvider,
    Tracer,
    TracerProvider,
    get_current_span,
)
from structlog.typing import EventDict, WrappedLogger

_provider: TracerProvider = NoOpTracerProvider()


@contextmanager
def use_tracer_provider(provider: TracerProvider) -> Iterator[None]:
    """Make ``tracer()`` record with ``provider`` until the block ends."""

    global _provider
    previous = _provider
    _provider = provider
    try:
        yield
    finally:
        _provider = previous


def tracer() -> Tracer:
    """Ask for this at each use: the provider arrives after the modules load."""

    return _provider.get_tracer("grafy_api")


def add_trace_ids(_: WrappedLogger, __: str, event_dict: EventDict) -> EventDict:
    """Name the current span in a log line, so a line and its trace find each other."""

    context = get_current_span().get_span_context()
    if context.is_valid:
        event_dict["trace_id"] = f"{context.trace_id:032x}"
        event_dict["span_id"] = f"{context.span_id:016x}"
    return event_dict
