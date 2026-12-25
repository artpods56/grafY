"""Caching of provider documents, and what an unreachable provider may fall back to."""

import asyncio
from collections.abc import Callable
from functools import partial
import gc
from typing import cast
import weakref

import httpx
import pytest
from authlib.jose import JsonWebKey, JsonWebToken
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from grafy_api.adapters.oidc import OidcProvider
from grafy_api.ports.oidc import OidcProtocolError, OidcProviderUnavailableError
from grafy_api.shared.secret_digest import digest_secret
from grafy_shared.config import AuthConfig
from pydantic import SecretStr
from structlog.testing import capture_logs

ISSUER = "https://issuer.example.test"
DISCOVERY = "/.well-known/openid-configuration"
JWKS = "/keys"
TOKEN = "/token"
METADATA: dict[str, object] = {
    "issuer": ISSUER,
    "authorization_endpoint": f"{ISSUER}/authorize",
    "token_endpoint": f"{ISSUER}{TOKEN}",
    "jwks_uri": f"{ISSUER}{JWKS}",
}
ROTATED_METADATA: dict[str, object] = {
    **METADATA,
    "authorization_endpoint": f"{ISSUER}/authorize-v2",
}
KEY_SET: dict[str, object] = {"keys": [{"kty": "RSA", "kid": "first"}]}

Answer = Callable[[], httpx.Response]


def json_answer(payload: object) -> Answer:
    return lambda: httpx.Response(200, json=payload)


def text_answer(status_code: int, text: str = "") -> Answer:
    return lambda: httpx.Response(status_code, text=text)


def transport_error(error: type[httpx.TransportError]) -> Answer:
    def answer() -> httpx.Response:
        raise error("provider unreachable")

    return answer


UNREACHABLE = transport_error(httpx.ConnectError)


class Clock:
    def __init__(self) -> None:
        self.now = 1_000.0

    def __call__(self) -> float:
        return self.now


class Issuer:
    """The provider's side of the wire: one answer per path, changed by the test."""

    def __init__(self) -> None:
        self.answers: dict[str, Answer] = {
            DISCOVERY: json_answer(METADATA),
            JWKS: json_answer(KEY_SET),
        }
        self.requests: list[str] = []
        self.received = asyncio.Event()
        self.release = asyncio.Event()
        self.release.set()

    async def handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request.url.path)
        self.received.set()
        await self.release.wait()
        return self.answers[request.url.path]()


@pytest.fixture
def issuer(monkeypatch: pytest.MonkeyPatch) -> Issuer:
    fake = Issuer()
    monkeypatch.setattr(
        httpx,
        "AsyncClient",
        partial(httpx.AsyncClient, transport=httpx.MockTransport(fake.handle)),
    )
    return fake


@pytest.fixture
def clock() -> Clock:
    return Clock()


def provider(
    clock: Clock,
    *,
    discovery_stale_seconds: int = 86400,
    jwks_stale_seconds: int = 3600,
) -> OidcProvider:
    return OidcProvider(
        AuthConfig(
            _env_file=None,  # pyright: ignore[reportCallIssue]
            oidc_issuer=ISSUER,
            oidc_client_id="grafy-client",
            oidc_auth_wrapping_key=SecretStr("test-wrapping-key"),
            oidc_discovery_stale_if_error_seconds=discovery_stale_seconds,
            oidc_jwks_stale_if_error_seconds=jwks_stale_seconds,
        ),
        callback_url="https://app.example.test/api/v1/auth/oidc/callback",
        clock=clock,
    )


async def test_fresh_discovery_is_served_without_asking_the_provider(
    issuer: Issuer, clock: Clock
) -> None:
    oidc = provider(clock)
    first = await oidc.discover()
    issuer.answers[DISCOVERY] = UNREACHABLE
    clock.now += 299

    second = await oidc.discover()

    assert second == first
    assert issuer.requests == [DISCOVERY]


@pytest.mark.parametrize(
    ("outage", "reason"),
    [
        (UNREACHABLE, "ConnectError"),
        (transport_error(httpx.ConnectTimeout), "ConnectTimeout"),
        (transport_error(httpx.ReadTimeout), "ReadTimeout"),
        (transport_error(httpx.RemoteProtocolError), "RemoteProtocolError"),
        (text_answer(500), "http_500"),
        (text_answer(503), "http_503"),
        (text_answer(429), "http_429"),
    ],
)
async def test_an_outage_serves_the_last_validated_discovery(
    issuer: Issuer, clock: Clock, outage: Answer, reason: str
) -> None:
    oidc = provider(clock)
    validated = await oidc.discover()
    issuer.answers[DISCOVERY] = outage
    clock.now += 600

    with capture_logs() as logs:
        served = await oidc.discover()

    assert served == validated
    assert logs == [
        {
            "event": "oidc_discovery_stale",
            "log_level": "warning",
            "age_seconds": 600,
            "reason": reason,
        }
    ]


