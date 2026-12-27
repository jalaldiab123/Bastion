# Isolated executor service (example)

A genuinely separate execution-service process for Bastion execution
authorizations. It holds **only an executor-scoped credential** and exposes
exactly three routes. The agent runtime never runs in this process and never
sees the executor credential.

This is a demonstration/example process, not production infrastructure. It
uses only Node builtins (`node:http`) plus `@bastion/sdk`
(`BastionExecutorClient`). No Fastify, no new dependencies.

## Run

Prerequisites: the Bastion workspace installed at the repo root
(`pnpm install`), and a gateway reachable at `BASTION_GATEWAY_URL` whose
credentials include an executor-scoped credential issued for your agent.

Canonical setup first (from repo root, see root README): `pnpm install --frozen-lockfile`, `pnpm infra:up`, `pnpm db:migrate` with `DATABASE_URL` set to the local Postgres, then start the gateway. Issue agent-scoped and executor-scoped credentials for your agent via the control plane / dev seeding path used in `examples/sdk/typescript/simulated-agent-test-ground.ts`; put only the agent credential in the agent process env and only the executor credential behind `BASTION_EXECUTOR_CREDENTIAL` here. Publish the refund policy (`SUPPORT_REFUND_POLICY`, thresholds in `packages/policy-engine/src/refund-policy.ts`) before expecting allow/approval/deny decisions; the LLM sandbox runner seeds and publishes it automatically for its throwaway tenant.

### Terminal 1: gateway

Start the gateway the usual way from the repo root (see the repo README /
quickstart) using the canonical setup above.
It must be reachable at `BASTION_GATEWAY_URL`.

### Terminal 2: isolated executor (executor credential lives ONLY here)

```sh
BASTION_GATEWAY_URL=http://127.0.0.1:3101 \
BASTION_EXECUTOR_CREDENTIAL=<executor-scoped credential> \
EXECUTOR_SERVICE_HOST=127.0.0.1 \
EXECUTOR_SERVICE_PORT=3200 \
pnpm exec tsx --tsconfig examples/isolated-executor/tsconfig.json examples/isolated-executor/service.ts
```

