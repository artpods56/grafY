"""Domain errors raised by the credentials feature."""

from collections.abc import Mapping
from dataclasses import asdict

from grafy_core.domain.credentials import (
    CredentialVerificationResult,
    CredentialVerificationStatus as Status,
)
from grafy_core.domain.errors import FailureKind, FailureSpec, GrafyCoreError


class CredentialValueError(GrafyCoreError):
    failure_spec = FailureSpec(
        code="credential.invalid_value",
        kind=FailureKind.VALIDATION,
        public_message="Invalid credential value",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class CredentialRateLimitError(GrafyCoreError):
    failure_spec = FailureSpec(
        code="credential.rate_limited",
        kind=FailureKind.CAPACITY,
        public_message="Too many credential attempts",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class CredentialChangedError(GrafyCoreError):
    failure_spec = FailureSpec(
        code="credential.changed",
        kind=FailureKind.CONFLICT,
        public_message="Credential changed during this operation",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class CredentialVerificationFailedError(GrafyCoreError):
    failure_spec = FailureSpec(
        code="credential.verification_failed",
        kind=FailureKind.VALIDATION,
        public_message="Credential verification failed",
        title="Credential verification failed",
    )

    def __init__(self, result: CredentialVerificationResult) -> None:
        super().__init__(result.message)
        self.result = result
        self.can_save_unverified = result.status in {
            Status.UNREACHABLE,
            Status.UNSUPPORTED,
        }

    @property
    def public_message(self) -> str:
        return self.result.message

    @property
    def extensions(self) -> Mapping[str, object]:
        return {
            "verification": asdict(self.result),
            "can_save_unverified": self.can_save_unverified,
        }