@pytest.mark.parametrize(
    ("answer", "code"),
    [
        (
            json_answer({**METADATA, "issuer": "https://other.example.test"}),
            "provider_issuer_mismatch",
        ),
        (json_answer({"issuer": ISSUER}), "invalid_provider_metadata"),
        (json_answer(["not", "an", "object"]), "invalid_provider_metadata"),
        (
            text_answer(200, "<html>maintenance</html>"),
            "provider_discovery_unavailable",
        ),
        (text_answer(404), "provider_discovery_unavailable"),
        (text_answer(403), "provider_discovery_unavailable"),
        (text_answer(302), "provider_discovery_unavailable"),
    ],
)
async def test_a_refused_discovery_answer_never_falls_back_to_the_cache(
    issuer: Issuer, clock: Clock, answer: Answer, code: str
) -> None:
    oidc = provider(clock)
    await oidc.discover()
    issuer.answers[DISCOVERY] = answer
    clock.now += 600

    with pytest.raises(OidcProtocolError) as refused:
        await oidc.discover()
    issuer.answers[DISCOVERY] = UNREACHABLE
    with pytest.raises(OidcProviderUnavailableError) as afterwards:
        await oidc.discover()

    assert refused.value.code == code
    assert afterwards.value.code == "provider_discovery_unavailable"


async def test_an_outage_with_nothing_cached_is_unavailable(
    issuer: Issuer, clock: Clock
) -> None:
    oidc = provider(clock)
    issuer.answers[DISCOVERY] = UNREACHABLE

    with pytest.raises(OidcProviderUnavailableError) as failure:
        await oidc.discover()

    assert failure.value.code == "provider_discovery_unavailable"


@pytest.mark.parametrize(
    ("stale_seconds", "age", "served"),
    [
        (3600, 3899, True),
        (3600, 3900, False),
        (86400, 86699, True),
        (86400, 86700, False),
        (0, 300, False),
    ],
)
async def test_the_stale_window_starts_when_freshness_ends(
    issuer: Issuer, clock: Clock, stale_seconds: int, age: int, served: bool
) -> None:
    oidc = provider(clock, discovery_stale_seconds=stale_seconds)
    await oidc.discover()
    issuer.answers[DISCOVERY] = UNREACHABLE
    clock.now += age

    outcome = await asyncio.gather(oidc.discover(), return_exceptions=True)

    assert isinstance(outcome[0], OidcProviderUnavailableError) is not served


async def test_recovery_replaces_the_stale_discovery_and_restarts_freshness(
    issuer: Issuer, clock: Clock
) -> None:
    oidc = provider(clock)
    await oidc.discover()
    issuer.answers[DISCOVERY] = UNREACHABLE
    clock.now += 600
    await oidc.discover()
    issuer.answers[DISCOVERY] = json_answer(ROTATED_METADATA)
    clock.now += 30
    recovered = await oidc.discover()
    requests_at_recovery = len(issuer.requests)
    clock.now += 299

    cached = await oidc.discover()

    assert recovered.authorization_endpoint == f"{ISSUER}/authorize-v2"
    assert cached == recovered
    assert len(issuer.requests) == requests_at_recovery


async def test_an_outage_is_not_asked_about_again_for_a_while(
    issuer: Issuer, clock: Clock
) -> None:
    oidc = provider(clock)
    validated = await oidc.discover()
    issuer.answers[DISCOVERY] = UNREACHABLE
    clock.now += 600
    await oidc.discover()
    issuer.requests.clear()
    clock.now += 29

    served = [await oidc.discover(), await oidc.discover()]

    assert served == [validated, validated]
    assert issuer.requests == []


async def test_the_retry_pause_never_outlasts_the_stale_window(
    issuer: Issuer, clock: Clock
) -> None:
    oidc = provider(clock, discovery_stale_seconds=10)
    await oidc.discover()
    issuer.answers[DISCOVERY] = UNREACHABLE
    clock.now += 305
    await oidc.discover()
    clock.now += 5

    with pytest.raises(OidcProviderUnavailableError) as failure:
        await oidc.discover()

    assert failure.value.code == "provider_discovery_unavailable"


