"""Errors raised by upload lifecycle and stored-object registration."""

from __future__ import annotations

from grafy_api.shared.failures import WorkbenchOperationError


class UploadTooLargeError(WorkbenchOperationError):
    """A file exceeds the configured per-upload byte limit."""


class UploadNotFoundError(WorkbenchOperationError):
    """No upload with that identifier exists in this workspace."""


class UploadStateError(WorkbenchOperationError):
    """An upload is not in a state that allows the requested operation."""


class UploadExpiredError(UploadStateError):
    """An upload was abandoned for longer than its lifetime."""


class UploadTransportUnsupportedError(WorkbenchOperationError):
    """This deployment does not accept upload bytes through the API."""


class UploadInspectionError(Exception):
    """Stored upload bytes failed inspection."""


class FileFormatMismatchError(UploadInspectionError):
    """A known extension's bytes disagree with the format that extension names."""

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
    "UploadNotFoundError",
    "UploadStateError",
    "UploadTooLargeError",
    "UploadTransportUnsupportedError",
]
