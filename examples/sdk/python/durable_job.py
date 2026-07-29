import os
import uuid
from typing import TypedDict

from bastion_agent import BastionClient


class DurableJob(TypedDict, total=False):
    authorization_idempotency_key: str
    authorization_decision_id: str
    approval_request_id: str
    execution_start_idempotency_key: str
    execution_id: str
    result_idempotency_key: str


# Persist this record in the customer's durable job store before the first network call.
job: DurableJob = {
    "authorization_idempotency_key": f"job-auth-{uuid.uuid4()}",
    "execution_start_idempotency_key": f"job-start-{uuid.uuid4()}",
    "result_idempotency_key": f"job-result-{uuid.uuid4()}",
}
with BastionClient(
    base_url=os.environ["BASTION_GATEWAY_URL"],
    credential=os.environ["BASTION_AGENT_CREDENTIAL"],
) as client:
    decision = client.authorize(
        {"action": "create", "schemaVersion": 1, "tool": "payments"},
        idempotency_key=job["authorization_idempotency_key"],
    ).response
    job["authorization_decision_id"] = decision["decisionId"]
    if decision["effect"] == "approval_required":
        job["approval_request_id"] = decision["approval"]["approvalRequestId"]
    # Persist job after every state change. Replays use the exact stored key and request.
