# Phase B enforcement (PEP) design (2026-12-27, date in filename)

Design only - no code lands from this document alone. Smallest safe slice
is specified so Phase C can be implemented and tested without faking a
refund flow. No real payment provider, no money movement, ever, in the
reference workflow.

## Principle

The agent never executes the sensitive action. Flow:

1. Agent -> `POST /v1/authorize` (PDP) for the exact refund action.
2. PDP returns allow (auto), approval_required, or deny.
3. On allow/approved, gateway issues a short-lived **execution
   authorization reference** (opaque, see choice below).
4. Isolated PEP (separate process/principal/credential from the agent)
   redeems the reference, server-side verifies binding + expiry + replay,
   then - and only then - calls the simulated refund tool.
5. PEP records attempted/confirmed outcome itself. Agent self-report
   remains for the legacy generic path only.

States stay distinct: requested != allowed != approved !=
execution-authorized != validated != attempted != reported !=
independently confirmed.

## Artifact choice: opaque reference redemption (chosen) vs signed artifact

**Initial choice: short-lived opaque reference + redemption endpoint.**

- Gateway stores only a SHA-256 hash of the reference (32-byte digest,
  matching existing hash columns), the bound canonical request digest,
  tenant/agent/environment, decision + approval ids, `expires_at`,
  consumed_at, and lifecycle state.
- Reference: >=128 bits CSPRNG, shown to the caller **once** at issuance,
  single-use. TTL short (minutes; reuse `allowStartTtlSeconds` bounds,
  min 60s). This is the simplest safe option: revocation/expiry/replay
  are server-side checks the codebase already does well with row locks.
- A signed execution-authorization artifact (e.g. EdDSA/JWS over the
  canonical digest) is **deferred**: it adds key management, rotation,
  and verifier-trust questions, and buys offline verification we do not
  need for a single-gateway reference deployment. Revisit only if a
  design partner needs cross-service/offline verification.

## Exact binding (canonical digest)

At authorize time the existing `authorizationRequestHash` already covers
action, tool, attributes, resourceType, approvalContext, and
agent/environment/org identity over canonical JSON. The PEP reference
must bind to that digest (`authorizationRequestHash` result), plus:

- decisionId, approvalRequestId/resolutionId (if approval path)
- policy snapshot hash + policy version(s) at decision time
- amount fields are inside `attributes` (e.g. `amount_cents`, currency,
  destination/order id for the simulated tool) - therefore already
  inside the digest. No separate amount-only check may substitute for
  the full digest.

