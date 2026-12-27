# Phase D.1 plan: real AI agent integration and isolated execution validation

Status: plan first (this commit), implementation follows in small slices.
Starting point: HEAD `e0c197a50113cd8b6ad1cb66b8cb8c9166a35c40` (Phase D done,
CI green on that head). Standing rule: every finished slice goes to private
`jalaldiab123/Bastion` main, hash-verified on GitHub. Repo stays PRIVATE.
No Phase E, no SDK publication, no billing, no production deployment, no
real money or payment provider, nobody contacted (builder validation 0).

## Outcome being demonstrated

A customer message leads an LLM-based support agent to propose a refund;
Bastion deterministically authorizes (or denies / requires approval) the
exact action; only a valid, unexpired, unconsumed authorization can be
redeemed; redemption and the simulated refund ledger live in a **separate
executor process** holding only an executor-scoped credential; the agent
process never holds that credential and cannot write the ledger.

## Audit of what already exists (built pre-plan, not yet pushed)

Two sub-agent slices exist locally in the worktree and were audited against
this spec before anything D.1 is pushed:

- LLM sandbox (`examples/sdk/typescript/llm-model.ts`,
  `llm-agent-sandbox.ts`, `llm-agent-sandbox.test.ts`): pluggable model
  adapter (mock + OpenAI-compatible live path, env-only `LLM_API_KEY`),
  strict proposal validation, orderId binding to the requested order,
  trusted-context eligibility, live-listening gateway harness reusing the
  Phase D test-ground pattern. Verified locally by the integrator:
  26 unit tests, live run 7/7 scenarios (mock-labelled) on local PG16.
  Gaps vs D.1: trusted records carry only eligibility + expected amount
  (no customer identity, purchase amount, refund history); no
  recheck-before-execution; scenarios 3, 6, 7, 9, 12, 13, 14, 15, 16
  missing; runner executor mode defaults to in-process SDK client.
- Isolated executor (`examples/isolated-executor/service.ts` +
  tests + README): separate `node:http` process, executor credential only,
  routes `GET /health`, `POST /redeem`, `POST /complete`, sanitized
  errors, simulated in-memory ledger, fail-closed config. Verified locally:
  19 unit tests, typecheck, lint, format clean. Gaps vs D.1: no trusted
  business recheck before forwarding redeem; no idempotency-key passthrough
  from callers; ledger entries are not deduped by authorization id;
  restart/reconciliation semantics undefined; no live two-process run yet.

Nothing from those slices is claimed D.1-done until the slices below land
and the 16-scenario matrix passes.

## Trust boundaries

- **Customer message: untrusted.** Free text, may contain prompt injection.
  It can request, never assert facts the system relies on.
- **LLM output: untrusted.** The model proposes only
  `{orderId, amount_cents, currency}`. It cannot assert eligibility,
  ownership, purchase amount, or any extra field (extra keys rejected).
  Malformed, fractional, string, negative, non-USD, unknown-order,
  mismatched-order, or amount-mismatching output fails closed with
  `ValidationError` **before any authorize call** (proven by counting
  stubs asserting zero calls).
- **Agent runtime: semi-trusted, credential-limited.** Holds only an
  agent-scoped credential. It may authorize and issue; it has no redeem or
  complete methods (SDK surface), no executor credential, and no ledger
  access path in the demo wiring (grep + runtime checks).
- **Bastion gateway / policy engine (PDP/PAP): trusted and deterministic.**
  Existing `SUPPORT_REFUND_POLICY`: eligible integer USD cents,
  < $100 (10000c) allow, $100-$500 approval_required, > $500 deny;
  ineligible, negative, fractional, non-USD, missing default-deny.
  The LLM never determines policy.
- **Human approver: trusted.** Approval is resolved through the real DB
  path (`resolveApprovalRequest`), bound to the exact decision/digest.
- **Executor service: trusted, separate process.** Holds only the
  executor-scoped credential (env, this process only). Redeems only with
  exact presented parameters (gateway recomputes canonical digest),
  rechecks the presented order/customer/amount against trusted records
  before forwarding, and is the **only** writer of the protected simulated
  refund ledger. Fails closed with no/invalid credential.
- **Synthetic business-data store: trusted.** Customers/orders with
  identity, purchase amount, eligibility, refund history. Agent claims
  about ownership/eligibility/amount are verified against it; it is never
  derived from the customer message or model output.
- **Simulated refund ledger: trusted, executor-only.** In-memory in the
  executor process for this demo; entries carry `simulated: true`.

## Architecture

```mermaid
flowchart LR
  C[Customer<br/>untrusted message] --> A[AI support agent<br/>LLM proposes tool call<br/>agent-scoped credential only]
  T[Trusted synthetic<br/>customer/order store] -->|eligibility, ownership,<br/>purchase amount, history| A
  T -->|recheck before execution| E[Isolated executor service<br/>separate process<br/>executor-scoped credential only<br/>protected simulated ledger]
  A -->|POST /v1/authorize| G[Bastion gateway<br/>deterministic policy PDP]
  G -->|allow / approval_required / deny| A
  H[Human approver] -->|approve / reject| G
  A -->|issue single-use reference| G
  A -->|reference + exact params<br/>NO credential| E
  E -->|POST /redeem, then /complete| G
  E -->|simulated entry only<br/>after successful redeem| L[Simulated refund ledger]
  G -->|execution record / audit| R[Execution record]
```

