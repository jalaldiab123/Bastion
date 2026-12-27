# Phase A audit (2026-12-27) - current Bastion vs pivot

Clean unzip of Bastion-main.zip (871e9b4...). Static audit of real files;
dev verification evidence is in docs/VERIFICATION_2026-12-27.md.
Verdicts: **retain** = keep as-is, **modify** = change, **new** = build,
**defer** = explicitly not now.

## Gateway API (`apps/gateway/src/`)

- `app.ts`: Fastify server, `/health/live`, `/health/ready`,
  `GET /v1/agent/whoami`, `POST /v1/authorize`, approval-status and
  execution routes. Agent credential from raw headers, idempotency-key
  required on writes, production host/origin guards. **Retain.**
- `authorization-http.ts`: thin handler -> `authorizeAgent` in
  `@bastion/db`. Same credential authorizes. **Retain (PDP entry).**
- `execution-http.ts`: start / result / status handlers, same agent
  credential starts and reports. **Modify** - see PEP gap below.
- `start.ts`: wires real DB callbacks; `buildServer` execution callbacks
  default to "Execution service is unavailable" if unwired. **Retain.**
- `lifecycle.ts`, `health.ts`: shutdown/readiness. **Retain.**

## Policy engine / PDP (`packages/policy-engine/`)

- `types.ts`: effects `allow | approval_required | deny`; conditions with
  operators `eq, neq, gt, gte, lt, lte, in, not_in, exists, not_exists`
  on attribute paths; tie-break by severity (deny > approval > allow) in
  `evaluator.ts`. Numeric thresholds are already expressible.
  **Retain.**
- `canonical.ts` + `hashPolicyDocument`: canonical policy hashing.
  **Retain.**
- Seed proof of gap: `PAYMENT_POLICY` in `packages/db/src/seed-demo.ts`
  matches tool `invoice_payment`, actions deny/review/allow-payment,
  all `conditions: []`. No amount condition, no refund tool. **Modify:**
  add a refund policy document (new seed/policy, thresholds below) -
  do not silently rewrite the existing demo policy's meaning.

## DB / authorization core (`packages/db/src/`)

- `authorization.ts`: SHA-256 over canonical JSON (`hashJson`,
  `canonicalJson` sorted keys) - `authorizationRequestHash` binds action,
  tool, attributes, resourceType, approvalContext + agent/environment/org
  identity; `authorizationAttributesHash`, policy-snapshot hash with
  `timingSafeEqual`. Exact-action digest **exists at authorize time**.
  **Retain.**
- `approvals.ts`: approval requests/resolutions, `approvedValidUntil`,
  policy-snapshot hash re-verified. **Retain.**
- `executions.ts` - the enforcement gap (independent audit, 2026-12-27):
  - `authorization_requests` stores only `attributesHash` / `requestHash`
    (packages/db/src/schema.ts), NOT the attributes payload. Execution
    start binds only `authorizationDecisionId + externalReference +
identity` (executions.ts executionStartRequestHash). Exact-action
    binding is therefore proven at authorize/idempotency time, NOT
    end-to-end at execution: a future executor cannot reconstruct the
    exact amount/destination from the stored record. Phase B redemption
    must present the proposed execution parameters and re-verify the
    canonical digest server-side (see PHASE_B).
  - No agent-credential scopes exist: one credential type serves
    authorize, approval-status, start, result, status. Scoped agent vs
    executor credentials are NEW, enforced at the DB identity layer.
  - Structural blocker: `executions.reportingCredentialId` /
    `execution_results.reportingCredentialId` FK to agent_credentials of
    the SAME agent, and are set to the caller's credential. A distinct
    executor principal cannot report without schema+logic change.
  - `allowStartValidUntil` null case: executions.ts treats null as
    non-expiring for allow decisions; pin this down with a test in Phase C
    (auditor flagged the creation branch as not fully proven).
  - `startAgentExecution` re-checks decision effect, approval resolution,
    `allowStartValidUntil` / `approvedValidUntil` expiry, one execution
    per decision (unique), idempotency replay/conflict, rate limits,
    row locks (`for update`), race-replay handling. Strong checks.
  - BUT the same agent credential authorizes, starts, and self-reports
    the result (`reportingCredentialId` = agent credential). There is no
    separate trusted executor, no redemption of an authorization artifact
    by a distinct principal, and the agent can simply claim any outcome.
  - `executionStartRequestHash` binds decisionId + externalReference +
    identity - it does **not** bind the parameters the agent claims to
    execute. Altered parameters cannot be detected by the executor
    because the executor does not exist.
    **Modify/New:** add PEP layer (Phase B). Keep start/result checks.
