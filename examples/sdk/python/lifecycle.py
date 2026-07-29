import os
import uuid

from bastion_agent import BastionClient

with BastionClient(
    base_url=os.environ["BASTION_GATEWAY_URL"],
    credential=os.environ["BASTION_AGENT_CREDENTIAL"],
) as client:
    decision = client.authorize(
        {"action": "create", "attributes": {}, "schemaVersion": 1, "tool": "payments"},
        idempotency_key=f"example-auth-{uuid.uuid4()}",
    ).response
    if decision["effect"] == "deny":
        raise RuntimeError("Action denied by Bastion")
    if decision["effect"] == "approval_required":
        approval = client.wait_for_approval(
            decision["approval"]["approvalRequestId"], max_wait=15 * 60
        )
        if approval["status"] != "approved":
            raise RuntimeError("Action was not approved")

    # Customer-owned tool execution happens here and is never retried by the SDK.
    execution = client.start_execution(
        {"authorizationDecisionId": decision["decisionId"], "schemaVersion": 1},
        idempotency_key=f"example-start-{uuid.uuid4()}",
    ).response
    client.report_execution_result(
        execution["executionId"],
        {"outcome": "succeeded", "resultCode": "EXAMPLE_OK", "schemaVersion": 1},
        idempotency_key=f"example-result-{uuid.uuid4()}",
    )