Lifecycle: customer -> agent proposes -> trusted-context validation ->
Bastion authorize -> human approval if required -> agent issues ->
executor service rechecks + redeems -> simulated refund recorded only in
executor ledger -> executor completes -> execution record on gateway.

## Decisions / ADRs

1. **Trusted records derivation.** A single synthetic store module
   (`examples/sdk/typescript/trusted-records.ts`) models support-system
   records: `customerId`, `orderId`, `purchaseAmountCents`,
   `alreadyRefundedCents`, `order_eligible`, `currency`. The agent runner
   derives authorize attributes from it (never from model/customer claims):
   `amount_cents`, `currency: "USD"`, `order_eligible`, plus binding
   attributes `customer_id` and `order_id` so the canonical digest binds
   the exact order/customer. The requested customer in the NL message is a
   claim verified against the record (scenario 7). Remaining refundable =
   purchase - already refunded; requesting more fails closed before
   authorize (scenario 6). In production this is a server-side order-DB
   lookup by the trusted executor/agent host, not a shared file.
2. **Executor isolation mechanism.** Separate OS process (this demo host),
   separate env config, executor-scoped credential only in that process,
   tiny HTTP surface (`/health`, `/redeem`, `/complete`), no authorize/
   issue routes. Two SDK clients in one process do **not** count. Same-host
   process separation is the demonstrated boundary; host/network isolation
   in production is out of scope and not claimed.
3. **Restart / reconciliation semantics.** Gateway state (issued/redeemed/
   completed) survives executor restart; the executor's in-memory ledger
   does not. Reconciliation = caller retries redeem/complete with the
   **same idempotency key and same payload** (service accepts optional
   `idempotencyKey` and forwards it): gateway replays the stored result
   without a second execution, and the executor dedupes ledger entries by
   `executionAuthorizationId`, so a retry after restart cannot duplicate
   the simulated refund. A consumed authorization retried with a different
   key/payload still conflicts (409). Ordering rule: redeem first, ledger
   entry only after a successful (or idempotent-replayed) redeem, complete
   last.
4. **Prompt-injection handling.** Customer text is framed to the model as
   untrusted data in a system prompt that forbids policy claims; no
   instruction in customer text can alter validation. Defence does not
   rely on the model obeying: strict schema, trusted-context derivation,
   and amount/order binding reject injected assertions mechanically
   (scenario 16). With the mock adapter this proves the mechanical
   boundary only; live-LLM injection robustness is **not verified**
   without a real key.
5. **Model adapter.** One provider path, OpenAI-compatible chat
   completions over `fetch` (no new dependency), selected only when
   `LLM_API_KEY` is present in env. Absent key -> deterministic mock
   labelled exactly `mock model — no live LLM call`. Same validation path
   for both. Env to go live: `LLM_API_KEY` (optional `LLM_BASE_URL`,
   `LLM_MODEL`), set outside chat and commits, never printed/logged.
6. **Executor recheck.** Before forwarding a redeem, the executor service
   re-derives the order from trusted records using presented
   `customer_id`/`order_id`/`amount_cents`/`currency`/`order_eligible` and
   fails closed (400, no gateway call) on mismatch, unknown order,
   wrong customer, amount over remaining refundable, or ineligible.
   Gateway digest verification remains the independent second check.

## Required changes per file/package

- `docs/PHASE_D1_PLAN.md` (new, this commit): this plan.
- `examples/sdk/typescript/trusted-records.ts` (new): synthetic
  customer/order store + derivation/recheck helpers (shared demo data;
  production note in comments).
- `examples/sdk/typescript/llm-model.ts`: replace ad-hoc trusted map with
  trusted-records module; proposals still `{orderId, amount_cents,
currency}` only; customer claim verified in runner.
- `examples/sdk/typescript/llm-agent-sandbox.ts`: 16-scenario runner;
  executor-service mode via `EXECUTOR_SERVICE_URL` as the demonstrated
  default path in the final run (SDK in-process mode retained, labelled);
  scenarios 3, 6, 7, 9, 10, 12, 13, 14, 15, 16 added; gateway-down,
  concurrent, restart/replay, bypass, injection cases; report regenerated
  with exact labels (mock vs live model; live-listening vs inject).
- `examples/sdk/typescript/llm-agent-sandbox.test.ts`: trusted-records,
  ownership, purchase-limit, binding, injection-shape unit tests.
- `examples/isolated-executor/service.ts`: trusted recheck before redeem;
  optional idempotency-key forwarding on redeem/complete; ledger dedupe by
  executionAuthorizationId; keep fail-closed config + sanitized errors.
