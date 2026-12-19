from grafy_api.ports.oidc import OidcProtocolError


class OidcCallbackInternalError(Exception):
    """Safe internal callback failure with transaction lifecycle state."""

    def __init__(self, *, transaction_consumed: bool) -> None:
        self.transaction_consumed = transaction_consumed
        super().__init__("callback_internal_error")


def require_oidc_configuration(configured: bool) -> None:
    if not configured:
        raise OidcProtocolError("oidc_not_configured")
