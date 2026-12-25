"""Where spans go: an OTLP/HTTP collector, or Logfire through the same protocol."""

import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from urllib.parse import unquote, urlsplit

from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.trace import SpanProcessor
from opentelemetry.sdk.trace.export import BatchSpanProcessor

from grafy_telemetry.redaction import RedactingSpanExporter

# One attempt may not hold up shutdown, and a request never waits for one.
EXPORT_TIMEOUT_SECONDS = 3.0

_HEADER_NAME = re.compile(r"[!#$%&'*+.^_`|~0-9A-Za-z-]+")
_LOGFIRE_TOKEN_REGION = re.compile(r"pylf_v[0-9]+_([a-z]+)_")
_LOGFIRE_ORIGINS = {
    "us": "https://logfire-us.pydantic.dev",
    "eu": "https://logfire-eu.pydantic.dev",
}


@dataclass(frozen=True, slots=True)
class OtlpDestination:
    """A complete traces URL and the headers that authenticate to it."""

    traces_url: str
    headers: Mapping[str, str] = field(default_factory=dict[str, str], repr=False)


def otlp_destination(
    *,
    endpoint: str | None,
    headers: str | None,
    logfire_token: str | None,
) -> OtlpDestination:
    """Choose the destination. A named collector wins over Logfire.

    An operator who names a collector gets that collector and nothing else, and
    the Logfire token is only ever sent to Logfire.
    """

    if endpoint is not None:
        return OtlpDestination(_traces_url(endpoint), _parsed_headers(headers))
    if logfire_token is None:
        raise ValueError(
            "Tracing is enabled without a destination: set OTEL_EXPORTER_OTLP_ENDPOINT "
            "or LOGFIRE_TOKEN"
        )
    # The SDK adds OTEL_EXPORTER_OTLP_HEADERS to every export, so a collector's
    # credential would travel to Logfire.
    if headers is not None:
        raise ValueError(
            "OTEL_EXPORTER_OTLP_HEADERS needs OTEL_EXPORTER_OTLP_ENDPOINT: unset it "
            "to export to Logfire"
        )
    logfire_token = logfire_token.strip()
    if not _is_header_value(logfire_token):
        raise ValueError("LOGFIRE_TOKEN cannot be sent in a header")
    region = _LOGFIRE_TOKEN_REGION.match(logfire_token)
    origin = _LOGFIRE_ORIGINS.get("us" if region is None else region.group(1))
    if origin is None:
        raise ValueError(
            "LOGFIRE_TOKEN names an unknown region: set OTEL_EXPORTER_OTLP_ENDPOINT "
            "and OTEL_EXPORTER_OTLP_HEADERS instead"
        )
    return OtlpDestination(_traces_url(origin), {"Authorization": logfire_token})


def batch_processor(destination: OtlpDestination) -> SpanProcessor:
    """Export redacted spans in batches. This starts the export thread."""

    exporter = OTLPSpanExporter(
        endpoint=destination.traces_url,
        headers=destination.headers,
        timeout=EXPORT_TIMEOUT_SECONDS,
    )
    return BatchSpanProcessor(RedactingSpanExporter(exporter))


def _traces_url(endpoint: str) -> str:
    parsed = urlsplit(endpoint)
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or parsed.username is not None
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError(
            "OTEL_EXPORTER_OTLP_ENDPOINT must be an http(s) base URL without "
            "credentials, query or fragment"
        )
    return endpoint.rstrip("/") + "/v1/traces"


def _parsed_headers(raw: str | None) -> dict[str, str]:
    headers: dict[str, str] = {}
    for pair in (raw or "").split(","):
        if not pair.strip():
            continue
        name, separator, value = pair.partition("=")
        name, value = name.strip(), unquote(value.strip())
        if (
            not separator
            or not _HEADER_NAME.fullmatch(name)
            or not _is_header_value(value)
        ):
            raise ValueError("OTEL_EXPORTER_OTLP_HEADERS must be name=value pairs")
        headers[name] = value
    return headers


def _is_header_value(value: str) -> bool:
    # The HTTP client refuses anything else when it sends, and the exporter then
    # logs the value in full.
    return value.isascii() and value.isprintable() and value == value.strip()
