"""Errors raised by upload lifecycle and stored-object registration."""

from __future__ import annotations

from grafy_core.domain.errors import FailureKind, FailureSpec, GrafyCoreError

from grafy_api.shared.failures import WorkbenchOperationError


class UploadTooLargeError(WorkbenchOperationError):
    """A file exceeds the configured per-upload byte limit."""

    failure_spec = FailureSpec(
        code="upload.too_large",
        kind=FailureKind.PAYLOAD_TOO_LARGE,
        public_message="Upload exceeds the configured limit",
        title="Upload too large",
    )


class UploadNotFoundError(WorkbenchOperationError):
    """No upload with that identifier exists in this workspace."""

    failure_spec = FailureSpec(
        code="upload.not_found",
        kind=FailureKind.NOT_FOUND,
        public_message="Upload not found",
        title="Upload not found",
    )


class UploadStateError(WorkbenchOperationError):
    """An upload is not in a state that allows the requested operation."""

    failure_spec = FailureSpec(
        code="upload.invalid_state",
        kind=FailureKind.VALIDATION,
        public_message="Upload is not in a valid state for this operation",
        title="Invalid upload state",
    )


class UploadExpiredError(UploadStateError):
    """An upload was abandoned for longer than its lifetime."""

    failure_spec = FailureSpec(
        code="upload.expired",
        kind=FailureKind.VALIDATION,
        public_message="Upload expired",
        title="Upload expired",
    )


class UploadTransportUnsupportedError(WorkbenchOperationError):
    """This deployment does not accept upload bytes through the API."""

    failure_spec = FailureSpec(
        code="upload.transport_unsupported",
        kind=FailureKind.NOT_FOUND,
        public_message="Upload content is accepted only through signed URLs",
        title="Upload transport unsupported",
    )


class UploadReceiveTimeoutError(GrafyCoreError):
    """The upload body did not finish arriving inside the receive window."""

    failure_spec = FailureSpec(
        code="upload.receive_timeout",
        kind=FailureKind.TIMEOUT,
        public_message="Upload body timed out",
        title="Upload timeout",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class UploadInvalidContentLengthError(GrafyCoreError):
    """The supplied Content-Length header is not a valid integer."""

    failure_spec = FailureSpec(
        code="upload.invalid_content_length",
        kind=FailureKind.BAD_REQUEST,
        public_message="Content-Length must be an integer",
        title="Invalid Content-Length",
    )


class UploadInspectionError(GrafyCoreError):
    """Stored upload bytes failed inspection."""

    failure_spec = FailureSpec(
        code="upload.inspection_failed",
        kind=FailureKind.VALIDATION,
        public_message="Uploaded file failed inspection",
        title="Upload inspection failed",
    )

    @property
    def public_message(self) -> str:
        return str(self)


class FileFormatMismatchError(UploadInspectionError):
    """A known extension's bytes disagree with the format that extension names."""

    failure_spec = FailureSpec(
        code="upload.file_format_mismatch",
        kind=FailureKind.VALIDATION,
        public_message="Uploaded file does not match its extension",
        title="File format mismatch",
    )

    def __init__(self, filename: str, expected: str) -> None:
        super().__init__(
            f"{filename!r} does not look like a {expected} file. "
            "Rename it or convert it, then try again."
        )
        self.filename = filename
        self.expected = expected


class RegisterStoredArtifactError(RuntimeError):
    """The stored object or registration arguments failed validation."""


__all__ = [
    "FileFormatMismatchError",
    "RegisterStoredArtifactError",
    "UploadExpiredError",
    "UploadInspectionError",
    "UploadInvalidContentLengthError",
    "UploadNotFoundError",
    "UploadReceiveTimeoutError",
    "UploadStateError",
    "UploadTooLargeError",
    "UploadTransportUnsupportedError",
]
