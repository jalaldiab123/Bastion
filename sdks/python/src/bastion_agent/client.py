from __future__ import annotations

import asyncio
import random
import secrets
import time
from collections.abc import AsyncIterable, Callable, Iterable
from typing import Any, TypeVar, cast
from urllib.parse import urlparse

import httpx

from ._validation import (
    CANONICAL_REQUEST_DIGEST,
    EXECUTION_REFERENCE,
    _identifier,
    canonical_json,
    is_bounded_scalar_object,
    is_safe_attributes,
    strict_json_loads,
    validate_authorization_request,
    validate_execution_authorization_complete_request,
    validate_execution_authorization_issue_request,
    validate_execution_authorization_redeem_request,
    validate_execution_result_request,
    validate_execution_start_request,
    validate_idempotency_key,
    validate_response,
    validate_uuid,
)
from .errors import (
    AuthenticationError,
    BastionError,
    ConflictError,
    NotFoundError,
    RateLimitError,
    ServiceUnavailableError,
    TimeoutError,
    TransportError,
    UnexpectedResponseError,
    ValidationError,
)
from .types import (
    AgentIdentityResponse,
    ApprovalStatusResponse,
    AuthorizationRequest,
    AuthorizationResponse,
    ExecutionAuthorizationCompleteRequest,
    ExecutionAuthorizationCompleteResponse,
    ExecutionAuthorizationIssueRequest,
    ExecutionAuthorizationIssueResponse,
    ExecutionAuthorizationRedeemRequest,
    ExecutionAuthorizationRedeemResponse,
    ExecutionResultRequest,
    ExecutionResultResponse,
    ExecutionStartRequest,
    ExecutionStartResponse,
    ExecutionStatusResponse,
    IdempotentResult,
)

T = TypeVar("T")
RETRYABLE = {429, 502, 503, 504}
MAX_RESPONSE_BYTES = 1_048_576


def generate_idempotency_key() -> str:
    return f"bst_{secrets.token_urlsafe(24)}"


