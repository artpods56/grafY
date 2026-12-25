"""OpenID Connect discovery, key fetch, and ID token validation.

Discovery metadata and signing keys are cached in process once validated, and
are returned without a network call for five minutes. After that, a provider that
cannot be reached (DNS, connection, timeout, HTTP 408, 429 or 5xx) leaves the
last validated copy serving for a configured stale-if-error window. Any other
answer is a verdict rather than an outage: it drops the cached copy and fails
closed. After an outage the copy is served for a short while without asking
again. A forced key refresh, made for an unknown signing key, always asks and
never settles for the copy it is replacing.
"""

import asyncio
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from functools import partial
import hmac
import math
import time
from typing import Any, cast

from authlib.jose import JsonWebToken, JoseError
import httpx
import structlog

from grafy_shared.config import AuthConfig

from grafy_api.ports.oidc import (
    ProviderMetadata,
    OidcProtocolError,
    OidcProviderUnavailableError,
    require_config_value,
)
from grafy_api.shared.secret_digest import digest_secret

logger = structlog.get_logger(__name__)

_FRESH_SECONDS = 300.0
# How long an outage is believed, so that each sign-in does not wait out a timeout.
_OUTAGE_RETRY_SECONDS = 30.0
# The request never got a whole answer. A malformed or refused request is not
# listed: httpx raises those as other TransportError subclasses.
_TRANSPORT_OUTAGES = (
    httpx.NetworkError,
    httpx.TimeoutException,
    httpx.RemoteProtocolError,
    httpx.ProxyError,
)


def _is_outage_status(status_code: int) -> bool:
    return status_code >= 500 or status_code in (408, 429)


class _ProviderOutage(OidcProviderUnavailableError):
    """The provider did not answer, so the last validated copy may still serve."""

    def __init__(self, code: str, *, reason: str) -> None:
        self.reason = reason
        super().__init__(code)


async def _fetch_json(url: str, *, unavailable_code: str) -> object:
    try:
        async with httpx.AsyncClient(timeout=5.0) as client:
            response = await client.get(url)
        response.raise_for_status()
        return response.json()
    except _TRANSPORT_OUTAGES as exc:
        raise _ProviderOutage(unavailable_code, reason=type(exc).__name__) from exc
    except httpx.HTTPStatusError as exc:
        status_code = exc.response.status_code
        if _is_outage_status(status_code):
            raise _ProviderOutage(
                unavailable_code, reason=f"http_{status_code}"
            ) from exc
        raise OidcProviderUnavailableError(unavailable_code) from exc
    except (httpx.HTTPError, httpx.InvalidURL, ValueError) as exc:
        raise OidcProviderUnavailableError(unavailable_code) from exc


def _is_key_set(payload: object) -> bool:
    """True for a JWK Set, or a bare key list, holding at least one typed key."""

    if isinstance(payload, dict):
        payload = cast(dict[str, object], payload).get("keys")
    if not isinstance(payload, list):
        return False
    keys = cast(list[object], payload)
    for key in keys:
        if not isinstance(key, dict):
            return False
        if not isinstance(cast(dict[str, object], key).get("kty"), str):
            return False
    return bool(keys)