Stored `authorization_requests` keeps only hashes, not the payload, so
redemption works as: the proposed execution parameters (canonical refund
parameter object) are presented at redeem time (by the PEP, obtained from
the agent's execution request), the gateway/DB layer recomputes the
canonical digest over action+tool+attributes+resourceType+identity
(same canonical form as `authorizationRequestHash`) and compares with
the stored digest using timing-safe equality. **Altered amount,
destination, tool, or action => digest mismatch => reject, no execution,
audit event.** Storing the raw payload is NOT required and is avoided
(hash-only storage is a privacy feature of the current schema).

Canonicalization must reuse the existing sorted-key canonical JSON
(`packages/db/src/authorization.ts` `canonicalJson` / policy-engine
`canonical.ts` semantics) - one canonical form, not a second dialect.

## Refund thresholds (synthetic policy)

Policy conditions already support numeric operators. Reference policy
(documented here, seeded in Phase C as a new policy, `invoice_payment`
path untouched):

- `amount_cents < 10000` (USD, <$100): allow
- `10000 <= amount_cents <= 50000` ($100-$500): approval_required
- `amount_cents > 50000` (>$500): deny
- missing/non-numeric amount, non-USD/unknown currency, ineligible or
  cross-scope (wrong org/environment/agent) refund: deny by default
  (no matching allow rule; evaluator defaults deny)

Rules ordered/severities rely on existing evaluator precedence
(deny > approval_required > allow); test threshold boundaries exactly
(9999/10000, 50000/50001 cents) and missing-amount cases.

## Expiry, replay, concurrency

- **Expiry:** reference `expires_at` checked inside the redemption
  transaction against DB clock (`clock_timestamp()`), like existing
  allow/approval validity checks. Expired => reject `expired`, no tool call.
- **Replay:** single-use. Redemption does an atomic conditional update /
  `SELECT ... FOR UPDATE` on the reference row: only `issued -> redeeming`
  transition by one transaction wins; second redemption (same or
  different idempotency key) => reject `already_consumed`. Unique
  constraint: at most one PEP execution per authorization decision
  (mirror `executions_decision_unique`).
- **Concurrency:** lock order = reference row, then decision row (existing
  code locks decision `for update`); re-validate approval/allow validity
  after final rate-limit boundary, as `startAgentExecution` does today.
  Idempotency-key replay with same hash returns original result;
  different hash => conflict (existing semantics).
- **Rate limits:** PEP redemption gets its own rate-limit bucket/config,
  separate from agent buckets.

## Lifecycle (distinct from authorize/approve)

Execution-authorization states:

`issued -> redeeming -> attempted -> confirmed | failed`
with terminal side states `expired`, `rejected` (digest mismatch /
already consumed / invalid), `cancelled` (approval revoked before use -
defer unless trivial).

These are PEP lifecycle states. They must not overwrite the authorize
decision effect or approval outcome; they reference them.

## Isolation / credentials

- PEP runs as its own service identity with its own credential
  (new credential kind or scoped service credential), _not_ the agent's.
  There are currently no agent-credential scopes, and
  `executions.reportingCredentialId` FKs force the SAME agent credential
  - so Phase C needs a migration (executor-scoped credential kind and/or
    PEP execution records referencing the executor principal instead of
    the agent credential) before any executor can report. This is a
    structural change, flagged explicitly so it is not underestimated.
- Agent credential can only call `/v1/authorize` + status reads for its
  own requests. It cannot redeem, and cannot call the simulated refund
  tool directly (in the demo, the tool module is only imported by the PEP).
- PEP endpoints: `POST /v1/execution-authorizations/redeem` (server-to-
  server, PEP credential only) returning the bound canonical parameters
  for the executor to act on, or a safe reject reason. The agent never
  sees other tenants' references; tenant scoping via existing FK patterns.
- Audit: reuse audit writer; every redeem attempt (success or reject)
  writes an audit event with decisionId, digest prefix, reason.

## Phase C smallest slice (only if safe, with tests)

1. Migration: `execution_authorizations` table (hash, digest, ids,
   expires_at, consumed_at, state, tenant FKs, unique decision).
2. DB functions: issue-on-allow/approved (inside/adjacent to existing
   authorize+approval completion), `redeemExecutionAuthorization`
   (lock, expiry, single-use, digest check, own rate limit).
3. Gateway: redeem endpoint guarded by PEP credential; issue reference
   in authorize response for allow / in approval-status for approved
   (additive fields - keep `invoice_payment` responses backward compatible).
4. Simulated refund tool + PEP executor (in demo-agent successor or a
   small executor app): calls redeem, checks digest, "executes" by
   writing a simulated ledger entry. No network payment call exists.
5. Refund policy seed (new policy doc) + demo-agent runner that only
   calls `/v1/authorize`.
6. Tests (negative first): altered amount/destination/tool after
   authorize => reject; expired reference => reject; replay/second
   redeem => reject; concurrent double redeem => exactly one success;
   wrong-tenant/wrong-agent reference => reject/not_found; boundary
   amounts 9999/10000/50000/50001 cents; missing amount => deny;
   agent credential used at redeem => 401; happy paths for auto-allow
   and approval-required refunds.
7. Run `pnpm test` / typecheck for touched packages (Node 24.17.0,
   pnpm 11.11.0; micromamba Python workaround only if the Python step
   needs it). Keep `invoice_payment` integration tests green.

If any step needs design partner input, new credentials infrastructure,
or risks breaking the existing generic path, **stop after this design**,
commit it, and carry the checklist above as the next implementation plan.
Do not fake alignment by letting the agent self-report a "refund".

## Non-goals

Real money movement, payment providers, production deploy, Docker PG18.4
proof, public marketing claims of enforcement - all deferred until after
builder validation (see docs/PROGRESS_2026-12-27.md).
