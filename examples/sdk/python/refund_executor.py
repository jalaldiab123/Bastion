"""Simulated support-refund executor demo (NO real money, NO payment provider).

Flow (mirrors examples/sdk/typescript/refund-executor.ts):
  1. Agent (agent-scoped credential) issues an execution authorization for an
     already-authorized decision: POST /v1/execution-authorizations.
  2. Trusted executor (separate executor-scoped credential, isolated from the
     agent) redeems the opaque reference presenting the exact params:
     POST /v1/execution-authorizations/redeem. The server re-verifies the
     canonical digest; altered amounts are rejected.
  3. Executor completes with a simulated ledger outcome:
     POST /v1/execution-authorizations/{id}/complete.

Required env (never hardcode tokens, neither token is printed):
  BASTION_GATEWAY_URL, BASTION_AGENT_CREDENTIAL, BASTION_EXECUTOR_CREDENTIAL,
  BASTION_REFUND_DECISION_ID
Optional:
  BASTION_REFUND_AMOUNT_CENTS (default 5000, non-negative integer USD cents)
"""

from __future__ import annotations

import json
import os
import re
import sys

_SDK_SRC = os.path.join(
    os.path.dirname(__file__), "..", "..", "..", "sdks", "python", "src"
)
sys.path.insert(0, _SDK_SRC)

from bastion_agent import BastionClient, BastionExecutorClient


def _required(name: str) -> str:
    value = os.environ.get(name, "")
    if not value:
        raise SystemExit(
            "Set BASTION_GATEWAY_URL, BASTION_AGENT_CREDENTIAL, "
            "BASTION_EXECUTOR_CREDENTIAL, BASTION_REFUND_DECISION_ID"
        )
    return value


def _amount_cents() -> int:
    raw = os.environ.get("BASTION_REFUND_AMOUNT_CENTS", "5000")
    if re.fullmatch(r"[0-9]+", raw) is None:
        raise SystemExit(
            "BASTION_REFUND_AMOUNT_CENTS must be a non-negative integer (USD cents)"
        )
    return int(raw)


def main() -> None:
    gateway_url = _required("BASTION_GATEWAY_URL")
    agent_credential = _required("BASTION_AGENT_CREDENTIAL")
    executor_credential = _required("BASTION_EXECUTOR_CREDENTIAL")
    decision_id = _required("BASTION_REFUND_DECISION_ID")
    amount_cents = _amount_cents()

    with BastionClient(base_url=gateway_url, credential=agent_credential) as agent:
        issued = agent.issue_execution_authorization(
            {"authorizationDecisionId": decision_id, "schemaVersion": 1}
        )
    reference = issued.response["reference"]
    execution_authorization_id = issued.response["executionAuthorizationId"]

    with BastionExecutorClient(
        base_url=gateway_url, credential=executor_credential
    ) as executor:
        redeemed = executor.redeem_execution_authorization(
            {
                "action": "issue_refund",
                "attributes": {
                    "amount_cents": amount_cents,
                    "currency": "USD",
                    "order_eligible": True,
                },
                "reference": reference,
                "resourceType": "support_refund",
                "schemaVersion": 1,
                "tool": "support_refund",
            }
        )
        if redeemed.response["status"] != "redeemed":
            raise SystemExit("Redeem did not return redeemed")

        # Simulate the refund in a local ledger only. No money moves.
        simulated_ledger_entry = {
            "amount_cents": amount_cents,
            "currency": "USD",
            "order_eligible": True,
            "simulated": True,
        }
        completed = executor.complete_execution_authorization(
            execution_authorization_id,
            {
                "outcome": "succeeded",
                "resultCode": "REFUND_RECORDED",
                "schemaVersion": 1,
            },
        )
    print(
        json.dumps(
            {
                "completedStatus": completed.response["status"],
                "executionAuthorizationId": execution_authorization_id,
                "simulatedLedgerEntry": simulated_ledger_entry,
            }
        )
    )


if __name__ == "__main__":
    main()
