# Errors and retries

Both SDKs expose equivalent errors: `BastionError`, `AuthenticationError`, `ValidationError`, `NotFoundError`, `ConflictError`, `RateLimitError`, `ServiceUnavailableError`, `TimeoutError`, `TransportError`, `UnexpectedResponseError`, and `UnsupportedSchemaVersionError`.

The default is three total attempts with bounded exponential jitter. Safe GETs and idempotent Bastion mutations may retry transport failures, timeouts, `429`, `502`, `503`, and `504`; a bounded numeric `Retry-After` is honored. The SDK does not retry `400`, `401`, `404`, `405`, `409`, malformed responses, or schema mismatch.

Retry delay is clamped to the remaining total deadline, including `Retry-After`. Timeout, transport
failure, and cancellation never become allow. Error messages and optional SDK log events omit
credentials, idempotency keys, bodies, metadata, and raw response data.
