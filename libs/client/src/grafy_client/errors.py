import httpx
from pydantic import ConfigDict

from grafy_client.wire import ProblemDetails


class GrafyClientError(RuntimeError):
    def __init__(
        self,
        *,
        operation: str,
        detail: str,
        status_code: int | None = None,
        request_id: str | None = None,
    ) -> None:
        self.operation = operation
        self.detail = detail
        self.status_code = status_code
        self.request_id = request_id

        context = operation
        if status_code is not None:
            context += f" failed with HTTP {status_code}"
        else:
            context += " failed"
        if request_id is not None:
            context += f" (request {request_id})"
        super().__init__(f"{context}: {detail}")


class ExecutionTimeoutError(GrafyClientError):
    pass


class AuthenticationError(GrafyClientError):
    pass


class AuthorizationError(GrafyClientError):
    pass


class ConflictError(GrafyClientError):
    pass


class NotFoundError(GrafyClientError):
    pass


class RequestValidationError(GrafyClientError):
    pass


class ServerError(GrafyClientError):
    pass


class TransportError(GrafyClientError):
    pass


class InvalidResponseError(GrafyClientError):
    pass


class ErrorBody(ProblemDetails):
    """The API's RFC 9457 Problem Details envelope with its extensions."""

    model_config = ConfigDict(extra="allow")


def error_body(response: httpx.Response) -> ErrorBody:
    """Parse a raw 4xx or 5xx without changing how the response can be inspected."""
    if not response.is_error:
        raise ValueError("Expected an HTTP error response")
    return ErrorBody.model_validate_json(response.content)
