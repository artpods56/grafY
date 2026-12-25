"""Cookie and CSRF translation at the browser edge."""

import base64
import hashlib
import hmac
from secrets import token_urlsafe
from typing import cast

from fastapi import HTTPException, Request, Response, status
from fastapi.responses import HTMLResponse
from grafy_core.domain.identity import AuthSession

from grafy_api.features.auth.contracts import (
    CSRF_COOKIE,
    OIDC_TRANSACTION_COOKIE,
    SESSION_COOKIE,
    BrowserAbuseKeys,
    IssuedSession,
)
from grafy_api.ports.oidc import OidcProtocolError, OidcProviderUnavailableError
from grafy_api.shared.auth_dependencies import require_browser_origin
from grafy_api.shared.secret_digest import digest_secret


def set_session_cookies(
    response: Response,
    issued: IssuedSession,
    *,
    max_age: int,
    secure: bool,
) -> None:
    response.set_cookie(
        SESSION_COOKIE,
        issued.cookie_value,
        max_age=max_age,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/",
    )
    response.set_cookie(
        CSRF_COOKIE,
        issued.csrf_value,
        max_age=max_age,
        httponly=False,
        secure=secure,
        samesite="lax",
        path="/",
    )


def clear_session_cookies(response: Response) -> None:
    response.delete_cookie(SESSION_COOKIE, path="/")
    response.delete_cookie(CSRF_COOKIE, path="/")


def clear_transaction_cookie(response: Response) -> None:
    response.delete_cookie(OIDC_TRANSACTION_COOKIE, path="/api/v1/auth/oidc")


def set_transaction_cookie(
    response: Response,
    transaction_id: str,
    *,
    max_age: int,
    secure: bool,
) -> None:
    response.set_cookie(
        OIDC_TRANSACTION_COOKIE,
        transaction_id,
        max_age=max_age,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/api/v1/auth/oidc",
    )


def check_cookie_request(
    request: Request, *, trusted_browser_origins: frozenset[str]
) -> None:
    if request.method in {"GET", "HEAD", "OPTIONS"}:
        return
    require_browser_origin(request.headers.get("origin"), trusted_browser_origins)
    csrf_cookie = request.cookies.get(CSRF_COOKIE)
    csrf_header = request.headers.get("x-csrf-token")
    if csrf_cookie is None or csrf_header is None:
        raise HTTPException(status_code=403, detail="CSRF validation failed")
    session = cast(AuthSession, request.state.auth_session)
    if not hmac.compare_digest(csrf_cookie, csrf_header) or not hmac.compare_digest(
        session.csrf_digest,
        digest_secret(csrf_header),
    ):
        raise HTTPException(status_code=403, detail="CSRF validation failed")


_SIGN_IN_UNAVAILABLE = "Sign-in is temporarily unavailable."


def bounded_oidc_failure(error: OidcProtocolError) -> HTTPException:
    """The public body stays generic; callers audit ``error.code``."""

    if isinstance(error, OidcProviderUnavailableError):
        return HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=_SIGN_IN_UNAVAILABLE,
        )
    return HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail="OIDC callback failed",
    )


def is_browser_navigation(request: Request) -> bool:
    """True when a person's browser was sent here, not an API client."""

    return "text/html" in request.headers.get("accept", "")


def sign_in_unavailable_page(*, link_href: str, link_label: str) -> HTMLResponse:
    """The 503 for a browser, which would otherwise show the problem JSON.

    Both arguments go into the markup unescaped, so pass only literals.
    """

    return HTMLResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        headers={"Cache-Control": "no-store"},
        content=(
            '<!doctype html><html lang="en"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width, initial-scale=1">'
            '<meta name="color-scheme" content="light dark">'
            f"<title>{_SIGN_IN_UNAVAILABLE}</title>"
            "<style>body{font-family:system-ui,sans-serif;max-width:32rem;"
            "margin:20vh auto;padding:0 1.5rem;line-height:1.5}</style></head>"
            f"<body><h1>{_SIGN_IN_UNAVAILABLE}</h1>"
            "<p>Grafy could not reach the identity provider. "
            "Try again in a few minutes.</p>"
            f'<p><a href="{link_href}">{link_label}</a></p></body></html>'
        ),
    )


BROWSER_ABUSE_COOKIE = "grafy_browser_abuse"
_BROWSER_ABUSE_COOKIE_MAX_AGE = 24 * 60 * 60
_BROWSER_COOKIE_CONTEXT = b"grafy.browser-abuse.v1\x00"


def request_browser_keys(
    request: object,
    *,
    secret: bytes,
) -> BrowserAbuseKeys:
    state = getattr(request, "state", None)
    cached_browser_key = getattr(state, "auth_browser_key", None)
    cached_network_key = getattr(state, "auth_network_key", None)
    if isinstance(cached_browser_key, str) and isinstance(cached_network_key, str):
        return BrowserAbuseKeys(
            browser_key=cached_browser_key,
            network_key=cached_network_key,
        )
    client = getattr(request, "client", None)
    host = getattr(client, "host", None)
    network_key = f"ip:{host}" if isinstance(host, str) and host else "ip:unknown"
    cookies = getattr(request, "cookies", {})
    supplied_cookie = cookies.get(BROWSER_ABUSE_COOKIE)
    browser_key = _verify_browser_abuse_cookie(supplied_cookie, secret)
    path = getattr(getattr(request, "url", None), "path", "")
    if browser_key is None:
        if isinstance(path, str) and "/auth/oidc/" not in path:
            browser_key = network_key
        else:
            browser_key = token_urlsafe(32)
    if state is not None:
        state.auth_browser_key = browser_key
        state.auth_network_key = network_key
    return BrowserAbuseKeys(
        browser_key=browser_key,
        network_key=network_key,
    )


def make_browser_abuse_cookie(browser_key: str, *, secret: bytes) -> str:
    payload = browser_key.encode("ascii")
    encoded_payload = _encode(payload)
    signature = hmac.new(
        secret,
        _BROWSER_COOKIE_CONTEXT + payload,
        hashlib.sha256,
    ).digest()
    return f"{encoded_payload}.{_encode(signature)}"


def set_browser_abuse_cookie(
    response: Response,
    browser_key: str,
    *,
    secret: bytes,
    secure: bool,
) -> None:
    response.set_cookie(
        BROWSER_ABUSE_COOKIE,
        make_browser_abuse_cookie(browser_key, secret=secret),
        max_age=_BROWSER_ABUSE_COOKIE_MAX_AGE,
        httponly=True,
        secure=secure,
        samesite="lax",
        path="/api/v1/auth/oidc",
    )


def _verify_browser_abuse_cookie(
    value: object,
    secret: bytes,
) -> str | None:
    if not isinstance(value, str) or len(value) > 256:
        return None
    parts = value.split(".")
    if len(parts) != 2:
        return None
    try:
        payload = _decode(parts[0])
        supplied_signature = _decode(parts[1])
        browser_key = payload.decode("ascii")
    except (UnicodeDecodeError, ValueError):
        return None
    if not browser_key or len(browser_key) > 128:
        return None
    expected_signature = hmac.new(
        secret,
        _BROWSER_COOKIE_CONTEXT + payload,
        hashlib.sha256,
    ).digest()
    if not hmac.compare_digest(supplied_signature, expected_signature):
        return None
    return browser_key


def _encode(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode("ascii")


def _decode(value: str) -> bytes:
    if not value or len(value) > 256:
        raise ValueError("encoded value is too long")
    return base64.b64decode(
        value + "=" * (-len(value) % 4),
        altchars=b"-_",
        validate=True,
    )