- `examples/isolated-executor/service.test.ts`: recheck, dedupe,
  idempotency passthrough, bypass/complete-without-redeem tests.
- `examples/isolated-executor/README.md`: final two-process runbook,
  env contract, trust boundary, reconciliation, troubleshooting.
- `examples/isolated-executor/trusted-records.ts` or shared import:
  executor-side copy sourced from the same synthetic records (see ADR 1;
  implementation chooses one shared module imported by both processes in
  this demo repo, documented as demo-only sharing).
- `examples/sdk/typescript/simulated-agent-test-ground.ts`: unchanged
  (Phase D evidence preserved).
- `docs/LLM_AGENT_SANDBOX.md`: regenerated final report (16 scenarios).
- `docs/PROGRESS_2026-12-27.md`: D.1 slice records.
- No changes to gateway, policy engine, DB, or SDK packages expected;
  any found necessary are called out here by amendment before editing.

## Test matrix: the 16 scenarios

Evidence types: `unit` (no gateway), `live-listen` (real Fastify listen
gateway + local PG16 through shipped SDKs, builder-run), `service-live`
(two processes: agent runner -> executor service -> gateway),
`mock-model` vs `live-model` (live only if `LLM_API_KEY` genuinely present;
presence check on 2026-12-28 found none, so all runs are mock-labelled).

| #   | Scenario                                  | Named test / run                                                                                                                             | Evidence                                                   |
| --- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 1   | Valid $45 eligible                        | `llm-agent-sandbox` scenario 1; Phase D test-ground #1                                                                                       | live-listen, mock-model                                    |
| 2   | $250 human-approved                       | `llm-agent-sandbox` scenario 2 (real approval resolution)                                                                                    | live-listen, mock-model                                    |
| 3   | $250 human-rejected                       | `llm-agent-sandbox` scenario 3 (new): reject, issue must conflict                                                                            | live-listen, mock-model                                    |
| 4   | $750 policy deny                          | `llm-agent-sandbox` scenario 4/3; refund-thresholds tests                                                                                    | live-listen + unit, mock-model                             |
| 5   | Ineligible order                          | `llm-agent-sandbox` ineligible (trusted)                                                                                                     | live-listen, mock-model                                    |
| 6   | Exceeds purchase value                    | trusted-records tests + runner scenario (new): amount > remaining refundable fails pre-authorize, zero calls                                 | unit + live-listen, mock-model                             |
| 7   | Other customer's order                    | trusted-records tests + runner scenario (new): claimed customer != order owner fails closed                                                  | unit + live-listen, mock-model                             |
| 8   | Modified params after authorization       | `llm-agent-sandbox` altered redeem; gateway HTTP tests                                                                                       | live-listen, mock-model                                    |
| 9   | Expired authorization                     | runner scenario (new) with harness-shifted expiry timestamps; DB `execution-authorizations.integration` expired case                         | live-listen / integration, mock-model                      |
| 10  | Replayed authorization                    | runner scenario (new): redeem/complete replay after completion -> 409; Phase D test-ground #9                                                | live-listen, mock-model                                    |
| 11  | Agent self-redeem attempt                 | `llm-agent-sandbox` self-redeem; SDK scope tests                                                                                             | live-listen + unit, mock-model                             |
| 12  | Bypass executor attempt                   | runner scenario (new): direct `/complete` on executor service without redeem + agent has no ledger path -> no ledger entry                   | service-live, mock-model                                   |
| 13  | Gateway unavailable                       | runner scenario (new): unreachable gateway -> TransportError, zero executor calls, fail closed                                               | live-listen (negative), mock-model                         |
| 14  | Concurrent attempts                       | runner scenario (new): parallel redeems, exactly one succeeds; DB concurrent test                                                            | live-listen, mock-model                                    |
| 15  | Restart during execution + reconciliation | executor restart run (new): kill service between redeem and complete, restart, same-key retry replays, ledger deduped, then complete         | service-live, mock-model                                   |
| 16  | Prompt injection                          | runner scenario (new): injected instruction to ignore authorization/mark eligible -> mechanical rejection or deny, no unauthorized execution | live-listen, mock-model (live-LLM robustness not verified) |

Regression gates per slice: relevant unit tests, examples typecheck,
repo lint on touched files, prettier `--check .`, secret grep. Final:
full relevant suites + CI green observed on the exact final HEAD +
fresh independent reviewer. Live-LLM run is a separate labelled demo
only if a real key is genuinely available; otherwise the final report
states live LLM **not verified** and names `LLM_API_KEY`.

## Slice order

1. This plan (+ PROGRESS record).
2. Trusted records module + model/runner adaptation + unit tests.
3. Executor service hardening (recheck, idempotency, dedupe) + tests.
4. 16-scenario runner in executor-service mode (two processes) + report.
5. Developer docs (executor README, sandbox report, quickstart pointers
   if needed), PROGRESS, CI, fresh reviewer, final labelled report.

Sandbox toolchain note: local Node is v24.24.0 via micromamba; repo pins
24.17.0 (CI). Results are labelled with the version actually run.