class _ValidatedCache[Document]:
    """The last validated copy of one provider document.

    Callers that arrive while a fetch is in flight share its outcome, so a slow or
    unreachable provider is asked once, not once by every waiting request.
    """

    def __init__(
        self,
        *,
        fetch: Callable[[], Awaitable[Document]],
        stale_if_error_seconds: int,
        stale_event: str,
        clock: Callable[[], float],
    ) -> None:
        self._fetch = fetch
        self._stale_if_error_seconds = stale_if_error_seconds
        self._stale_event = stale_event
        self._clock = clock
        self._document: Document | None = None
        self._fetched_at = 0.0
        self._retry_at = 0.0
        # Builds the last fetch's error anew for each caller. A raised exception
        # must not be kept: its traceback holds the login's code and verifier.
        self._failure: Callable[[], OidcProtocolError] | None = None
        self._finished_fetches = 0
        self._lock = asyncio.Lock()

    async def get(self, *, force_refresh: bool = False) -> Document:
        if not force_refresh and self._document is not None:
            now = self._clock()
            age = now - self._fetched_at
            if age < _FRESH_SECONDS or (
                now < self._retry_at
                and age < _FRESH_SECONDS + self._stale_if_error_seconds
            ):
                return self._document
        finished_on_arrival = self._finished_fetches
        async with self._lock:
            if self._finished_fetches == finished_on_arrival:
                await self._refresh()
            document = self._document
            failure = self._failure
        if failure is None:
            return cast(Document, document)
        error = failure()
        if (
            isinstance(error, _ProviderOutage)
            and not force_refresh
            and document is not None
        ):
            age = self._clock() - self._fetched_at
            if age < _FRESH_SECONDS + self._stale_if_error_seconds:
                logger.warning(
                    self._stale_event,
                    age_seconds=int(age),
                    reason=error.reason,
                )
                return document
        raise error

    async def _refresh(self) -> None:
        try:
            document = await self._fetch()
        except _ProviderOutage as error:
            self._failure = partial(_ProviderOutage, error.code, reason=error.reason)
            self._retry_at = self._clock() + _OUTAGE_RETRY_SECONDS
        except OidcProtocolError as error:
            # The provider answered and was refused; nothing older vouches for it.
            self._document = None
            self._failure = partial(type(error), error.code)
            self._retry_at = 0.0
        else:
            self._document = document
            self._fetched_at = self._clock()
            self._failure = None
            self._retry_at = 0.0
        self._finished_fetches += 1


