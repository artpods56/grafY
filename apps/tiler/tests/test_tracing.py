"""The tiler's spans, seen through the production redaction."""

from collections.abc import AsyncIterator, Callable

import httpx
import pytest
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter
from opentelemetry.trace import SpanKind

from grafy_tiler.app import create_app
from grafy_tiler.settings import Settings
from tests.conftest import Writer

TRACE_ID = "a" * 32
PARENT_SPAN_ID = "b" * 16


@pytest.fixture
def exporter() -> InMemorySpanExporter:
    return InMemorySpanExporter()


@pytest.fixture
async def traced(
    settings: Settings, exporter: InMemorySpanExporter
) -> AsyncIterator[httpx.AsyncClient]:
    app = create_app(settings, span_exporter=exporter)
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://tiler"
        ) as http,
    ):
        yield http


async def test_a_render_continues_the_trace_the_api_started(
    traced: httpx.AsyncClient,
    exporter: InMemorySpanExporter,
    auth: Callable[..., dict[str, str]],
    gray8: Writer,
) -> None:
    headers = auth(gray8("planted.tif").name)
    parent = {"traceparent": f"00-{TRACE_ID}-{PARENT_SPAN_ID}-01"}

    response = await traced.get(
        "/window?col=0&row=0&width=4&height=4&planted=1", headers=headers | parent
    )

    assert response.status_code == 200
    render, request = exporter.get_finished_spans()
    assert (render.name, request.name) == ("tile.render", "GET /window")
    assert request.kind is SpanKind.SERVER
    assert request.context is not None and request.parent is not None
    assert f"{request.context.trace_id:032x}" == TRACE_ID
    assert f"{request.parent.span_id:016x}" == PARENT_SPAN_ID
    assert render.parent is not None
    assert render.parent.span_id == request.context.span_id
    exported = render.to_json() + request.to_json()
    assert "planted" not in exported
    assert headers["X-Grafy-Grant"] not in exported


async def test_a_cached_thumbnail_does_not_render(
    traced: httpx.AsyncClient,
    exporter: InMemorySpanExporter,
    auth: Callable[..., dict[str, str]],
    gray8: Writer,
) -> None:
    headers = auth(gray8().name)
    await traced.get("/thumbnail", headers=headers)
    exporter.clear()

    await traced.get("/thumbnail", headers=headers)

    names = [span.name for span in exporter.get_finished_spans()]
    assert names == ["GET /thumbnail"]


async def test_an_unsampled_parent_and_a_probe_export_nothing(
    traced: httpx.AsyncClient,
    exporter: InMemorySpanExporter,
    auth: Callable[..., dict[str, str]],
    gray8: Writer,
) -> None:
    parent = {"traceparent": f"00-{TRACE_ID}-{PARENT_SPAN_ID}-00"}

    await traced.get("/health")
    await traced.get("/info", headers=auth(gray8().name) | parent)

    assert exporter.get_finished_spans() == ()


@pytest.mark.parametrize("enabled", [True, False])
def test_fastapi_never_configures_its_own_export(
    settings: Settings, monkeypatch: pytest.MonkeyPatch, enabled: bool
) -> None:
    monkeypatch.setenv("FASTAPI_OTEL_AUTO_CONFIGURE", "true")
    exporter = InMemorySpanExporter() if enabled else None

    telemetry = create_app(settings, span_exporter=exporter)._telemetry

    assert telemetry.get("auto_configure") is False
    assert telemetry.get("metrics") is False
    assert telemetry.get("logs") is False
    assert telemetry.get("tracing") is enabled


def test_tracing_without_a_destination_refuses_to_start(settings: Settings) -> None:
    enabled = settings.model_copy(update={"otel_enabled": True})

    with pytest.raises(ValueError, match="without a destination"):
        create_app(enabled)