async def test_a_forced_refresh_asks_the_provider_during_the_retry_pause(
    issuer: Issuer, clock: Clock
) -> None:
    oidc = provider(clock)
    await oidc.keys()
    issuer.answers[JWKS] = UNREACHABLE
    clock.now += 600
    await oidc.keys()
    issuer.requests.clear()

    with pytest.raises(OidcProviderUnavailableError):
        await oidc.keys(force_refresh=True)

    assert issuer.requests == [JWKS]


@pytest.mark.parametrize("answer", [UNREACHABLE, text_answer(404)])
async def test_callers_sharing_a_failed_refresh_get_their_own_errors(
    issuer: Issuer, clock: Clock, answer: Answer
) -> None:
    oidc = provider(clock)
    issuer.answers[DISCOVERY] = answer
    issuer.release.clear()

    callers = asyncio.gather(
        *(oidc.discover() for _ in range(3)), return_exceptions=True
    )
    await issuer.received.wait()
    issuer.release.set()
    errors = await callers

    assert len({id(error) for error in errors}) == 3
    assert issuer.requests == [DISCOVERY]


@pytest.mark.parametrize("answer", [UNREACHABLE, text_answer(404)])
async def test_the_cache_does_not_retain_a_raised_error(
    issuer: Issuer, clock: Clock, answer: Answer
) -> None:
    oidc = provider(clock)
    issuer.answers[DISCOVERY] = answer

    with pytest.raises(OidcProviderUnavailableError) as failure:
        await oidc.discover()
    raised = weakref.ref(failure.value)
    del failure
    gc.collect()

    assert raised() is None


@pytest.mark.parametrize("answer", [json_answer(ROTATED_METADATA), UNREACHABLE])
async def test_concurrent_callers_share_one_refresh(
    issuer: Issuer, clock: Clock, answer: Answer
) -> None:
    oidc = provider(clock)
    await oidc.discover()
    clock.now += 600
    issuer.requests.clear()
    issuer.answers[DISCOVERY] = answer
    issuer.received.clear()
    issuer.release.clear()

    callers = asyncio.gather(*(oidc.discover() for _ in range(5)))
    await issuer.received.wait()
    issuer.release.set()
    results = await callers

    assert len(set(results)) == 1
    assert issuer.requests == [DISCOVERY]


@pytest.mark.parametrize("discovery_answer", [json_answer(METADATA), UNREACHABLE])
async def test_an_outage_serves_the_last_validated_keys(
    issuer: Issuer, clock: Clock, discovery_answer: Answer
) -> None:
    oidc = provider(clock, discovery_stale_seconds=0)
    validated = await oidc.keys()
    issuer.answers[DISCOVERY] = discovery_answer
    issuer.answers[JWKS] = UNREACHABLE
    clock.now += 600

    with capture_logs() as logs:
        served = await oidc.keys()

    assert served == validated
    assert [(entry["event"], entry["age_seconds"]) for entry in logs] == [
        ("oidc_jwks_stale", 600)
    ]


async def test_keys_past_their_shorter_window_are_unavailable(
    issuer: Issuer, clock: Clock
) -> None:
    oidc = provider(clock)
    await oidc.keys()
    issuer.answers[JWKS] = text_answer(502)
    clock.now += 300 + 3600

    with pytest.raises(OidcProviderUnavailableError) as failure:
        await oidc.keys()

    assert failure.value.code == "provider_keys_unavailable"


@pytest.mark.parametrize(
    "answer",
    [
        json_answer({"error": "temporarily_unavailable"}),
        json_answer({"keys": []}),
        json_answer({"keys": [{"kid": "no-type"}]}),
        json_answer("keys"),
        text_answer(200, "<html>maintenance</html>"),
        text_answer(404),
    ],
)
async def test_a_refused_key_set_never_falls_back_to_the_cache(
    issuer: Issuer, clock: Clock, answer: Answer
) -> None:
    oidc = provider(clock)
    await oidc.keys()
    issuer.answers[JWKS] = answer
    clock.now += 600

    with pytest.raises(OidcProtocolError):
        await oidc.keys()
    issuer.answers[JWKS] = UNREACHABLE
    with pytest.raises(OidcProviderUnavailableError):
        await oidc.keys()


async def test_a_malformed_jwks_uri_is_refused_and_drops_the_cached_keys(
    issuer: Issuer, clock: Clock
) -> None:
    oidc = provider(clock)
    await oidc.keys()
    issuer.answers[DISCOVERY] = json_answer(
        {**METADATA, "jwks_uri": "https://host:abc/keys"}
    )
    clock.now += 600

    with pytest.raises(OidcProviderUnavailableError) as refused:
        await oidc.keys()
    issuer.answers[DISCOVERY] = json_answer(METADATA)
    issuer.answers[JWKS] = UNREACHABLE
    clock.now += 600
    with pytest.raises(OidcProviderUnavailableError):
        await oidc.keys()

    assert refused.value.code == "provider_keys_unavailable"