Only the variable **names** above belong in docs/scripts. Never commit a
credential value, never pass it on a command line in shared history if you
can avoid it (prefer your shell's env / secret store), and never copy it into
the agent terminal.

Note: `--tsconfig` is required so `tsx` resolves `@bastion/sdk` to the workspace source via the path mapping in `examples/isolated-executor/tsconfig.json` (examples are not pnpm workspace members, so there is no `node_modules/@bastion/sdk` link). Without it, a fresh checkout fails with `ERR_MODULE_NOT_FOUND` before any config check runs.

### Terminal 3: agent / example caller

The agent side (its own process, holding only an agent-scoped credential)
authorizes and issues first, then calls this service over HTTP:

```sh
# 1. Agent: authorize + issueExecutionAuthorization(...)  -> { reference, executionAuthorizationId }
# 2. Caller -> executor service (no credential of any kind in this request):
curl -s -X POST http://127.0.0.1:3200/redeem \
  -H 'content-type: application/json' \
  -d '{"reference":"<opaque reference>","action":"issue_refund","tool":"support_refund","resourceType":"support_refund","attributes":{"amount_cents":4500,"currency":"USD","customer_id":"cust-alice","order_eligible":true,"order_id":"order-1001"}}'
# -> {"status":"redeemed","executionAuthorizationId":"...","presentedParams":{...}}
# 3. Caller -> executor service completes with a simulated outcome:
curl -s -X POST http://127.0.0.1:3200/complete \
  -H 'content-type: application/json' \
  -d '{"executionAuthorizationId":"<id>","outcome":"succeeded","resultCode":"REFUND_RECORDED"}'
# -> {"status":"succeeded","executionAuthorizationId":"...","idempotentReplay":false}
```

The reference is a bearer-like one-time secret: treat the redeem request as
sensitive, send it only to this service over a trusted channel, and note the
service never echoes it back.

## Environment contract

Fail-closed: startup exits nonzero with a clear message if a required
variable is missing/empty. No variable is ever logged by value.

| Variable                      | Required | Default     | Notes                                                                                                                                                   |
| ----------------------------- | -------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BASTION_GATEWAY_URL`         | yes      | —           | `https:` anywhere, or `http:` on loopback only (`localhost`, `127.0.0.1`, `[::1]`), no path/query/fragment/credentials. Mirrors the SDK's own URL rule. |
| `BASTION_EXECUTOR_CREDENTIAL` | yes      | —           | Executor-scoped credential. Missing/empty/whitespace/>256 chars -> startup fails. **Never** falls back to any agent credential.                         |
| `EXECUTOR_SERVICE_HOST`       | no       | `127.0.0.1` | Bind host for this service. Keep on loopback unless you have a network trust plan.                                                                      |
| `EXECUTOR_SERVICE_PORT`       | no       | `3200`      | Integer 1-65535.                                                                                                                                        |

This service never reads `BASTION_AGENT_CREDENTIAL` (or any agent credential).
That is enforced by construction (the config loader reads only the four
variables above) and asserted in `service.test.ts`.

## HTTP surface (fixed contract)

| Route            | Request                                                                                   | Success                                                                          | Errors    |
| ---------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- | --------- |
| `GET /health`    | —                                                                                         | `200 {"status":"ok","service":"isolated-executor"}`                              | —         |
| `POST /redeem`   | `{reference, action, tool, resourceType?, attributes, approvalContext?, idempotencyKey?}` | `200 {"status":"redeemed","executionAuthorizationId":...,"presentedParams":...}` | see below |
| `POST /complete` | `{executionAuthorizationId, outcome, resultCode?, resultMetadata?, idempotencyKey?}`      | `200 {"status":...,"executionAuthorizationId":...,"idempotentReplay":...}`       | see below |

Everything else (including `authorize`, `issue`, `whoami`, `start`, `report`,
wrong methods, and trailing-path variants) is `404 {"error":"NotFoundError"}`.

Error mapping (gateway errors are sanitized to `{error:"<ClassName>"}` — no
message, body, reference, or credential echo):

| Gateway error                              | HTTP                                              |
| ------------------------------------------ | ------------------------------------------------- |
| `AuthenticationError`                      | 401                                               |
| `ConflictError` (altered/expired/replayed) | 409                                               |
| `ValidationError`                          | 400                                               |
| `NotFoundError`                            | 404                                               |
| `RateLimitError`                           | 429                                               |
| anything else                              | 503 (`ServiceUnavailableError` if unclassifiable) |

Local request errors fail closed without calling the gateway: missing/invalid
fields and invalid/non-object JSON -> `400 {"error":"ValidationError"}`; body
over 64 KiB -> `413 {"error":"PayloadTooLargeError"}`.

### Trusted-record recheck (before redeem, ADR2)

For `action: 'issue_refund'` (the refund tool), **both** `order_id` and
`customer_id` are required: absent either fails closed with the same
`400 {"error":"ValidationError"}` and zero gateway calls, so the recheck
cannot be skipped by omitting ids from a refund redeem. When both ids are
present (any action), the service rechecks the presented params against
the shared synthetic trusted records
(`examples/sdk/typescript/trusted-records.ts`) **before** calling the
gateway, and fails closed with `400 {"error":"ValidationError"}` (gateway
client not called) on: unknown order, customer does not own the order,
`currency` not USD, trusted record ineligible or presented
`order_eligible` missing/mismatched, or `amount_cents` not a safe
non-negative integer within the remaining refundable balance
(`purchaseAmountCents - alreadyRefundedCents`). Agent-supplied eligibility
is never trusted; the trusted record decides. The pure helper is exported
as `recheckTrustedRefundAttributes` for unit tests.

Legacy forwarding without trusted ids is preserved **only for non-refund
actions** (for example a Phase D `{amount_cents, currency, order_eligible}`
payload with another action): those skip the recheck and are forwarded
unchanged; gateway digest/policy still decide them. A non-refund action
carrying exactly one id fails closed as partial trusted binding.

### Idempotency and ledger reconciliation (ADR3)

Both `/redeem` and `/complete` accept an optional `idempotencyKey`
(non-empty string, max 128 chars; anything else is `400` with no gateway
call) and forward it to the SDK client options, so a caller retry replays
with the same key at the gateway instead of minting a second effect. The
simulated ledger entry now records `executionAuthorizationId` and is
deduped on it: a replayed redeem that returns the same authorization id
does not append a second entry. `/complete` never creates a ledger entry,
including when called without a prior redeem (it simply forwards and maps
gateway errors). With `EXECUTOR_LEDGER_PATH` set, the ledger is durable:
entries are appended as JSONL, reloaded on restart, and deduped on
`executionAuthorizationId`, so a restarted process does not double-record
a replayed redeem. Without that env it stays in-memory (tests/legacy).

On a successful redeem the service appends a **simulated** ledger entry:
`{simulated:true, refundId, outcome:'redeemed', action, tool, amount_cents?, currency?, customer_id?, order_id?, at, executionAuthorizationId}`
(deduped on `executionAuthorizationId`) where amounts/ids come from the
gateway-verified `presentedParams`. With `EXECUTOR_LEDGER_PATH` the entry
is appended to that JSONL file in the executor process only (fail-closed
503 if the append fails) and reloaded on restart. No real money moves.
There is deliberately no HTTP ledger read/write route (`GET /ledger` is
404); in the runner demo the parent captures `LEDGER_ENTRY` stdout lines
from the executor process as evidence.

## Trust boundary

```text
+------------------+        authorize / issue        +----------------------+
|  Agent process   | --------------------------------> |  Bastion gateway     |
|  (agent-scoped   |                                   |  policy + digest     |
|   credential)    | <--- opaque reference + id ----- |  binding, expiry,    |
+------------------+                                   |  single-use checks   |
        |                                              +----------+-----------+
        |  POST /redeem {reference, exact params}                 |
        |  POST /complete {id, outcome}                           |
        v                                                         |
+------------------+      redeem / complete (SDK)                |
|  Isolated        | --------------------------------------------+
|  executor svc    |   BASTION_EXECUTOR_CREDENTIAL exists ONLY
|  (separate proc) |   in THIS process's env. The agent process
|  simulated ledger|   never holds it and has no route to it.
+------------------+
```

Data flow: agent gets an opaque single-use reference from the gateway ->
agent (or its caller) hands reference + exact params to this service ->
this service rechecks trusted records (when order/customer ids are
presented) -> redeems with the gateway using the executor credential ->
gateway re-verifies the canonical digest (altered params fail) ->
service records a simulated ledger entry and returns only sanitized fields ->
service completes with the simulated outcome.

## What isolation does / does not prove

Does prove (in this demo):

- The executor credential exists only in the executor service's environment;
  the agent process cannot read it from this service (no route returns it,
  error bodies are sanitized, and the SDK executor client has no
  authorize/issue/whoami methods to abuse).
- Redeem/complete go through the gateway, so scope, digest, expiry, and
  single-use checks are enforced server-side, not by trust in the caller.
- Missing executor credential fails closed at startup, even if an agent
  credential happens to be present in the environment.

Does **not** prove by itself:

- **Host/network isolation.** Same-host demo = process separation only.
  Anyone with access to the host/account that can read this process's
  environment or memory can still impersonate the executor. Production
  means a separate host (or at least a separate identity/VM/container with
  its own secret store), network policy so only intended callers can reach
  `/redeem`, and TLS where the hop leaves loopback.
- Caller authentication. This demo service trusts whoever can reach its
  port to present a valid reference. In production, authenticate the
  calling workload (mTLS / signed requests / network policy) so a leaked
  reference alone is not sufficient from an arbitrary source.
- Durable ledger/audit (demo). `EXECUTOR_LEDGER_PATH` gives append-only
  JSONL reload+dedupe in the executor process; production needs a real,
  append-only store owned by the executor with its own retention/backup.

## Threat model (brief)

- **Malicious/curious agent tries to redeem directly:** it has no executor
  credential and the gateway rejects agent scope on redeem/complete
  (`AuthenticationError` -> 401 here).
- **Altered parameters:** caller presents different params than authorized ->
  gateway digest mismatch -> `ConflictError` -> 409, no ledger entry.
- **Replay:** redeeming a used/expired reference -> gateway conflict -> 409.
- **Credential/reference leakage via responses or logs:** success bodies are
  field-picked (no reference, credential, idempotency key echo); error bodies
  are `{error: ClassName}` only; startup errors name variables, never values;
  this service does not log request bodies.
- **Forged/oversized/garbage requests:** 64 KiB cap, JSON-object requirement,
  and field pre-validation reject before any gateway call.
- **Confused-deputy via extra routes:** surface is closed (3 routes); there is
  no authorize/issue endpoint to mint new authorizations through this process.

Residual risks: host compromise, weak caller authentication on the local
port, and reference theft in transit/at rest in the caller are out of scope
for this demo and called out above.

## Failure modes

- Missing/invalid env -> nonzero exit at startup, nothing binds. Fix env
  (executor credential must be executor-scoped) and restart.
- Gateway unreachable / 5xx / timeout -> `503` safe JSON; retry by the
  caller (the SDK already applies bounded same-key retries to gateway calls).
- Altered/expired/replayed reference -> `409 {"error":"ConflictError"}`.
- Wrong-scope (agent) credential in this service's env -> gateway `401`;
  this service surfaces it, it cannot mint authorizations itself.
- Oversize or malformed body -> `413`/`400` before any gateway call.

## Tests

From the repo root (after `pnpm install`):

```sh
pnpm exec vitest run --config examples/isolated-executor/vitest.config.ts examples/isolated-executor/service.test.ts
pnpm exec tsc -p examples/isolated-executor/tsconfig.json --noEmit
```

The local `vitest.config.ts` aliases `@bastion/sdk` to the workspace source
(`packages/sdk-typescript/src/index.ts`) so the example runs without a prior
package build; in the full workspace the root config/package resolution also
works. `tsconfig.json` here extends `../../tsconfig.base.json` (mirroring
`examples/sdk/typescript/tsconfig.json`) and maps `@bastion/sdk` to
`packages/sdk-typescript/src/index.ts`.

Tests use a stubbed executor client (ephemeral loopback port) and prove:
fail-closed config (including agent-credential-only env), closed route
surface, exact redeem forwarding + sanitized responses, ledger entry from
verified `presentedParams`, error mapping (409/401/400/404/429/503), body
cap/invalid JSON handling, and that the real `BastionExecutorClient` exposes
no agent methods. A live-gateway end-to-end run is the integrator's check.
