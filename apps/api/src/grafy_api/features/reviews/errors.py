"""Failures reported by Review workflows."""


class ReviewError(Exception):
    """An HTTP-mappable failure of a review operation."""

    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


class ReviewNotFoundError(ReviewError):
    def __init__(self, detail: str = "Not found") -> None:
        super().__init__(404, detail)


class ReviewInvalidError(ReviewError):
    def __init__(self, detail: str) -> None:
        super().__init__(422, detail)


class ReviewConflictError(ReviewError):
    def __init__(self, detail: str) -> None:
        super().__init__(409, detail)