def signing_key(kid: str) -> tuple[bytes, dict[str, object]]:
    private_bytes = rsa.generate_private_key(
        public_exponent=65537, key_size=2048
    ).private_bytes(
        serialization.Encoding.PEM,
        serialization.PrivateFormat.PKCS8,
        serialization.NoEncryption(),
    )
    jwk = cast(
        Callable[[bytes, dict[str, str]], object],
        JsonWebKey.import_key,
    )(private_bytes, {"kid": kid})
    as_dict = cast(Callable[[bool], dict[str, object]], getattr(jwk, "as_dict"))
    return private_bytes, as_dict(False)


def id_token(private_key: bytes, kid: str) -> str:
    encode = cast(
        Callable[[dict[str, str], dict[str, object], bytes], bytes],
        JsonWebToken(["RS256"]).encode,
    )
    encoded = encode(
        {"alg": "RS256", "kid": kid},
        {
            "iss": ISSUER,
            "aud": "grafy-client",
            "sub": "provider-user",
            "nonce": "expected-nonce",
            "iat": 1_700_000_000,
            "exp": 4_000_000_000,
        },
        private_key,
    )
    return encoded.decode("ascii")


async def test_an_unknown_kid_forces_a_refresh_of_still_fresh_keys(
    issuer: Issuer, clock: Clock
) -> None:
    _, old_public = signing_key("old")
    new_private, new_public = signing_key("new")
    oidc = provider(clock)
    issuer.answers[JWKS] = json_answer({"keys": [old_public]})
    await oidc.keys()
    issuer.answers[JWKS] = json_answer({"keys": [new_public]})

    claims = await oidc.validate_id_token(
        id_token(new_private, "new"),
        nonce_digest=digest_secret("expected-nonce"),
    )

    assert claims["sub"] == "provider-user"


async def test_an_unknown_kid_during_an_outage_does_not_settle_for_stale_keys(
    issuer: Issuer, clock: Clock
) -> None:
    _, old_public = signing_key("old")
    new_private, _ = signing_key("new")
    oidc = provider(clock)
    issuer.answers[JWKS] = json_answer({"keys": [old_public]})
    await oidc.keys()
    issuer.answers[JWKS] = UNREACHABLE

    with pytest.raises(OidcProviderUnavailableError) as failure:
        await oidc.validate_id_token(
            id_token(new_private, "new"),
            nonce_digest=digest_secret("expected-nonce"),
        )

    assert failure.value.code == "provider_keys_unavailable"


async def test_stale_keys_still_validate_a_known_kid(
    issuer: Issuer, clock: Clock
) -> None:
    private_key, public_key = signing_key("known")
    oidc = provider(clock)
    issuer.answers[JWKS] = json_answer({"keys": [public_key]})
    await oidc.keys()
    issuer.answers[DISCOVERY] = UNREACHABLE
    issuer.answers[JWKS] = UNREACHABLE
    clock.now += 600

    claims = await oidc.validate_id_token(
        id_token(private_key, "known"),
        nonce_digest=digest_secret("expected-nonce"),
    )

    assert claims["sub"] == "provider-user"


@pytest.mark.parametrize(
    ("answer", "code", "unavailable"),
    [
        (UNREACHABLE, "provider_token_endpoint_unavailable", True),
        (
            transport_error(httpx.ReadTimeout),
            "provider_token_endpoint_unavailable",
            True,
        ),
        (text_answer(503), "provider_token_endpoint_unavailable", True),
        (text_answer(200, "<html>maintenance</html>"), "invalid_token_response", True),
        (text_answer(400), "provider_token_exchange_failed", False),
        (text_answer(401), "provider_token_exchange_failed", False),
    ],
)
async def test_token_exchange_separates_an_outage_from_a_refusal(
    issuer: Issuer, clock: Clock, answer: Answer, code: str, unavailable: bool
) -> None:
    oidc = provider(clock)
    issuer.answers[TOKEN] = answer

    with pytest.raises(OidcProtocolError) as failure:
        await oidc.exchange_code(
            code="provider-code",
            verifier="verifier",
            nonce_digest=digest_secret("expected-nonce"),
        )

    assert failure.value.code == code
    assert isinstance(failure.value, OidcProviderUnavailableError) is unavailable
