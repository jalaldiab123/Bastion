from __future__ import annotations

import json
from typing import Any

import httpx
import pytest

from bastion_agent import (
    AsyncBastionClient,
    AsyncBastionExecutorClient,
    AuthenticationError,
    BastionClient,
    BastionError,
    BastionExecutorClient,
    ConflictError,
    TimeoutError,
    TransportError,
    ValidationError,
)

AGENT_CREDENTIAL = "bst_agent_v1.agent-secret-credential-for-tests"
EXECUTOR_CREDENTIAL = "bst_executor_v1.executor-secret-credential-for-tests"
DECISION_ID = "11111111-1111-4111-8111-111111111111"
REQUEST_ID = "22222222-2222-4222-8222-222222222222"
EXECUTION_AUTHORIZATION_ID = "33333333-3333-4333-8333-333333333333"
REFERENCE = "ref_" + "A" * 40
EXPIRES_AT = "2026-12-28T01:00:00.000Z"
COMPLETED_AT = "2026-12-28T00:30:00.000Z"
BASE_URL = "http://localhost:3001"


def issue_response() -> dict[str, Any]:
    return {
        "authorizationDecisionId": DECISION_ID,
        "authorizationRequestId": REQUEST_ID,
        "expiresAt": EXPIRES_AT,
        "executionAuthorizationId": EXECUTION_AUTHORIZATION_ID,
        "externalReference": None,
        "reference": REFERENCE,
        "schemaVersion": 1,
        "status": "issued",
    }


def redeem_response() -> dict[str, Any]:
    return {
        "authorizationDecisionId": DECISION_ID,
        "authorizationRequestId": REQUEST_ID,
        "canonicalRequestDigest": "a" * 64,
        "executionAuthorizationId": EXECUTION_AUTHORIZATION_ID,
        "externalReference": None,
        "presentedParams": {
            "action": "issue_refund",
            "approvalContext": None,
            "attributes": {
                "amount_cents": 5000,
                "currency": "USD",
                "order_eligible": True,
            },
            "resourceType": "support_refund",
            "tool": "support_refund",
        },
        "schemaVersion": 1,
        "status": "redeemed",
    }


def complete_response() -> dict[str, Any]:
    return {
        "completedAt": COMPLETED_AT,
        "executionAuthorizationId": EXECUTION_AUTHORIZATION_ID,
        "idempotentReplay": False,
        "resultCode": "REFUND_RECORDED",
        "schemaVersion": 1,
        "status": "succeeded",
    }


def issue_request() -> dict[str, Any]:
    return {"authorizationDecisionId": DECISION_ID, "schemaVersion": 1}


def redeem_request() -> dict[str, Any]:
    return {
        "action": "issue_refund",
        "attributes": {
            "amount_cents": 5000,
            "currency": "USD",
            "order_eligible": True,
        },
        "reference": REFERENCE,
        "resourceType": "support_refund",
        "schemaVersion": 1,
        "tool": "support_refund",
    }


def complete_request() -> dict[str, Any]:
    return {
        "outcome": "succeeded",
        "resultCode": "REFUND_RECORDED",
        "schemaVersion": 1,
    }


def happy_handler(requests: list[httpx.Request]) -> Any:
    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        path = request.url.path
        if path == "/v1/execution-authorizations":
            return httpx.Response(200, json=issue_response())
        if path == "/v1/execution-authorizations/redeem":
            return httpx.Response(200, json=redeem_response())
        if path.endswith("/complete"):
            return httpx.Response(200, json=complete_response())
        return httpx.Response(404, json={"error": "not_found", "schemaVersion": 1})

    return handler


