"""The trace context the tiler receives, and what the request to it exports."""

import httpx
import pytest
from grafy_api.adapters.tiler import HttpTiler
from grafy_api.ports.tiler import ImageProxyError, TiffSource
from grafy_api.shared.tracing import use_tracer_provider
from grafy_shared.config.tiler import TilerConfig
from grafy_telemetry.redaction import RedactingSpanExporter
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

SOURCE = TiffSource("bucket", "PLANTED/scan.tif", "a" * 64, 100, 0)


async def test_every_attempt_continues_one_client_span() -> None:
    exporter = InMemorySpanExporter()
    provider = TracerProvider(shutdown_on_exit=False)
    provider.add_span_processor(SimpleSpanProcessor(RedactingSpanExporter(exporter)))
    received: list[httpx.Headers] = []

    async def unreachable(request: httpx.Request) -> httpx.Response:
        received.append(request.headers)
        raise httpx.ReadError("PLANTED", request=request)

    tiler = HttpTiler(
        TilerConfig(
            tiler_url="http://tiler:8100",  # pyright: ignore[reportArgumentType]
            tiler_shared_key="k" * 32,  # pyright: ignore[reportArgumentType]
        ),
        client=httpx.AsyncClient(transport=httpx.MockTransport(unreachable)),
    )

    with use_tracer_provider(provider), pytest.raises(ImageProxyError):
        await tiler.read_window(SOURCE, col=0, row=0, width=1, height=1)
    await tiler.close()

    (span,) = exporter.get_finished_spans()
    assert span.context is not None
    assert span.name == "tiler.request"
    assert span.attributes == {"grafy.tile_operation": "window"}
    ids = f"{span.context.trace_id:032x}-{span.context.span_id:016x}"
    parents = [headers["traceparent"] for headers in received]
    assert len(parents) == 2
    assert all(ids in parent for parent in parents)
    assert "PLANTED" not in span.to_json()
