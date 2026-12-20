"""Every failure code, raised where it really happens (slice 09, B1).

A failure carries a code and a detail beside its message, so a client can phrase
it and offer the fix. These tests raise each code at its real site and read it
back the way the scheduler does, through ``failure_code_of`` and
``failure_detail_of``.
"""

from uuid import UUID

import httpx
import httpx2
import pytest
from grafy_core.artifacts.documents import PdfFile
from grafy_core.domain.run_failures import failure_code_of, failure_detail_of
from grafy_core.nodes.context import UserFacingNodeError
from grafy_core.providers.http import ProviderRequest, post_json
from grafy_core.providers.clients import serve_client
from grafy_plugin_mistral.ocr import MistralOcrConfig, MistralOcrProviderError
from grafy_plugin_mistral.ocr_sdk import MistralOcrSdkProvider
from pydantic import SecretStr

WORKSPACE_ID = UUID("00000000-0000-0000-0000-000000000909")
CRAFT = "https://ai-test.ihpan.edu.pl/v1/ocr/craft/detect"


@pytest.mark.parametrize("status", [401, 403])
async def test_a_refused_key_in_provider_http_is_key_rejected(status: int) -> None:
    transport = httpx.MockTransport(lambda request: httpx.Response(status))
    request = ProviderRequest(
        service="CRAFT",
        url=CRAFT,
        payload={"image_base64": "AAA="},
        api_key=SecretStr("scoped-test"),
        attempts=1,
        timeout_seconds=30.0,
        max_response_bytes=1024,
    )

    with serve_client(httpx.AsyncClient(transport=transport)):
        with pytest.raises(UserFacingNodeError) as raised:
            await post_json(request)

    error = raised.value

    assert failure_code_of(error) == "key_rejected"
    assert failure_detail_of(error) == {
        "provider": "CRAFT",
        "status": status,
        "secret_name": "api_key",
    }


async def test_a_provider_that_keeps_failing_is_provider_unavailable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    async def no_wait(delay: float) -> None:
        del delay

    monkeypatch.setattr("grafy_core.providers.http.sleep", no_wait)
    transport = httpx.MockTransport(lambda request: httpx.Response(503))
    request = ProviderRequest(
        service="CRAFT",
        url=CRAFT,
        payload={"image_base64": "AAA="},
        api_key=SecretStr("scoped-test"),
        attempts=2,
        timeout_seconds=30.0,
        max_response_bytes=1024,
    )

    with serve_client(httpx.AsyncClient(transport=transport)):
        with pytest.raises(UserFacingNodeError) as raised:
            await post_json(request)

    error = raised.value

    assert failure_code_of(error) == "provider_unavailable"
    assert failure_detail_of(error) == {"provider": "CRAFT", "status": 503}


async def test_a_provider_nobody_can_reach_is_provider_unavailable() -> None:
    def unreachable(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    transport = httpx.MockTransport(unreachable)
    request = ProviderRequest(
        service="CRAFT",
        url=CRAFT,
        payload={"image_base64": "AAA="},
        api_key=SecretStr("scoped-test"),
        attempts=1,
        timeout_seconds=30.0,
        max_response_bytes=1024,
    )

    with serve_client(httpx.AsyncClient(transport=transport)):
        with pytest.raises(UserFacingNodeError) as raised:
            await post_json(request)

    error = raised.value

    assert failure_code_of(error) == "provider_unavailable"
    assert failure_detail_of(error) == {"provider": "CRAFT", "status": None}


async def test_a_request_the_provider_refused_is_the_steps_own_sentence() -> None:
    transport = httpx.MockTransport(lambda request: httpx.Response(400))
    request = ProviderRequest(
        service="CRAFT",
        url=CRAFT,
        payload={"image_base64": "AAA="},
        api_key=SecretStr("scoped-test"),
        attempts=1,
        timeout_seconds=30.0,
        max_response_bytes=1024,
    )

    with serve_client(httpx.AsyncClient(transport=transport)):
        with pytest.raises(UserFacingNodeError) as raised:
            await post_json(request)

    error = raised.value

    assert failure_code_of(error) == "step_reported"
    assert failure_detail_of(error) == {"message": "CRAFT returned HTTP 400"}


def _pdf() -> PdfFile:
    return PdfFile.from_content(
        b"%PDF-example", content_type="application/pdf", filename="report.pdf"
    )


def _mistral_answers(
    monkeypatch: pytest.MonkeyPatch, answer: httpx2.Response | Exception
) -> None:
    async def send(
        client: httpx2.AsyncClient,
        request: httpx2.Request,
        *,
        stream: bool = False,
        auth: object = None,
        follow_redirects: object = None,
    ) -> httpx2.Response:
        del client, stream, auth, follow_redirects
        if isinstance(answer, Exception):
            raise answer
        return httpx2.Response(
            status_code=answer.status_code,
            headers=answer.headers,
            content=answer.content,
            request=request,
        )

    monkeypatch.setattr(httpx2.AsyncClient, "send", send)


async def _mistral_failure() -> MistralOcrProviderError:
    with pytest.raises(MistralOcrProviderError) as raised:
        await MistralOcrSdkProvider().process(
            image=_pdf(),
            config=MistralOcrConfig(max_retries=0),
            api_key=SecretStr("secret-provider-key"),
            workspace_id=WORKSPACE_ID,
        )
    return raised.value


async def test_a_mistral_401_is_key_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    _mistral_answers(
        monkeypatch, httpx2.Response(401, json={"detail": "secret-provider-key"})
    )

    error = await _mistral_failure()

    assert failure_code_of(error) == "key_rejected"
    assert failure_detail_of(error) == {
        "provider": "mistral",
        "status": 401,
        "secret_name": "api_key",
    }
    assert "secret-provider-key" not in str(failure_detail_of(error))


async def test_an_unreachable_mistral_is_provider_unavailable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _mistral_answers(
        monkeypatch,
        httpx2.ConnectError(
            "refused", request=httpx2.Request("POST", "https://api.mistral.ai")
        ),
    )

    error = await _mistral_failure()

    assert failure_code_of(error) == "provider_unavailable"
    assert failure_detail_of(error) == {"provider": "mistral", "status": None}


async def test_a_mistral_5xx_is_provider_unavailable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _mistral_answers(monkeypatch, httpx2.Response(503, json={"detail": "busy"}))

    error = await _mistral_failure()

    assert failure_code_of(error) == "provider_unavailable"
    assert failure_detail_of(error) == {"provider": "mistral", "status": 503}
