"""The one failure a node computation raises, whatever stage found it."""

from typing import Sequence

from grafy_core.domain.run_failures import (
    FailureCode,
    FailureDetail,
    failure_code_of,
    failure_detail_of,
)


class NodeComputationError(RuntimeError):
    """One node instance cannot be computed.

    The scheduler records the message as the last failure of the instance's
    fingerprint, so this text is what a participant sees on a failed node: it
    names the node, its port and the connection at fault, and never a value.

    ``code`` and ``detail`` say why in a client's terms. Left out, the failure is
    ``internal``: something the author cannot fix on the canvas.
    """

    def __init__(
        self,
        message: str,
        *,
        code: FailureCode | None = None,
        detail: FailureDetail | None = None,
    ) -> None:
        super().__init__(message)
        self.code: FailureCode | None = code
        self.detail: FailureDetail | None = None if detail is None else dict(detail)

    @classmethod
    def caused_by(
        cls,
        message: str,
        cause: BaseException,
        *,
        extra: FailureDetail | None = None,
    ) -> "NodeComputationError":
        """Wrap ``cause``, keeping its code and detail, plus ``extra`` details."""

        detail = failure_detail_of(cause)
        if extra:
            detail = {**(detail or {}), **extra}
        return cls(message, code=failure_code_of(cause), detail=detail)


__all__: Sequence[str] = ["NodeComputationError"]