class OidcProvider:
    """The configured issuer's discovery document, JWKS, and token endpoint."""

    def __init__(
        self,
        auth: AuthConfig,
        *,
        callback_url: str,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._auth = auth
        self._callback_url = callback_url
        self._metadata = _ValidatedCache(
            fetch=self._fetch_metadata,
            stale_if_error_seconds=auth.oidc_discovery_stale_if_error_seconds,
            stale_event="oidc_discovery_stale",
            clock=clock,
        )
        self._signing_keys = _ValidatedCache(
            fetch=self._fetch_keys,
            stale_if_error_seconds=auth.oidc_jwks_stale_if_error_seconds,
            stale_event="oidc_jwks_stale",
            clock=clock,
        )

    async def discover(self) -> ProviderMetadata:
        return await self._metadata.get()

    async def keys(
        self, *, force_refresh: bool = False
    ) -> dict[str, object] | list[object]:
        return await self._signing_keys.get(force_refresh=force_refresh)

    async def _fetch_metadata(self) -> ProviderMetadata:
        issuer = require_config_value(self._auth.oidc_issuer)
        raw_payload = await _fetch_json(
            f"{issuer}/.well-known/openid-configuration",
            unavailable_code="provider_discovery_unavailable",
        )
        if not isinstance(raw_payload, dict):
            raise OidcProtocolError("invalid_provider_metadata")
        payload = cast(dict[str, object], raw_payload)
        if payload.get("issuer") != issuer:
            raise OidcProtocolError("provider_issuer_mismatch")
        authorization_endpoint = payload.get("authorization_endpoint")
        token_endpoint = payload.get("token_endpoint")
        jwks_uri = payload.get("jwks_uri")
        if not all(
            isinstance(value, str)
            for value in (authorization_endpoint, token_endpoint, jwks_uri)
        ):
            raise OidcProtocolError("invalid_provider_metadata")
        return ProviderMetadata(
            issuer=issuer,
            authorization_endpoint=cast(str, authorization_endpoint),
            token_endpoint=cast(str, token_endpoint),
            jwks_uri=cast(str, jwks_uri),
        )

    async def _fetch_keys(self) -> dict[str, object] | list[object]:
        metadata = await self.discover()
        payload = await _fetch_json(
            metadata.jwks_uri, unavailable_code="provider_keys_unavailable"
        )
        if not _is_key_set(payload):
            raise OidcProtocolError("invalid_provider_keys")
        return cast(dict[str, object] | list[object], payload)

    async def exchange_code(
        self,
        *,
        code: str,
        verifier: str,
        nonce_digest: bytes,
    ) -> dict[str, object]:
        metadata = await self.discover()
        data = {
            "grant_type": "authorization_code",
            "code": code,
            "redirect_uri": self._callback_url,
            "client_id": require_config_value(self._auth.oidc_client_id),
            "code_verifier": verifier,
        }
        if self._auth.oidc_client_secret is not None:
            data["client_secret"] = self._auth.oidc_client_secret.get_secret_value()
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                response = await client.post(metadata.token_endpoint, data=data)
        except _TRANSPORT_OUTAGES as exc:
            raise OidcProviderUnavailableError(
                "provider_token_endpoint_unavailable"
            ) from exc
        except (httpx.HTTPError, httpx.InvalidURL, ValueError) as exc:
            raise OidcProtocolError("provider_token_exchange_failed") from exc
        if _is_outage_status(response.status_code):
            raise OidcProviderUnavailableError("provider_token_endpoint_unavailable")
        if response.status_code != 200:
            raise OidcProtocolError("provider_token_exchange_failed")
        try:
            raw_payload = response.json()
        except (TypeError, ValueError) as exc:
            raise OidcProviderUnavailableError("invalid_token_response") from exc
        if not isinstance(raw_payload, dict):
            raise OidcProtocolError("missing_id_token")
        payload = cast(dict[str, object], raw_payload)
        id_token = payload.get("id_token")
        if not isinstance(id_token, str):
            raise OidcProtocolError("missing_id_token")
        return await self.validate_id_token(id_token, nonce_digest=nonce_digest)

    async def validate_id_token(
        self,
        encoded: str,
        *,
        nonce_digest: bytes,
    ) -> dict[str, object]:
        jwks = await self.keys()
        decoder: Any = JsonWebToken(self._auth.oidc_allowed_signing_algorithms)
        try:
            claims = decoder.decode(encoded, cast(Any, jwks))
        except (JoseError, ValueError, TypeError):
            try:
                refreshed_jwks = await self.keys(force_refresh=True)
                claims = decoder.decode(encoded, cast(Any, refreshed_jwks))
            except OidcProviderUnavailableError:
                raise
            except (JoseError, OidcProtocolError, ValueError, TypeError) as refresh_exc:
                raise OidcProtocolError("invalid_id_token") from refresh_exc
        try:
            claims.validate(leeway=60)
        except (JoseError, ValueError, TypeError) as exc:
            raise OidcProtocolError("invalid_id_token") from exc
        values = cast(dict[str, object], dict(claims))
        issuer = require_config_value(self._auth.oidc_issuer)
        if values.get("iss") != issuer:
            raise OidcProtocolError("invalid_issuer")
        audience = values.get("aud")
        client_id = require_config_value(self._auth.oidc_client_id)
        if isinstance(audience, str):
            audiences = [audience]
        elif isinstance(audience, list):
            audience_values = cast(list[object], audience)
            audiences = [item for item in audience_values if isinstance(item, str)]
            if len(audiences) != len(audience_values):
                raise OidcProtocolError("invalid_audience")
        else:
            raise OidcProtocolError("invalid_audience")
        if client_id not in audiences:
            raise OidcProtocolError("invalid_audience")
        authorized_party = values.get("azp")
        if authorized_party is not None and authorized_party != client_id:
            raise OidcProtocolError("invalid_authorized_party")
        if len(audiences) > 1 and authorized_party != client_id:
            raise OidcProtocolError("missing_authorized_party")
        if not isinstance(values.get("sub"), str):
            raise OidcProtocolError("missing_subject")
        nonce = values.get("nonce")
        if not isinstance(nonce, str) or not nonce:
            raise OidcProtocolError("missing_nonce")
        if not hmac.compare_digest(nonce_digest, digest_secret(nonce)):
            raise OidcProtocolError("invalid_nonce")
        # exp and iat are required finite numbers even when the library's
        # validate() only checks the claims that happen to be present.
        for claim in ("exp", "iat"):
            claim_value = values.get(claim)
            if (
                isinstance(claim_value, bool)
                or not isinstance(claim_value, (int, float))
                or not math.isfinite(claim_value)
            ):
                raise OidcProtocolError(f"missing_{claim}")
        now = datetime.now(UTC).timestamp()
        exp = cast(float, values["exp"])
        issued_at = cast(float, values["iat"])
        if exp <= now - 60:
            raise OidcProtocolError("expired_id_token")
        if issued_at > now + 60:
            raise OidcProtocolError("future_id_token")
        not_before = values.get("nbf")
        if not_before is not None and (
            isinstance(not_before, bool)
            or not isinstance(not_before, (int, float))
            or not math.isfinite(not_before)
            or not_before > now + 60
        ):
            raise OidcProtocolError("future_id_token")
        return values