class BastionClient:
    def __init__(
        self,
        *,
        base_url: str,
        credential: str,
        max_attempts: int = 3,
        request_timeout: float = 10.0,
        total_timeout: float = 30.0,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self._base_url = _base_url(base_url)
        self._credential = _credential(credential)
        self._max_attempts = _bounded(max_attempts, 1, 8, "max_attempts")
        self._request_timeout = float(_bounded_number(request_timeout, 0.1, 120, "request_timeout"))
        self._total_timeout = float(
            _bounded_number(total_timeout, self._request_timeout, 300, "total_timeout")
        )
        self._client = httpx.Client(
            base_url=self._base_url, follow_redirects=False, transport=transport
        )

    def __enter__(self) -> BastionClient:
        return self

    def __exit__(self, *_args: object) -> None:
        self.close()

    def close(self) -> None:
        self._client.close()

    def __repr__(self) -> str:
        return f"BastionClient(base_url={self._base_url!r}, credential=<redacted>)"

    def whoami(self) -> AgentIdentityResponse:
        return self._request("GET", "/v1/agent/whoami", validator=_identity)

    def authorize(
        self, request: AuthorizationRequest, *, idempotency_key: str | None = None
    ) -> IdempotentResult[AuthorizationResponse]:
        body = canonical_json(validate_authorization_request(cast(dict[str, Any], request)))
        key = validate_idempotency_key(idempotency_key or generate_idempotency_key())
        response = self._request(
            "POST", "/v1/authorize", body=body, idempotency_key=key, validator=_authorization
        )
        return IdempotentResult(response=response, idempotency_key=key)

    def get_approval_status(self, approval_request_id: str) -> ApprovalStatusResponse:
        return self._request(
            "GET",
            f"/v1/approval-requests/{validate_uuid(approval_request_id)}",
            validator=_approval,
        )

    def wait_for_approval(
        self, approval_request_id: str, *, max_wait: float, poll_interval: float = 1.0
    ) -> ApprovalStatusResponse:
        _bounded_number(max_wait, 0.001, 86_400, "max_wait")
        _bounded_number(poll_interval, 0.1, 60, "poll_interval")
        started = time.monotonic()
        attempt = 0
        while True:
            response = self.get_approval_status(approval_request_id)
            if response["status"] != "pending":
                return response
            remaining = max_wait - (time.monotonic() - started)
            if remaining <= 0:
                raise TimeoutError("Approval wait timed out")
            attempt += 1
            bounded = min(poll_interval * (2 ** (attempt - 1)), 5.0)
            time.sleep(
                min(
                    random.uniform(bounded / 2, bounded),  # noqa: S311 -- retry jitter
                    remaining,
                )
            )

    def start_execution(
        self, request: ExecutionStartRequest, *, idempotency_key: str | None = None
    ) -> IdempotentResult[ExecutionStartResponse]:
        body = canonical_json(validate_execution_start_request(cast(dict[str, Any], request)))
        key = validate_idempotency_key(idempotency_key or generate_idempotency_key())
        response = self._request(
            "POST", "/v1/executions", body=body, idempotency_key=key, validator=_execution_start
        )
        return IdempotentResult(response=response, idempotency_key=key)

    def report_execution_result(
        self,
        execution_id: str,
        request: ExecutionResultRequest,
        *,
        idempotency_key: str | None = None,
    ) -> IdempotentResult[ExecutionResultResponse]:
        body = canonical_json(validate_execution_result_request(cast(dict[str, Any], request)))
        key = validate_idempotency_key(idempotency_key or generate_idempotency_key())
        response = self._request(
            "POST",
            f"/v1/executions/{validate_uuid(execution_id)}/result",
            body=body,
            idempotency_key=key,
            validator=_execution_result,
        )
        return IdempotentResult(response=response, idempotency_key=key)

    def get_execution_status(self, execution_id: str) -> ExecutionStatusResponse:
        return self._request(
            "GET", f"/v1/executions/{validate_uuid(execution_id)}", validator=_execution_status
        )

    def issue_execution_authorization(
        self,
        request: ExecutionAuthorizationIssueRequest,
        *,
        idempotency_key: str | None = None,
    ) -> IdempotentResult[ExecutionAuthorizationIssueResponse]:
        body = canonical_json(
            validate_execution_authorization_issue_request(cast(dict[str, Any], request))
        )
        key = validate_idempotency_key(idempotency_key or generate_idempotency_key())
        response = self._request(
            "POST",
            "/v1/execution-authorizations",
            body=body,
            idempotency_key=key,
            validator=_execution_authorization_issue,
        )
        return IdempotentResult(response=response, idempotency_key=key)

    def _request(
        self,
        method: str,
        path: str,
        *,
        body: bytes | None = None,
        idempotency_key: str | None = None,
        validator: Callable[[Any], T],
    ) -> T:
        started = time.monotonic()
        for attempt in range(1, self._max_attempts + 1):
            remaining = self._total_timeout - (time.monotonic() - started)
            if remaining <= 0:
                raise TimeoutError("Bastion request timed out")
            response: httpx.Response | None = None
            try:
                request = self._client.build_request(
                    method,
                    path,
                    content=body,
                    headers=_headers(self._credential, body, idempotency_key),
                    timeout=min(self._request_timeout, remaining),
                )
                response = self._client.send(request, stream=True)
            except httpx.TimeoutException as error:
                if attempt == self._max_attempts:
                    raise TimeoutError("Bastion request timed out") from error
                _sleep_with_deadline(_retry_delay(attempt, None), started, self._total_timeout)
                continue
            except httpx.HTTPError as error:
                if attempt == self._max_attempts:
                    raise TransportError("Bastion transport failed") from error
                _sleep_with_deadline(_retry_delay(attempt, None), started, self._total_timeout)
                continue
            if 300 <= response.status_code < 400:
                response.close()
                raise UnexpectedResponseError(
                    "Bastion redirects are not accepted", status=response.status_code
                )
            if response.status_code in RETRYABLE and attempt < self._max_attempts:
                response.close()
                _sleep_with_deadline(
                    _retry_delay(attempt, response.headers.get("retry-after")),
                    started,
                    self._total_timeout,
                )
                continue
            try:
                payload = strict_json_loads(_bounded_response(response.iter_bytes()))
            finally:
                response.close()
            if response.is_error:
                raise _http_error(response, payload)
            return validator(payload)
        raise TransportError("Bastion transport failed")


class AsyncBastionClient:
    def __init__(
        self,
        *,
        base_url: str,
        credential: str,
        max_attempts: int = 3,
        request_timeout: float = 10.0,
        total_timeout: float = 30.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._base_url = _base_url(base_url)
        self._credential = _credential(credential)
        self._max_attempts = _bounded(max_attempts, 1, 8, "max_attempts")
        self._request_timeout = float(_bounded_number(request_timeout, 0.1, 120, "request_timeout"))
        self._total_timeout = float(
            _bounded_number(total_timeout, self._request_timeout, 300, "total_timeout")
        )
        self._client = httpx.AsyncClient(
            base_url=self._base_url, follow_redirects=False, transport=transport
        )

    def __repr__(self) -> str:
        return f"AsyncBastionClient(base_url={self._base_url!r}, credential=<redacted>)"

    async def __aenter__(self) -> AsyncBastionClient:
        return self

    async def __aexit__(self, *_args: object) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        await self._client.aclose()

    async def whoami(self) -> AgentIdentityResponse:
        return await self._request("GET", "/v1/agent/whoami", validator=_identity)

    async def authorize(
        self, request: AuthorizationRequest, *, idempotency_key: str | None = None
    ) -> IdempotentResult[AuthorizationResponse]:
        body = canonical_json(validate_authorization_request(cast(dict[str, Any], request)))
        key = validate_idempotency_key(idempotency_key or generate_idempotency_key())
        response = await self._request(
            "POST", "/v1/authorize", body=body, idempotency_key=key, validator=_authorization
        )
        return IdempotentResult(response=response, idempotency_key=key)

    async def get_approval_status(self, approval_request_id: str) -> ApprovalStatusResponse:
        return await self._request(
            "GET",
            f"/v1/approval-requests/{validate_uuid(approval_request_id)}",
            validator=_approval,
        )

    async def wait_for_approval(
        self, approval_request_id: str, *, max_wait: float, poll_interval: float = 1.0
    ) -> ApprovalStatusResponse:
        _bounded_number(max_wait, 0.001, 86_400, "max_wait")
        _bounded_number(poll_interval, 0.1, 60, "poll_interval")
        started = time.monotonic()
        attempt = 0
        while True:
            response = await self.get_approval_status(approval_request_id)
            if response["status"] != "pending":
                return response
            remaining = max_wait - (time.monotonic() - started)
            if remaining <= 0:
                raise TimeoutError("Approval wait timed out")
            attempt += 1
            bounded = min(poll_interval * (2 ** (attempt - 1)), 5.0)
            await asyncio.sleep(
                min(
                    random.uniform(bounded / 2, bounded),  # noqa: S311 -- retry jitter
                    remaining,
                )
            )

    async def start_execution(
        self, request: ExecutionStartRequest, *, idempotency_key: str | None = None
    ) -> IdempotentResult[ExecutionStartResponse]:
        body = canonical_json(validate_execution_start_request(cast(dict[str, Any], request)))
        key = validate_idempotency_key(idempotency_key or generate_idempotency_key())
        response = await self._request(
            "POST", "/v1/executions", body=body, idempotency_key=key, validator=_execution_start
        )
        return IdempotentResult(response=response, idempotency_key=key)

    async def report_execution_result(
        self,
        execution_id: str,
        request: ExecutionResultRequest,
        *,
        idempotency_key: str | None = None,
    ) -> IdempotentResult[ExecutionResultResponse]:
        body = canonical_json(validate_execution_result_request(cast(dict[str, Any], request)))
        key = validate_idempotency_key(idempotency_key or generate_idempotency_key())
        response = await self._request(
            "POST",
            f"/v1/executions/{validate_uuid(execution_id)}/result",
            body=body,
            idempotency_key=key,
            validator=_execution_result,
        )
        return IdempotentResult(response=response, idempotency_key=key)

    async def get_execution_status(self, execution_id: str) -> ExecutionStatusResponse:
        return await self._request(
            "GET", f"/v1/executions/{validate_uuid(execution_id)}", validator=_execution_status
        )

    async def issue_execution_authorization(
        self,
        request: ExecutionAuthorizationIssueRequest,
        *,
        idempotency_key: str | None = None,
    ) -> IdempotentResult[ExecutionAuthorizationIssueResponse]:
        body = canonical_json(
            validate_execution_authorization_issue_request(cast(dict[str, Any], request))
        )
        key = validate_idempotency_key(idempotency_key or generate_idempotency_key())
        response = await self._request(
            "POST",
            "/v1/execution-authorizations",
            body=body,
            idempotency_key=key,
            validator=_execution_authorization_issue,
        )
        return IdempotentResult(response=response, idempotency_key=key)

    async def _request(
        self,
        method: str,
        path: str,
        *,
        body: bytes | None = None,
        idempotency_key: str | None = None,
        validator: Callable[[Any], T],
    ) -> T:
        started = time.monotonic()
        for attempt in range(1, self._max_attempts + 1):
            remaining = self._total_timeout - (time.monotonic() - started)
            if remaining <= 0:
                raise TimeoutError("Bastion request timed out")
            response: httpx.Response | None = None
            try:
                request = self._client.build_request(
                    method,
                    path,
                    content=body,
                    headers=_headers(self._credential, body, idempotency_key),
                    timeout=min(self._request_timeout, remaining),
                )
                response = await self._client.send(request, stream=True)
            except httpx.TimeoutException as error:
                if attempt == self._max_attempts:
                    raise TimeoutError("Bastion request timed out") from error
                await _async_sleep_with_deadline(
                    _retry_delay(attempt, None), started, self._total_timeout
                )
                continue
            except httpx.HTTPError as error:
                if attempt == self._max_attempts:
                    raise TransportError("Bastion transport failed") from error
                await _async_sleep_with_deadline(
                    _retry_delay(attempt, None), started, self._total_timeout
                )
                continue
            if 300 <= response.status_code < 400:
                await response.aclose()
                raise UnexpectedResponseError(
                    "Bastion redirects are not accepted", status=response.status_code
                )
            if response.status_code in RETRYABLE and attempt < self._max_attempts:
                await response.aclose()
                await _async_sleep_with_deadline(
                    _retry_delay(attempt, response.headers.get("retry-after")),
                    started,
                    self._total_timeout,
                )
                continue
            try:
                payload = strict_json_loads(await _async_bounded_response(response.aiter_bytes()))
            finally:
                await response.aclose()
            if response.is_error:
                raise _http_error(response, payload)
            return validator(payload)
        raise TransportError("Bastion transport failed")


class BastionExecutorClient:
    """Trusted server-side executor client (redeem/complete only).

    Deliberately separate from BastionClient: it exposes no authorize,
    whoami, approval, execution-start, result-report, or issue methods.
    Use only with an executor-scoped credential held server-side.
    """

    def __init__(
        self,
        *,
        base_url: str,
        credential: str,
        max_attempts: int = 3,
        request_timeout: float = 10.0,
        total_timeout: float = 30.0,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self._base_url = _base_url(base_url)
        self._credential = _credential(credential)
        self._max_attempts = _bounded(max_attempts, 1, 8, "max_attempts")
        self._request_timeout = float(_bounded_number(request_timeout, 0.1, 120, "request_timeout"))
        self._total_timeout = float(
            _bounded_number(total_timeout, self._request_timeout, 300, "total_timeout")
        )
        self._client = httpx.Client(
            base_url=self._base_url, follow_redirects=False, transport=transport
        )

    def __enter__(self) -> BastionExecutorClient:
        return self

    def __exit__(self, *_args: object) -> None:
        self.close()

    def close(self) -> None:
        self._client.close()

    def __repr__(self) -> str:
        return f"BastionExecutorClient(base_url={self._base_url!r}, credential=<redacted>)"

    def redeem_execution_authorization(
        self,
        request: ExecutionAuthorizationRedeemRequest,
        *,
        idempotency_key: str | None = None,
    ) -> IdempotentResult[ExecutionAuthorizationRedeemResponse]:
        body = canonical_json(
            validate_execution_authorization_redeem_request(cast(dict[str, Any], request))
        )
        key = validate_idempotency_key(idempotency_key or generate_idempotency_key())
        response = self._request(
            "POST",
            "/v1/execution-authorizations/redeem",
            body=body,
            idempotency_key=key,
            validator=_execution_authorization_redeem,
        )
        return IdempotentResult(response=response, idempotency_key=key)

    def complete_execution_authorization(
        self,
        execution_authorization_id: str,
        request: ExecutionAuthorizationCompleteRequest,
        *,
        idempotency_key: str | None = None,
    ) -> IdempotentResult[ExecutionAuthorizationCompleteResponse]:
        body = canonical_json(
            validate_execution_authorization_complete_request(cast(dict[str, Any], request))
        )
        key = validate_idempotency_key(idempotency_key or generate_idempotency_key())
        response = self._request(
            "POST",
            f"/v1/execution-authorizations/{validate_uuid(execution_authorization_id)}/complete",
            body=body,
            idempotency_key=key,
            validator=_execution_authorization_complete,
        )
        return IdempotentResult(response=response, idempotency_key=key)

    def _request(
        self,
        method: str,
        path: str,
        *,
        body: bytes | None = None,
        idempotency_key: str | None = None,
        validator: Callable[[Any], T],
    ) -> T:
        started = time.monotonic()
        for attempt in range(1, self._max_attempts + 1):
            remaining = self._total_timeout - (time.monotonic() - started)
            if remaining <= 0:
                raise TimeoutError("Bastion request timed out")
            response: httpx.Response | None = None
            try:
                request = self._client.build_request(
                    method,
                    path,
                    content=body,
                    headers=_headers(self._credential, body, idempotency_key),
                    timeout=min(self._request_timeout, remaining),
                )
                response = self._client.send(request, stream=True)
            except httpx.TimeoutException as error:
                if attempt == self._max_attempts:
                    raise TimeoutError("Bastion request timed out") from error
                _sleep_with_deadline(_retry_delay(attempt, None), started, self._total_timeout)
                continue
            except httpx.HTTPError as error:
                if attempt == self._max_attempts:
                    raise TransportError("Bastion transport failed") from error
                _sleep_with_deadline(_retry_delay(attempt, None), started, self._total_timeout)
                continue
            if 300 <= response.status_code < 400:
                response.close()
                raise UnexpectedResponseError(
                    "Bastion redirects are not accepted", status=response.status_code
                )
            if response.status_code in RETRYABLE and attempt < self._max_attempts:
                response.close()
                _sleep_with_deadline(
                    _retry_delay(attempt, response.headers.get("retry-after")),
                    started,
                    self._total_timeout,
                )
                continue
            try:
                payload = strict_json_loads(_bounded_response(response.iter_bytes()))
            finally:
                response.close()
            if response.is_error:
                raise _http_error(response, payload)
            return validator(payload)
        raise TransportError("Bastion transport failed")


class AsyncBastionExecutorClient:
    """Trusted server-side executor client (redeem/complete only)."""

    def __init__(
        self,
        *,
        base_url: str,
        credential: str,
        max_attempts: int = 3,
        request_timeout: float = 10.0,
        total_timeout: float = 30.0,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._base_url = _base_url(base_url)
        self._credential = _credential(credential)
        self._max_attempts = _bounded(max_attempts, 1, 8, "max_attempts")
        self._request_timeout = float(_bounded_number(request_timeout, 0.1, 120, "request_timeout"))
        self._total_timeout = float(
            _bounded_number(total_timeout, self._request_timeout, 300, "total_timeout")
        )
        self._client = httpx.AsyncClient(
            base_url=self._base_url, follow_redirects=False, transport=transport
        )

    def __repr__(self) -> str:
        return f"AsyncBastionExecutorClient(base_url={self._base_url!r}, credential=<redacted>)"

    async def __aenter__(self) -> AsyncBastionExecutorClient:
        return self

    async def __aexit__(self, *_args: object) -> None:
        await self.aclose()

    async def aclose(self) -> None:
        await self._client.aclose()

    async def redeem_execution_authorization(
        self,
        request: ExecutionAuthorizationRedeemRequest,
        *,
        idempotency_key: str | None = None,
    ) -> IdempotentResult[ExecutionAuthorizationRedeemResponse]:
        body = canonical_json(
            validate_execution_authorization_redeem_request(cast(dict[str, Any], request))
        )
        key = validate_idempotency_key(idempotency_key or generate_idempotency_key())
        response = await self._request(
            "POST",
            "/v1/execution-authorizations/redeem",
            body=body,
            idempotency_key=key,
            validator=_execution_authorization_redeem,
        )
        return IdempotentResult(response=response, idempotency_key=key)

    async def complete_execution_authorization(
        self,
        execution_authorization_id: str,
        request: ExecutionAuthorizationCompleteRequest,
        *,
        idempotency_key: str | None = None,
    ) -> IdempotentResult[ExecutionAuthorizationCompleteResponse]:
        body = canonical_json(
            validate_execution_authorization_complete_request(cast(dict[str, Any], request))
        )
        key = validate_idempotency_key(idempotency_key or generate_idempotency_key())
        response = await self._request(
            "POST",
            f"/v1/execution-authorizations/{validate_uuid(execution_authorization_id)}/complete",
            body=body,
            idempotency_key=key,
            validator=_execution_authorization_complete,
        )
        return IdempotentResult(response=response, idempotency_key=key)

    async def _request(
        self,
        method: str,
        path: str,
        *,
        body: bytes | None = None,
        idempotency_key: str | None = None,
        validator: Callable[[Any], T],
    ) -> T:
        started = time.monotonic()
        for attempt in range(1, self._max_attempts + 1):
            remaining = self._total_timeout - (time.monotonic() - started)
            if remaining <= 0:
                raise TimeoutError("Bastion request timed out")
            response: httpx.Response | None = None
            try:
                request = self._client.build_request(
                    method,
                    path,
                    content=body,
                    headers=_headers(self._credential, body, idempotency_key),
                    timeout=min(self._request_timeout, remaining),
                )
                response = await self._client.send(request, stream=True)
            except httpx.TimeoutException as error:
                if attempt == self._max_attempts:
                    raise TimeoutError("Bastion request timed out") from error
                await _async_sleep_with_deadline(
                    _retry_delay(attempt, None), started, self._total_timeout
                )
                continue
            except httpx.HTTPError as error:
                if attempt == self._max_attempts:
                    raise TransportError("Bastion transport failed") from error
                await _async_sleep_with_deadline(
                    _retry_delay(attempt, None), started, self._total_timeout
                )
                continue
            if 300 <= response.status_code < 400:
                await response.aclose()
                raise UnexpectedResponseError(
                    "Bastion redirects are not accepted", status=response.status_code
                )
            if response.status_code in RETRYABLE and attempt < self._max_attempts:
                await response.aclose()
                await _async_sleep_with_deadline(
                    _retry_delay(attempt, response.headers.get("retry-after")),
                    started,
                    self._total_timeout,
                )
                continue
            try:
                payload = strict_json_loads(await _async_bounded_response(response.aiter_bytes()))
            finally:
                await response.aclose()
            if response.is_error:
                raise _http_error(response, payload)
            return validator(payload)
        raise TransportError("Bastion transport failed")


def _headers(credential: str, body: bytes | None, key: str | None) -> dict[str, str]:
    headers = {"accept": "application/json", "authorization": f"Bearer {credential}"}
    if body is not None:
        headers["content-type"] = "application/json"
    if key is not None:
        headers["idempotency-key"] = key
    return headers


def _bounded_response(chunks: Iterable[bytes]) -> bytes:
    body = bytearray()
    for chunk in chunks:
        body.extend(chunk)
        if len(body) > MAX_RESPONSE_BYTES:
            raise ValidationError("Response body exceeds the SDK limit")
    return bytes(body)


async def _async_bounded_response(chunks: AsyncIterable[bytes]) -> bytes:
    body = bytearray()
    async for chunk in chunks:
        body.extend(chunk)
        if len(body) > MAX_RESPONSE_BYTES:
            raise ValidationError("Response body exceeds the SDK limit")
    return bytes(body)


def _http_error(response: httpx.Response, payload: Any) -> BastionError:
    request_id = (
        payload.get("requestId")
        if isinstance(payload, dict) and isinstance(payload.get("requestId"), str)
        else None
    )
    retry_after = _retry_after(response.headers.get("retry-after"))

    def error(error_type: type[BastionError], message: str) -> BastionError:
        return error_type(
            message,
            request_id=request_id,
            retry_after_seconds=retry_after,
            status=response.status_code,
        )

    if response.status_code == 400:
        return error(ValidationError, "Bastion rejected the request")
    if response.status_code == 401:
        return error(AuthenticationError, "Bastion authentication failed")
    if response.status_code == 404:
        return error(NotFoundError, "Bastion resource was not found")
    if response.status_code == 409:
        return error(ConflictError, "Bastion request conflicted")
    if response.status_code == 429:
        return error(RateLimitError, "Bastion rate limit exceeded")
    if response.status_code in {502, 503, 504}:
        return error(ServiceUnavailableError, "Bastion service is unavailable")
    return error(UnexpectedResponseError, "Bastion returned an unexpected response")


def _base_url(value: str) -> str:
    parsed = urlparse(value)
    local = parsed.hostname in {"localhost", "127.0.0.1", "::1"}
    if parsed.scheme != "https" and not (local and parsed.scheme == "http"):
        raise ValidationError("Invalid Bastion base URL")
    if (
        parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
        or parsed.path not in {"", "/"}
    ):
        raise ValidationError("Invalid Bastion base URL")
    return value.rstrip("/")


def _credential(value: str) -> str:
    if not 1 <= len(value) <= 256:
        raise ValidationError("Invalid credential configuration")
    return value


def _bounded(value: int, minimum: int, maximum: int, name: str) -> int:
    if isinstance(value, bool) or not isinstance(value, int) or not minimum <= value <= maximum:
        raise ValidationError(f"Invalid {name}")
    return value


def _bounded_number(value: float, minimum: float, maximum: float, name: str) -> float:
    if (
        isinstance(value, bool)
        or not isinstance(value, (int, float))
        or not minimum <= value <= maximum
    ):
        raise ValidationError(f"Invalid {name}")
    return float(value)


def _retry_after(value: str | None) -> int | None:
    if value is None or not value.isdigit() or len(value) > 6:
        return None
    return min(int(value), 300)


def _retry_delay(attempt: int, retry_after: str | None) -> float:
    parsed = _retry_after(retry_after)
    if parsed is not None:
        return float(parsed)
    base = min(0.25 * (2 ** (attempt - 1)), 2.0)
    return random.uniform(base / 2, base)  # noqa: S311 -- retry jitter, never cryptographic


def _sleep_with_deadline(delay: float, started: float, total_timeout: float) -> None:
    remaining = total_timeout - (time.monotonic() - started)
    if remaining <= 0:
        raise TimeoutError("Bastion request timed out")
    time.sleep(min(delay, remaining))
    if time.monotonic() - started >= total_timeout:
        raise TimeoutError("Bastion request timed out")


async def _async_sleep_with_deadline(delay: float, started: float, total_timeout: float) -> None:
    remaining = total_timeout - (time.monotonic() - started)
    if remaining <= 0:
        raise TimeoutError("Bastion request timed out")
    await asyncio.sleep(min(delay, remaining))
    if time.monotonic() - started >= total_timeout:
        raise TimeoutError("Bastion request timed out")


def _identity(value: Any) -> AgentIdentityResponse:
    result = validate_response(
        value,
        None,
        {"identity", "requestId", "service", "status", "timestamp"},
        {"identity", "requestId", "service", "status", "timestamp"},
    )
    identity = result["identity"]
    if (
        result["service"] != "bastion-gateway"
        or result["status"] != "authenticated"
        or not isinstance(identity, dict)
        or set(identity)
        != {
            "agentDisplayName",
            "agentId",
            "agentStatus",
            "credentialPublicPrefix",
            "environmentId",
            "organizationId",
        }
        or identity["agentStatus"] != "active"
        or not all(
            _is_uuid(identity[key]) for key in ("agentId", "environmentId", "organizationId")
        )
        or not all(
            isinstance(identity[key], str) for key in ("agentDisplayName", "credentialPublicPrefix")
        )
        or not _is_uuid(result["requestId"])
        or not _is_timestamp(result["timestamp"])
    ):
        raise ValidationError("Bastion returned an invalid response")
    return cast(AgentIdentityResponse, result)


def _authorization(value: Any) -> AuthorizationResponse:
    required = {
        "decidedAt",
        "decisionId",
        "defaulted",
        "effect",
        "engineVersion",
        "idempotentReplay",
        "matchedRules",
        "reasonCode",
        "requestId",
        "schemaVersion",
        "systemFailure",
    }
    result = validate_response(value, 2, required, required | {"approval"})
    if (
        result["effect"] not in {"allow", "approval_required", "deny"}
        or not _is_uuid(result["requestId"])
        or not _is_uuid(result["decisionId"])
        or not _is_timestamp(result["decidedAt"])
        or not isinstance(result["reasonCode"], str)
        or not isinstance(result["engineVersion"], str)
        or not isinstance(result["matchedRules"], list)
        or not isinstance(result["defaulted"], bool)
        or not isinstance(result["systemFailure"], bool)
        or not isinstance(result["idempotentReplay"], bool)
    ):
        raise ValidationError("Bastion returned an invalid response")
    approval = result.get("approval")
    if (result["effect"] == "approval_required") != (approval is not None):
        raise ValidationError("Bastion returned an invalid response")
    if approval is not None and not _valid_authorization_approval(approval):
        raise ValidationError("Bastion returned an invalid response")
    if not all(_valid_matched_rule(item) for item in result["matchedRules"]):
        raise ValidationError("Bastion returned an invalid response")
    return cast(AuthorizationResponse, result)


def _approval(value: Any) -> ApprovalStatusResponse:
    required = {
        "approvalRequestId",
        "authorizationDecisionId",
        "authorizationRequestId",
        "createdAt",
        "pendingExpiresAt",
        "resolvedAt",
        "schemaVersion",
        "status",
        "validUntil",
    }
    result = validate_response(value, 1, required, required | {"reasonCode"})
    if (
        result["status"] not in {"pending", "approved", "rejected", "expired"}
        or not all(
            _is_uuid(result[key])
            for key in (
                "approvalRequestId",
                "authorizationDecisionId",
                "authorizationRequestId",
            )
        )
        or not all(_is_timestamp(result[key]) for key in ("createdAt", "pendingExpiresAt"))
        or not _optional_timestamp(result["resolvedAt"])
        or not _optional_timestamp(result["validUntil"])
    ):
        raise ValidationError("Bastion returned an invalid response")
    status = result["status"]
    valid_state = (
        (
            status == "pending"
            and result["resolvedAt"] is None
            and result["validUntil"] is None
            and "reasonCode" not in result
        )
        or (
            status == "approved"
            and result["resolvedAt"] is not None
            and result["validUntil"] is not None
            and "reasonCode" not in result
        )
        or (
            status == "rejected"
            and result["resolvedAt"] is not None
            and result["validUntil"] is None
            and result.get("reasonCode") == "REJECTED_BY_HUMAN"
        )
        or (
            status == "expired"
            and result.get("reasonCode") is None
            and (result["validUntil"] is None or result["resolvedAt"] is not None)
        )
    )
    if not valid_state:
        raise ValidationError("Bastion returned an invalid response")
    return cast(ApprovalStatusResponse, result)


def _execution_start(value: Any) -> ExecutionStartResponse:
    keys = {
        "authorizationDecisionId",
        "authorizationRequestId",
        "executionId",
        "idempotentReplay",
        "schemaVersion",
        "startedAt",
        "status",
    }
    result = validate_response(value, 1, keys, keys)
    if (
        result["status"] != "started"
        or not all(
            _is_uuid(result[key])
            for key in ("authorizationDecisionId", "authorizationRequestId", "executionId")
        )
        or not _is_timestamp(result["startedAt"])
        or not isinstance(result["idempotentReplay"], bool)
    ):
        raise ValidationError("Bastion returned an invalid response")
    return cast(ExecutionStartResponse, result)


def _execution_result(value: Any) -> ExecutionResultResponse:
    keys = {
        "executionId",
        "idempotentReplay",
        "reportedAt",
        "resultCode",
        "schemaVersion",
        "startedAt",
        "status",
    }
    result = validate_response(value, 1, keys, keys)
    if (
        result["status"] not in {"succeeded", "failed"}
        or not _is_uuid(result["executionId"])
        or not _is_timestamp(result["startedAt"])
        or not _is_timestamp(result["reportedAt"])
        or result["reportedAt"] < result["startedAt"]
        or not _optional_string(result["resultCode"])
        or not isinstance(result["idempotentReplay"], bool)
    ):
        raise ValidationError("Bastion returned an invalid response")
    return cast(ExecutionResultResponse, result)


def _execution_status(value: Any) -> ExecutionStatusResponse:
    keys = {
        "authorizationDecisionId",
        "authorizationRequestId",
        "executionId",
        "reportedAt",
        "resultCode",
        "schemaVersion",
        "startedAt",
        "status",
    }
    result = validate_response(value, 1, keys, keys)
    if (
        result["status"] not in {"started", "succeeded", "failed"}
        or not all(
            _is_uuid(result[key])
            for key in ("authorizationDecisionId", "authorizationRequestId", "executionId")
        )
        or not _is_timestamp(result["startedAt"])
        or not _optional_timestamp(result["reportedAt"])
        or not _optional_string(result["resultCode"])
        or (
            result["status"] == "started"
            and (result["reportedAt"] is not None or result["resultCode"] is not None)
        )
        or (result["status"] != "started" and result["reportedAt"] is None)
    ):
        raise ValidationError("Bastion returned an invalid response")
    return cast(ExecutionStatusResponse, result)


def _execution_authorization_issue(value: Any) -> ExecutionAuthorizationIssueResponse:
    keys = {
        "authorizationDecisionId",
        "authorizationRequestId",
        "expiresAt",
        "executionAuthorizationId",
        "externalReference",
        "reference",
        "schemaVersion",
        "status",
    }
    result = validate_response(value, 1, keys, keys)
    if (
        result["status"] != "issued"
        or not all(
            _is_uuid(result[key])
            for key in (
                "authorizationDecisionId",
                "authorizationRequestId",
                "executionAuthorizationId",
            )
        )
        or not _is_timestamp(result["expiresAt"])
        or not _optional_string(result["externalReference"])
        or not isinstance(result["reference"], str)
        or EXECUTION_REFERENCE.fullmatch(result["reference"]) is None
    ):
        raise ValidationError("Bastion returned an invalid response")
    return cast(ExecutionAuthorizationIssueResponse, result)


def _execution_authorization_redeem(value: Any) -> ExecutionAuthorizationRedeemResponse:
    keys = {
        "authorizationDecisionId",
        "authorizationRequestId",
        "canonicalRequestDigest",
        "executionAuthorizationId",
        "externalReference",
        "presentedParams",
        "schemaVersion",
        "status",
    }
    result = validate_response(value, 1, keys, keys)
    if (
        result["status"] != "redeemed"
        or not all(
            _is_uuid(result[key])
            for key in (
                "authorizationDecisionId",
                "authorizationRequestId",
                "executionAuthorizationId",
            )
        )
        or not isinstance(result["canonicalRequestDigest"], str)
        or CANONICAL_REQUEST_DIGEST.fullmatch(result["canonicalRequestDigest"]) is None
        or not _optional_string(result["externalReference"])
        or not _valid_presented_params(result["presentedParams"])
    ):
        raise ValidationError("Bastion returned an invalid response")
    return cast(ExecutionAuthorizationRedeemResponse, result)


def _valid_presented_params(value: Any) -> bool:
    if not isinstance(value, dict):
        return False
    if set(value) != {"action", "approvalContext", "attributes", "resourceType", "tool"}:
        return False
    if not _is_identifier(value["action"]) or not _is_identifier(value["tool"]):
        return False
    resource = value["resourceType"]
    if resource is not None and not _is_identifier(resource):
        return False
    if not is_safe_attributes(value["attributes"]):
        return False
    context = value["approvalContext"]
    return context is None or is_bounded_scalar_object(context)


def _is_identifier(value: Any) -> bool:
    return _identifier(value)


def _execution_authorization_complete(
    value: Any,
) -> ExecutionAuthorizationCompleteResponse:
    keys = {
        "completedAt",
        "executionAuthorizationId",
        "idempotentReplay",
        "resultCode",
        "schemaVersion",
        "status",
    }
    result = validate_response(value, 1, keys, keys)
    if (
        result["status"] not in {"succeeded", "failed"}
        or not _is_uuid(result["executionAuthorizationId"])
        or not _is_timestamp(result["completedAt"])
        or not _optional_string(result["resultCode"])
        or not isinstance(result["idempotentReplay"], bool)
    ):
        raise ValidationError("Bastion returned an invalid response")
    return cast(ExecutionAuthorizationCompleteResponse, result)


def _is_uuid(value: Any) -> bool:
    try:
        return isinstance(value, str) and validate_uuid(value) == value
    except ValidationError:
        return False


def _is_timestamp(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    try:
        from datetime import datetime

        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.tzinfo is not None
    except ValueError:
        return False


def _optional_timestamp(value: Any) -> bool:
    return value is None or _is_timestamp(value)


def _optional_string(value: Any) -> bool:
    return value is None or isinstance(value, str)


def _valid_matched_rule(value: Any) -> bool:
    if not isinstance(value, dict):
        return False
    return (
        set(value)
        == {
            "effect",
            "policyId",
            "policyKey",
            "policyVersion",
            "policyVersionId",
            "reasonCode",
            "ruleKey",
        }
        and value["effect"] in {"allow", "approval_required", "deny"}
        and _is_uuid(value["policyId"])
        and _is_uuid(value["policyVersionId"])
        and isinstance(value["policyVersion"], int)
        and not isinstance(value["policyVersion"], bool)
        and value["policyVersion"] > 0
        and all(isinstance(value[key], str) for key in ("policyKey", "reasonCode", "ruleKey"))
    )


def _valid_authorization_approval(value: Any) -> bool:
    return (
        isinstance(value, dict)
        and set(value) == {"approvalRequestId", "expiresAt", "status", "statusPath"}
        and _is_uuid(value["approvalRequestId"])
        and _optional_timestamp(value["expiresAt"])
        and value["status"] in {"pending", "approved", "rejected", "expired"}
        and isinstance(value["statusPath"], str)
        and value["statusPath"] == f"/v1/approval-requests/{value['approvalRequestId']}"
    )
