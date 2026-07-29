from __future__ import annotations


class BastionError(Exception):
    """Safe base exception that never contains credentials or request bodies."""

    def __init__(
        self,
        message: str,
        *,
        request_id: str | None = None,
        retry_after_seconds: int | None = None,
        status: int | None = None,
    ) -> None:
        super().__init__(message)
        self.request_id = request_id
        self.retry_after_seconds = retry_after_seconds
        self.status = status


class AuthenticationError(BastionError):
    pass


class ValidationError(BastionError):
    pass


class NotFoundError(BastionError):
    pass


class ConflictError(BastionError):
    pass


class RateLimitError(BastionError):
    pass


class ServiceUnavailableError(BastionError):
    pass


class TimeoutError(BastionError):
    pass


class TransportError(BastionError):
    pass


class UnexpectedResponseError(BastionError):
    pass


class UnsupportedSchemaVersionError(UnexpectedResponseError):
    pass