- `schema.ts`: `authorization_decisions` (allow_start_valid_until,
  policy_snapshot_hash), `executions` (unique decision, unique
  org+agent+idempotency, effect/approval check constraints),
  `execution_results` (unique execution). **Retain; new PEP tables/columns
  only via new migration.**
- `agent-authentication.ts`, `packages/auth/`: agent credentials,
  human auth/MFA, permissions. **Retain.**

## SDKs and contracts

- `packages/sdk-typescript/src/`: client + schemas + CLI. **Retain**;
  add refund-reference example later.
- `sdks/python/`: Python SDK (17 pytest proven). **Retain.**
- `contracts/agent-api/` (openapi.json, fixtures): **Retain; extend**
  only when PEP endpoints land.

## Apps

- `apps/web`: control plane (PAP): policies CRUD/simulator, approvals,
  agents, credentials, environments, members, incidents, observability.
  **Retain.**
- `apps/marketing`: standalone Next.js site; "refund" appears only in
  copy (`src/app/use-cases/page.tsx`), and copy states Bastion does not
  execute the payment. **Retain copy honesty; defer copy changes until
  PEP exists.**
- `apps/demo-agent`: empty `.gitkeep` only. **New:** simulated support
  agent for the reference workflow lives here (Phase C), calling
  `/v1/authorize` only - never executing directly.

## Capability map to pivot

| Pivot need                                            | State in zip                                                      | Verdict                                                         |
| ----------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------------------- |
| PDP decision (allow/approve/deny)                     | Proven (policy-engine + authorization.ts)                         | Retain                                                          |
| PAP policy admin/simulator                            | Present in web control plane                                      | Retain                                                          |
| Exact-action binding at authorize                     | Proven (canonical SHA-256 request hash)                           | Retain                                                          |
| Exact binding at execution (executor verifies params) | Absent - start binds decisionId only, attributes stored hash-only | New (Phase B redemption re-verifies digest on presented params) |
| Amount thresholds <$100 / $100-500 / >$500            | Absent (conditions:[])                                            | New refund policy                                               |
| Human approval                                        | Proven (generic path)                                             | Retain                                                          |
| Final expiry before start                             | Proven (allowStartValidUntil / approvedValidUntil checks)         | Retain                                                          |
| Replay / concurrency safety                           | Proven (unique constraints, locks, idempotency)                   | Retain                                                          |
| Trusted PEP isolated from agent                       | **Absent** - agent starts + self-reports                          | New (Phase B/C)                                                 |
| PEP binds executor to exact authorized params         | Absent (no executor)                                              | New (Phase B/C)                                                 |
| Simulated refund tool + demo agent                    | Absent (demo-agent empty)                                         | New (Phase C)                                                   |
| Real payment / money movement                         | Absent by design                                                  | Defer - never in reference workflow                             |
| Docker PG18.4 / production boot                       | Not proven                                                        | Defer until after validation                                    |

## Phase A conclusion

Preserve the infra: PDP/PAP, digest binding at authorize, approvals, expiry, replay and
concurrency controls are real and tested in dev. The pivot's missing piece
is narrow and specific: a trusted executor (PEP) that redeems an
authorization for the _exact_ authorized action and performs the simulated
tool call itself, so the agent cannot bypass or self-certify. That is
Phase B design, Phase C smallest slice.

## Independent audit qualifications (2026-12-27)

- Corroborates VERIFICATION_2026-12-27.md: no refund tool/thresholds/
  executor/provider; seed conditions empty; demo-agent empty; same
  credential authorizes/starts/reports; "does not execute the payment".
- Qualification: do not upgrade the generic-path test PASS into an
  end-to-end enforcement PASS (binding stops at authorize).
- Qualification: executor isolation is a schema/auth structural change
  (FKs + credential scopes), not just a missing demo app.
- Not proven by static audit: start.ts runtime wiring in every mode,
  web control-plane wiring detail, null allowStartValidUntil branch.
