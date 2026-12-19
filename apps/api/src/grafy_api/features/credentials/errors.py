"""Domain errors raised by the credentials feature."""

from grafy_core.domain.credentials import (
    CredentialVerificationResult,
    CredentialVerificationStatus as Status,
)


class CredentialValueError(ValueError):
    pass


class CredentialRateLimitError(RuntimeError):
    pass


class CredentialChangedError(RuntimeError):
    pass


class CredentialVerificationFailedError(ValueError):
    def __init__(self, result: CredentialVerificationResult) -> None:
        super().__init__(result.message)
        self.result = result
        self.can_save_unverified = result.status in {
            Status.UNREACHABLE,
            Status.UNSUPPORTED,
        }
