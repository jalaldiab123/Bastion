from collections.abc import Callable
from typing import TypeVar

from bastion_agent import AuthorizationRequest, BastionClient

T = TypeVar("T")


def run_governed_tool(
    client: BastionClient,
    request: AuthorizationRequest,
    *,
    authorization_key: str,
    start_key: str,
    result_key: str,
    invoke_customer_tool_once: Callable[[], T],
) -> T:
    authorization = client.authorize(
        request, idempotency_key=authorization_key
    ).response
    if authorization["effect"] == "deny":
        raise RuntimeError("Action denied by Bastion")
    if authorization["effect"] == "approval_required":
        approval = client.wait_for_approval(
            authorization["approval"]["approvalRequestId"], max_wait=15 * 60
        )
        if approval["status"] != "approved":
            raise RuntimeError("Action was not approved")
    execution = client.start_execution(
        {
            "authorizationDecisionId": authorization["decisionId"],
            "schemaVersion": 1,
        },
        idempotency_key=start_key,
    ).response
    try:
        # The customer callback is invoked once and is never automatically retried.
        value = invoke_customer_tool_once()
        client.report_execution_result(
            execution["executionId"],
            {
                "outcome": "succeeded",
                "resultCode": "CUSTOMER_TOOL_OK",
                "schemaVersion": 1,
            },
            idempotency_key=result_key,
        )
        return value
    except Exception:
        client.report_execution_result(
            execution["executionId"],
            {
                "outcome": "failed",
                "resultCode": "CUSTOMER_TOOL_FAILED",
                "schemaVersion": 1,
            },
            idempotency_key=result_key,
        )
        raise


# Crash windows remain around lost responses, execution-start commits, tool completion, and result
# reporting. Bastion idempotency protects Bastion records, not customer-owned external side effects.