def test_sync_happy_issue_redeem_complete() -> None:
    requests: list[httpx.Request] = []
    transport = httpx.MockTransport(happy_handler(requests))
    with BastionClient(
        base_url=BASE_URL, credential=AGENT_CREDENTIAL, transport=transport
    ) as agent:
        issued = agent.issue_execution_authorization(
            issue_request(), idempotency_key="issue-key-00000001"
        )
    assert issued.response["status"] == "issued"
    assert issued.response["reference"] == REFERENCE
    assert issued.idempotency_key == "issue-key-00000001"

    with BastionExecutorClient(
        base_url=BASE_URL, credential=EXECUTOR_CREDENTIAL, transport=transport
    ) as executor:
        redeemed = executor.redeem_execution_authorization(
            redeem_request(), idempotency_key="redeem-key-0000001"
        )
        completed = executor.complete_execution_authorization(
            EXECUTION_AUTHORIZATION_ID,
            complete_request(),
            idempotency_key="complete-key-00001",
        )
    assert redeemed.response["status"] == "redeemed"
    assert redeemed.response["presentedParams"]["attributes"]["order_eligible"] is True
    assert completed.response["status"] == "succeeded"
    assert completed.response["executionAuthorizationId"] == EXECUTION_AUTHORIZATION_ID

    assert [r.url.path for r in requests] == [
        "/v1/execution-authorizations",
        "/v1/execution-authorizations/redeem",
        f"/v1/execution-authorizations/{EXECUTION_AUTHORIZATION_ID}/complete",
    ]
    assert all(r.method == "POST" for r in requests)
    assert requests[0].headers["authorization"] == f"Bearer {AGENT_CREDENTIAL}"
    assert requests[1].headers["authorization"] == f"Bearer {EXECUTOR_CREDENTIAL}"
    assert requests[2].headers["authorization"] == f"Bearer {EXECUTOR_CREDENTIAL}"
    assert requests[0].headers["authorization"] != requests[1].headers["authorization"]
    assert [r.headers["idempotency-key"] for r in requests] == [
        "issue-key-00000001",
        "redeem-key-0000001",
        "complete-key-00001",
    ]
    bodies = [json.loads(r.content) for r in requests]
    assert bodies[0] == issue_request()
    assert bodies[1] == redeem_request()
    assert bodies[2] == complete_request()


async def test_async_happy_issue_redeem_complete() -> None:
    requests: list[httpx.Request] = []
    transport = httpx.MockTransport(happy_handler(requests))
    async with AsyncBastionClient(
        base_url=BASE_URL, credential=AGENT_CREDENTIAL, transport=transport
    ) as agent:
        issued = await agent.issue_execution_authorization(issue_request())
    assert issued.response["status"] == "issued"
    assert issued.idempotency_key

    async with AsyncBastionExecutorClient(
        base_url=BASE_URL, credential=EXECUTOR_CREDENTIAL, transport=transport
    ) as executor:
        redeemed = await executor.redeem_execution_authorization(redeem_request())
        completed = await executor.complete_execution_authorization(
            EXECUTION_AUTHORIZATION_ID, complete_request()
        )
    assert redeemed.response["status"] == "redeemed"
    assert completed.response["status"] == "succeeded"
    assert [r.url.path for r in requests] == [
        "/v1/execution-authorizations",
        "/v1/execution-authorizations/redeem",
        f"/v1/execution-authorizations/{EXECUTION_AUTHORIZATION_ID}/complete",
    ]
    assert requests[0].headers["authorization"] == f"Bearer {AGENT_CREDENTIAL}"
    assert requests[1].headers["authorization"] == f"Bearer {EXECUTOR_CREDENTIAL}"
    assert all(r.headers.get("idempotency-key") for r in requests)


def _dummy_transport() -> httpx.MockTransport:
    return httpx.MockTransport(lambda _r: httpx.Response(200, json={}))


def test_sync_scope_separation() -> None:
    agent = BastionClient(
        base_url=BASE_URL, credential=AGENT_CREDENTIAL, transport=_dummy_transport()
    )
    executor = BastionExecutorClient(
        base_url=BASE_URL, credential=EXECUTOR_CREDENTIAL, transport=_dummy_transport()
    )
    try:
        assert hasattr(agent, "issue_execution_authorization")
        assert not hasattr(agent, "redeem_execution_authorization")
        assert not hasattr(agent, "complete_execution_authorization")
        assert hasattr(executor, "redeem_execution_authorization")
        assert hasattr(executor, "complete_execution_authorization")
        for name in (
            "authorize",
            "whoami",
            "get_approval_status",
            "wait_for_approval",
            "start_execution",
            "report_execution_result",
            "get_execution_status",
            "issue_execution_authorization",
        ):
            assert not hasattr(executor, name), name
    finally:
        agent.close()
        executor.close()


