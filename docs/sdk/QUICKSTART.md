# SDK quickstart: enforced execution authorization (Phase C/D)

This is the synthetic support-refund reference flow. No real money moves and
no payment provider is connected. It shows the separation Bastion enforces:

1. The **agent** (agent-scoped credential) authorizes an action and issues a
   short-lived, single-use execution authorization.
2. A **trusted executor** (separate executor-scoped credential, outside the
   agent runtime) redeems that reference only with the exact authorized
   parameters, then completes it with the simulated outcome.

> Never expose the executor credential to the agent runtime. If the agent
> holds an executor credential it can redeem for itself and the separation
> is gone. The SDKs enforce this in their client surface: the agent client
> has no redeem/complete methods, and the executor client has no
> authorize/issue methods.

## Prerequisites

- Gateway running locally (see the root [README](../../README.md)): Node `24.17.0`,
  pnpm `11.11.0`, `cp .env.example .env`, migrations applied
  (`pnpm db:migrate`), demo seed optional (`pnpm db:seed:development`),
  then `pnpm dev`. The gateway listens on `http://127.0.0.1:3001`.
- Two credentials for the **same agent**, issued in the control plane:
  one with scope `agent`, one with scope `executor`. Keep the executor
  token only in the trusted executor's environment.
- An authorization decision you may issue against: effect `allow`, or
  `approval_required` with a currently valid approved resolution. Deny
  decisions cannot be issued.

## Environment

```bash
export BASTION_GATEWAY_URL=http://127.0.0.1:3001
export BASTION_AGENT_CREDENTIAL=<agent-scoped token>      # agent runtime only
export BASTION_EXECUTOR_CREDENTIAL=<executor-scoped token> # trusted executor only
```

## TypeScript

```ts
import { BastionClient, BastionExecutorClient } from '@bastion/sdk';

const agent = new BastionClient({
  baseUrl: process.env.BASTION_GATEWAY_URL,
  credential: process.env.BASTION_AGENT_CREDENTIAL,
});
const executor = new BastionExecutorClient({
  baseUrl: process.env.BASTION_GATEWAY_URL,
  credential: process.env.BASTION_EXECUTOR_CREDENTIAL,
});

// 1. Agent authorizes the exact action (existing Phase B/C flow).
const decision = await agent.authorize({
  action: 'issue_refund',
  attributes: { amount_cents: 5_000, currency: 'USD', order_eligible: true },
  resourceType: 'support_refund',
  schemaVersion: 1,
  tool: 'support_refund',
});
if (decision.response.effect === 'deny') throw new Error('denied');
// For approval_required amounts ($100-$500), wait for approval first
// (agent.waitForApproval(...)) and only continue once approved.

// 2. Agent issues a single-use execution authorization (TTL <= 300s).
const issued = await agent.issueExecutionAuthorization({
  authorizationDecisionId: decision.response.decisionId,
  schemaVersion: 1,
});

// 3. Trusted executor redeems with the exact same parameters. Any altered
//    amount/tool/action is rejected server-side by digest re-verification.
const redeemed = await executor.redeemExecutionAuthorization({
  action: 'issue_refund',
  attributes: { amount_cents: 5_000, currency: 'USD', order_eligible: true },
  reference: issued.response.reference,
  resourceType: 'support_refund',
  schemaVersion: 1,
  tool: 'support_refund',
});

// 4. Executor does the simulated work, then completes. No money moves.
const completed = await executor.completeExecutionAuthorization(
  redeemed.response.executionAuthorizationId,
  { outcome: 'succeeded', resultCode: 'REFUND_RECORDED', schemaVersion: 1 },
);
```

A runnable version is `examples/sdk/typescript/refund-executor.ts`
(environment-driven; it takes `BASTION_REFUND_DECISION_ID` and
`BASTION_REFUND_AMOUNT_CENTS`).

## Python

```python
import os

from bastion_agent import BastionClient, BastionExecutorClient

agent = BastionClient(
    base_url="http://127.0.0.1:3001",
    credential=os.environ["BASTION_AGENT_CREDENTIAL"],
)
executor = BastionExecutorClient(
    base_url="http://127.0.0.1:3001",
    credential=os.environ["BASTION_EXECUTOR_CREDENTIAL"],
)

decision = agent.authorize({
    "action": "issue_refund",
    "attributes": {"amount_cents": 5000, "currency": "USD", "order_eligible": True},
    "resourceType": "support_refund",
    "schemaVersion": 1,
    "tool": "support_refund",
})
issued = agent.issue_execution_authorization({
    "authorizationDecisionId": decision.response["decisionId"],
    "schemaVersion": 1,
})
redeemed = executor.redeem_execution_authorization({
    "action": "issue_refund",
    "attributes": {"amount_cents": 5000, "currency": "USD", "order_eligible": True},
    "reference": issued.response["reference"],
    "resourceType": "support_refund",
    "schemaVersion": 1,
    "tool": "support_refund",
})
executor.complete_execution_authorization(
    redeemed.response["executionAuthorizationId"],
    {"outcome": "succeeded", "resultCode": "REFUND_RECORDED", "schemaVersion": 1},
)
```

Async clients (`AsyncBastionClient` / `AsyncBastionExecutorClient`) expose
the same method names. A runnable version is
`examples/sdk/python/refund_executor.py`.

## Refund policy rules (seeded `support-refund-controls`)

Amounts are integer USD cents in `attributes.amount_cents`; fractional
cents deny. `attributes.order_eligible` must be explicitly `true`:
`false` denies explicitly, absent/non-boolean default-denies.

- `< 0`, non-integer, or `order_eligible: false` -> deny
- `0 .. 9_999` (< $100), eligible -> allow
- `10_000 .. 50_000` ($100-$500), eligible -> approval required
- `> 50_000` (> $500), eligible -> deny

Non-USD, missing, or non-numeric amounts match no allow/approval rule and
default-deny.

## Fail-closed behavior

Every failure throws a structured SDK error; nothing returns an
allow-shaped default:

- network failure / timeout exhausted -> `TransportError` / `TimeoutError`
- wrong-scope credential -> `AuthenticationError` (401)
- altered parameters, expired, replayed, or already-used reference ->
  `ConflictError` (409)
- unknown reference or wrong tenant/agent -> `NotFoundError` (404)
- invalid input -> `ValidationError` before any request is sent

Retries reuse the same idempotency key and request bytes, which the
server treats safely (issue replay conflicts instead of reissuing a
reference; redeem/complete replay only for the same key + same payload).

## Raw HTTP equivalents

```bash
# Agent: issue (agent-scoped credential)
curl -X POST $BASTION_GATEWAY_URL/v1/execution-authorizations \
  -H "Authorization: Bearer $BASTION_AGENT_CREDENTIAL" \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: issue-0000000000000001' \
  -d '{"authorizationDecisionId":"<decisionId>","schemaVersion":1}'

# Executor: redeem + complete (executor-scoped credential, trusted host only)
curl -X POST $BASTION_GATEWAY_URL/v1/execution-authorizations/redeem \
  -H "Authorization: Bearer $BASTION_EXECUTOR_CREDENTIAL" \
  -H 'Content-Type: application/json' -H 'Idempotency-Key: redeem-000000000000001' \
  -d '{"action":"issue_refund","attributes":{"amount_cents":5000,"currency":"USD","order_eligible":true},"reference":"<reference>","resourceType":"support_refund","schemaVersion":1,"tool":"support_refund"}'
```
