from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx
import pytest

from bastion_agent import (
    AsyncBastionClient,
    AuthenticationError,
    BastionClient,
    ConflictError,
    RateLimitError,
    ServiceUnavailableError,
    UnsupportedSchemaVersionError,
    ValidationError,
    generate_idempotency_key,
)
from bastion_agent.client import _approval, _authorization, _execution_status

FIXTURE = json.loads(
    (Path(__file__).parents[3] / "contracts/agent-api/fixtures/agent-api.json").read_text()
)
CREDENTIAL = (
    "bst_agent_v1.11111111-1111-4111-8111-111111111111.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
)


def response(body: Any, status: int = 200, headers: dict[str, str] | None = None) -> httpx.Response:
    return httpx.Response(status, json=body, headers=headers)


def test_shared_fixtures_and_exact_retry() -> None:
    calls: list[tuple[bytes, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append((request.content, request.headers["idempotency-key"]))
        if len(calls) == 1:
            return response(
                {"error": "service_unavailable", "requestId": "safe", "schemaVersion": 1}, 503
            )
        return response(FIXTURE["authorization"]["response"])

    with BastionClient(
        base_url="http://localhost:3001",
        credential=CREDENTIAL,
        transport=httpx.MockTransport(handler),
    ) as client:
        result = client.authorize(
            FIXTURE["authorization"]["request"], idempotency_key=FIXTURE["idempotencyKey"]
        )
    assert result.response["effect"] == "allow"
    assert result.idempotency_key == FIXTURE["idempotencyKey"]
    assert len(calls) == 2
    assert calls[0] == calls[1]


def test_conflict_is_not_retried() -> None:
    count = 0

    def handler(_request: httpx.Request) -> httpx.Response:
        nonlocal count
        count += 1
        return response({"error": "conflict", "requestId": "safe", "schemaVersion": 1}, 409)

    with BastionClient(
        base_url="http://localhost:3001",
        credential=CREDENTIAL,
        transport=httpx.MockTransport(handler),
    ) as client:
        with pytest.raises(ConflictError):
            client.authorize(
                FIXTURE["authorization"]["request"], idempotency_key=FIXTURE["idempotencyKey"]
            )
    assert count == 1


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("authentication", AuthenticationError),
        ("conflict", ConflictError),
        ("rateLimit", RateLimitError),
        ("serviceUnavailable", ServiceUnavailableError),
        ("validation", ValidationError),
    ],
)
def test_shared_error_fixtures_are_mapped_safely(name: str, expected: type[Exception]) -> None:
    fixture = FIXTURE["errors"][name]

    def handler(_request: httpx.Request) -> httpx.Response:
        headers = {"retry-after": fixture["retryAfter"]} if "retryAfter" in fixture else None
        return response(fixture["body"], fixture["status"], headers)

    with BastionClient(
        base_url="http://localhost:3001",
        credential=CREDENTIAL,
        max_attempts=1,
        transport=httpx.MockTransport(handler),
    ) as client:
        with pytest.raises(expected):
            client.whoami()


def test_authentication_error_does_not_leak_credential() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return response({"error": "unauthorized", "requestId": "safe", "schemaVersion": 1}, 401)

    with BastionClient(
        base_url="http://localhost:3001",
        credential=CREDENTIAL,
        transport=httpx.MockTransport(handler),
    ) as client:
        with pytest.raises(AuthenticationError) as caught:
            client.get_execution_status("44444444-4444-4444-8444-444444444444")
    assert CREDENTIAL not in str(caught.value)


def test_duplicate_response_key_is_rejected() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b'{"schemaVersion":2,"schemaVersion":2}')

    with BastionClient(
        base_url="http://localhost:3001",
        credential=CREDENTIAL,
        transport=httpx.MockTransport(handler),
    ) as client:
        with pytest.raises(ValidationError):
            client.authorize(
                FIXTURE["authorization"]["request"], idempotency_key=FIXTURE["idempotencyKey"]
            )


def test_unsupported_schema_version_is_rejected() -> None:
    def handler(_request: httpx.Request) -> httpx.Response:
        return response(FIXTURE["unsupportedResponse"])

    with BastionClient(
        base_url="http://localhost:3001",
        credential=CREDENTIAL,
        max_attempts=1,
        transport=httpx.MockTransport(handler),
    ) as client:
        with pytest.raises(UnsupportedSchemaVersionError):
            client.authorize(
                FIXTURE["authorization"]["request"],
                idempotency_key=FIXTURE["idempotencyKey"],
            )


@pytest.mark.asyncio
async def test_async_client_consumes_shared_fixture() -> None:
    async def handler(_request: httpx.Request) -> httpx.Response:
        return response(FIXTURE["executionStatus"])

    async with AsyncBastionClient(
        base_url="http://localhost:3001",
        credential=CREDENTIAL,
        transport=httpx.MockTransport(handler),
    ) as client:
        found = await client.get_execution_status("44444444-4444-4444-8444-444444444444")
    assert found["status"] == "succeeded"


def test_configuration_and_generated_key_boundaries() -> None:
    assert generate_idempotency_key().startswith("bst_")
    with pytest.raises(ValidationError):
        BastionClient(base_url="http://gateway.example.com", credential=CREDENTIAL)


def test_all_shared_lifecycle_fixtures_are_validated() -> None:
    for item in FIXTURE["authorizationResponses"].values():
        assert _authorization(item)["effect"] in {"allow", "approval_required", "deny"}
    for item in FIXTURE["approvalStatuses"].values():
        assert _approval(item)["status"] in {"pending", "approved", "rejected", "expired"}
    for item in FIXTURE["executionStatuses"].values():
        assert _execution_status(item)["status"] in {"started", "succeeded", "failed"}


def test_impossible_response_combinations_are_rejected() -> None:
    invalid_allow = {
        **FIXTURE["authorizationResponses"]["allow"],
        "approval": {
            "approvalRequestId": "33333333-3333-4333-8333-333333333333",
            "expiresAt": None,
            "status": "pending",
            "statusPath": "/v1/approval-requests/33333333-3333-4333-8333-333333333333",
        },
    }
    with pytest.raises(ValidationError):
        _authorization(invalid_allow)
    with pytest.raises(ValidationError):
        _execution_status(
            {
                **FIXTURE["executionStatuses"]["started"],
                "reportedAt": "2026-07-20T12:02:00.000Z",
            }
        )


def test_client_representation_redacts_credential() -> None:
    client = BastionClient(
        base_url="http://localhost:3001",
        credential=CREDENTIAL,
        transport=httpx.MockTransport(lambda _request: response({})),
    )
    try:
        assert CREDENTIAL not in repr(client)
        assert "credential=<redacted>" in repr(client)
    finally:
        client.close()