async def test_async_scope_separation() -> None:
    agent = AsyncBastionClient(
        base_url=BASE_URL, credential=AGENT_CREDENTIAL, transport=_dummy_transport()
    )
    executor = AsyncBastionExecutorClient(
        base_url=BASE_URL, credential=EXECUTOR_CREDENTIAL, transport=_dummy_transport()
    )
    try:
        assert hasattr(agent, "issue_execution_authorization")
        assert not hasattr(agent, "redeem_execution_authorization")
        assert not hasattr(agent, "complete_execution_authorization")
        assert hasattr(executor, "redeem_execution_authorization")
        assert hasattr(executor, "complete_execution_authorization")
        for name in (
            "authorize",
            "whoami",
            "get_approval_status",
            "wait_for_approval",
            "start_execution",
            "report_execution_result",
            "get_execution_status",
            "issue_execution_authorization",
        ):
            assert not hasattr(executor, name), name
    finally:
        await agent.aclose()
        await executor.aclose()


def test_409_maps_to_conflict_and_401_to_authentication() -> None:
    def conflict(_r: httpx.Request) -> httpx.Response:
        return httpx.Response(
            409, json={"error": "conflict", "requestId": "safe", "schemaVersion": 1}
        )

    with BastionExecutorClient(
        base_url=BASE_URL, credential=EXECUTOR_CREDENTIAL, transport=httpx.MockTransport(conflict)
    ) as executor:
        with pytest.raises(ConflictError):
            executor.redeem_execution_authorization(redeem_request())

    def unauthorized(_r: httpx.Request) -> httpx.Response:
        return httpx.Response(
            401, json={"error": "unauthorized", "requestId": "safe", "schemaVersion": 1}
        )

    with BastionClient(
        base_url=BASE_URL, credential=AGENT_CREDENTIAL, transport=httpx.MockTransport(unauthorized)
    ) as agent:
        with pytest.raises(AuthenticationError) as caught:
            agent.issue_execution_authorization(issue_request())
    assert AGENT_CREDENTIAL not in str(caught.value)


async def test_async_409_maps_to_conflict() -> None:
    def conflict(_r: httpx.Request) -> httpx.Response:
        return httpx.Response(
            409, json={"error": "conflict", "requestId": "safe", "schemaVersion": 1}
        )

    async with AsyncBastionExecutorClient(
        base_url=BASE_URL, credential=EXECUTOR_CREDENTIAL, transport=httpx.MockTransport(conflict)
    ) as executor:
        with pytest.raises(ConflictError):
            await executor.complete_execution_authorization(
                EXECUTION_AUTHORIZATION_ID, complete_request()
            )


