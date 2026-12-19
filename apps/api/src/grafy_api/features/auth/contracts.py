"""Browser credential names and session values used across HTTP surfaces."""

from dataclasses import dataclass, field

from grafy_core.domain.identity import AuthSession

SESSION_COOKIE = "grafy_session"
CSRF_COOKIE = "grafy_csrf"
OIDC_TRANSACTION_COOKIE = "grafy_oidc_transaction"


@dataclass(frozen=True, slots=True)
class BrowserAbuseKeys:
    browser_key: str
    network_key: str


@dataclass(frozen=True, slots=True)
class IssuedSession:
    session: AuthSession
    cookie_value: str = field(repr=False)
    csrf_value: str = field(repr=False)
