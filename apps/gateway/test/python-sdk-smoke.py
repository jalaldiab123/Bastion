from __future__ import annotations

import json
import os

from bastion_agent import BastionClient


def required(name: str) -> str:
    value = os.environ.get(name)
    if not value:
        raise RuntimeError("SDK simulation configuration is missing")
    return value


with BastionClient(
    base_url=required("BASTION_SDK_GATEWAY_URL"),
    credential=required("BASTION_AGENT_CREDENTIAL"),
) as client:
    identity = client.whoami()
    decision = client.authorize(
        {"action": "run", "attributes": {}, "schemaVersion": 1, "tool": "sdk_test"}
    ).response
    execution = client.start_execution(
        {"authorizationDecisionId": decision["decisionId"], "schemaVersion": 1}
    ).response
    result = client.report_execution_result(
        execution["executionId"],
        {"outcome": "succeeded", "resultCode": "SDK_TEST_OK", "schemaVersion": 1},
    ).response
    status = client.get_execution_status(execution["executionId"])

print(
    json.dumps(
        {
            "agentId": identity["identity"]["agentId"],
            "decisionEffect": decision["effect"],
            "executionStatus": status["status"],
            "resultStatus": result["status"],
        },
        separators=(",", ":"),
    )
)