def test_invalid_inputs_raise_validation_error_with_zero_transport_calls() -> None:
    calls = 0

    def handler(_r: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(200, json=issue_response())

    transport = httpx.MockTransport(handler)
    with BastionClient(
        base_url=BASE_URL, credential=AGENT_CREDENTIAL, transport=transport
    ) as agent:
        for bad in (
            {"authorizationDecisionId": "not-a-uuid", "schemaVersion": 1},
            {"authorizationDecisionId": DECISION_ID, "schemaVersion": 2},
            {"authorizationDecisionId": DECISION_ID, "schemaVersion": True},
        ):
            with pytest.raises(ValidationError):
                agent.issue_execution_authorization(bad)  # type: ignore[arg-type]

    with BastionExecutorClient(
        base_url=BASE_URL, credential=EXECUTOR_CREDENTIAL, transport=transport
    ) as executor:
        bad_redeems: list[dict[str, Any]] = []
        short_ref = redeem_request()
        short_ref["reference"] = "tooshort"
        bad_redeems.append(short_ref)
        bad_tool = redeem_request()
        bad_tool["tool"] = "SupportRefund"
        bad_redeems.append(bad_tool)
        bad_attrs = redeem_request()
        bad_attrs["attributes"] = "nope"
        bad_redeems.append(bad_attrs)
        bad_version = redeem_request()
        bad_version["schemaVersion"] = 2
        bad_redeems.append(bad_version)
        for bad in bad_redeems:
            with pytest.raises(ValidationError):
                executor.redeem_execution_authorization(bad)

        with pytest.raises(ValidationError):
            executor.complete_execution_authorization("not-a-uuid", complete_request())
        with pytest.raises(ValidationError):
            executor.complete_execution_authorization(
                EXECUTION_AUTHORIZATION_ID,
                {"outcome": "done", "schemaVersion": 1},  # type: ignore[dict-item]
            )
        with pytest.raises(ValidationError):
            executor.complete_execution_authorization(
                EXECUTION_AUTHORIZATION_ID,
                {"outcome": "succeeded", "resultCode": "lowercase", "schemaVersion": 1},
            )
    assert calls == 0


async def test_async_invalid_input_zero_transport_calls() -> None:
    calls = 0

    def handler(_r: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(200, json=issue_response())

    async with AsyncBastionExecutorClient(
        base_url=BASE_URL, credential=EXECUTOR_CREDENTIAL, transport=httpx.MockTransport(handler)
    ) as executor:
        bad = redeem_request()
        bad["reference"] = "short"
        with pytest.raises(ValidationError):
            await executor.redeem_execution_authorization(bad)
    assert calls == 0


def test_transport_failure_is_fail_closed() -> None:
    def connect_error(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("boom", request=request)

    with BastionExecutorClient(
        base_url=BASE_URL,
        credential=EXECUTOR_CREDENTIAL,
        max_attempts=1,
        transport=httpx.MockTransport(connect_error),
    ) as executor:
        with pytest.raises(TransportError) as caught:
            executor.redeem_execution_authorization(redeem_request())
    assert EXECUTOR_CREDENTIAL not in str(caught.value)
    assert REFERENCE not in str(caught.value)

    def timeout(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("slow", request=request)

    with BastionClient(
        base_url=BASE_URL,
        credential=AGENT_CREDENTIAL,
        max_attempts=1,
        transport=httpx.MockTransport(timeout),
    ) as agent:
        with pytest.raises(TimeoutError):
            agent.issue_execution_authorization(issue_request())


async def test_async_transport_failure_is_fail_closed() -> None:
    def connect_error(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("boom", request=request)

    async with AsyncBastionExecutorClient(
        base_url=BASE_URL,
        credential=EXECUTOR_CREDENTIAL,
        max_attempts=1,
        transport=httpx.MockTransport(connect_error),
    ) as executor:
        with pytest.raises(TransportError):
            await executor.redeem_execution_authorization(redeem_request())


def test_malformed_success_payloads_fail_closed() -> None:
    def missing_reference(_r: httpx.Request) -> httpx.Response:
        body = issue_response()
        del body["reference"]
        return httpx.Response(200, json=body)

    with BastionClient(
        base_url=BASE_URL,
        credential=AGENT_CREDENTIAL,
        transport=httpx.MockTransport(missing_reference),
    ) as agent:
        with pytest.raises(BastionError):
            agent.issue_execution_authorization(issue_request())

    def wrong_status(_r: httpx.Request) -> httpx.Response:
        body = redeem_response()
        body["status"] = "issued"
        return httpx.Response(200, json=body)

    with BastionExecutorClient(
        base_url=BASE_URL,
        credential=EXECUTOR_CREDENTIAL,
        transport=httpx.MockTransport(wrong_status),
    ) as executor:
        with pytest.raises(ValidationError):
            executor.redeem_execution_authorization(redeem_request())

    def bad_presented(_r: httpx.Request) -> httpx.Response:
        body = redeem_response()
        body["presentedParams"] = {"action": "issue_refund"}
        return httpx.Response(200, json=body)

    with BastionExecutorClient(
        base_url=BASE_URL,
        credential=EXECUTOR_CREDENTIAL,
        transport=httpx.MockTransport(bad_presented),
    ) as executor:
        with pytest.raises(ValidationError):
            executor.redeem_execution_authorization(redeem_request())


def test_redeem_response_digest_must_be_64_lowercase_hex() -> None:
    for bad_digest in ("x", "A" * 64, "a" * 63, "a" * 65, "g" * 64, ""):

        def handler(_r: httpx.Request, digest: str = bad_digest) -> httpx.Response:
            body = redeem_response()
            body["canonicalRequestDigest"] = digest
            return httpx.Response(200, json=body)

        with BastionExecutorClient(
            base_url=BASE_URL,
            credential=EXECUTOR_CREDENTIAL,
            transport=httpx.MockTransport(handler),
        ) as executor:
            with pytest.raises(ValidationError):
                executor.redeem_execution_authorization(redeem_request())


def test_presented_params_proto_and_fractional_attributes_rejected() -> None:
    variants: list[dict[str, Any]] = []

    body = redeem_response()
    body["presentedParams"] = {**body["presentedParams"], "attributes": {"__proto__": 1}}
    variants.append(body)
    body = redeem_response()
    body["presentedParams"] = {**body["presentedParams"], "attributes": {"constructor": 1}}
    variants.append(body)
    body = redeem_response()
    body["presentedParams"] = {
        **body["presentedParams"],
        "attributes": {"amount_cents": 9999.5, "currency": "USD", "order_eligible": True},
    }
    variants.append(body)
    body = redeem_response()
    body["presentedParams"] = {
        **body["presentedParams"],
        "attributes": {"nested": {"amount_cents": 4242.25}},
    }
    variants.append(body)
    body = redeem_response()
    body["presentedParams"] = {
        **body["presentedParams"],
        "approvalContext": {"__proto__": "x"},
    }
    variants.append(body)
    for payload in variants:

        def handler(_r: httpx.Request, payload: Any = payload) -> httpx.Response:
            return httpx.Response(200, json=payload)

        with BastionExecutorClient(
            base_url=BASE_URL,
            credential=EXECUTOR_CREDENTIAL,
            transport=httpx.MockTransport(handler),
        ) as executor:
            with pytest.raises(ValidationError):
                executor.redeem_execution_authorization(redeem_request())


def test_presented_params_fractional_approval_context_allowed_per_ts_scalar() -> None:
    # TS jsonScalar allows finite fractional numbers in boundedScalarRecord
    # (approvalContext), unlike isSafeJsonTree attributes which require integers.
    def handler(_r: httpx.Request) -> httpx.Response:
        body = redeem_response()
        body["presentedParams"] = {
            **body["presentedParams"],
            "approvalContext": {"score": 1.5},
        }
        return httpx.Response(200, json=body)

    with BastionExecutorClient(
        base_url=BASE_URL,
        credential=EXECUTOR_CREDENTIAL,
        transport=httpx.MockTransport(handler),
    ) as executor:
        redeemed = executor.redeem_execution_authorization(redeem_request())
    assert redeemed.response["presentedParams"]["approvalContext"] == {"score": 1.5}


def test_fractional_redeem_attributes_rejected_with_zero_transport_calls() -> None:
    calls = 0

    def handler(_r: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(200, json=redeem_response())

    with BastionExecutorClient(
        base_url=BASE_URL,
        credential=EXECUTOR_CREDENTIAL,
        transport=httpx.MockTransport(handler),
    ) as executor:
        for amount in (4500.5, 7777.25):
            bad = redeem_request()
            bad["attributes"] = {
                "amount_cents": amount,
                "currency": "USD",
                "order_eligible": True,
            }
            with pytest.raises(ValidationError):
                executor.redeem_execution_authorization(bad)
        proto = redeem_request()
        proto["attributes"] = {"__proto__": {"polluted": True}}
        with pytest.raises(ValidationError):
            executor.redeem_execution_authorization(proto)
    assert calls == 0


async def test_async_fractional_redeem_attributes_zero_transport_calls() -> None:
    calls = 0

    def handler(_r: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(200, json=redeem_response())

    async with AsyncBastionExecutorClient(
        base_url=BASE_URL,
        credential=EXECUTOR_CREDENTIAL,
        transport=httpx.MockTransport(handler),
    ) as executor:
        bad = redeem_request()
        bad["attributes"] = {"amount_cents": 4500.5, "currency": "USD", "order_eligible": True}
        with pytest.raises(ValidationError):
            await executor.redeem_execution_authorization(bad)
    assert calls == 0
