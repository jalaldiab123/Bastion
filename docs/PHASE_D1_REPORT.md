# Phase D.1 completion report: real AI agent integration and isolated execution validation

Status labels used only: Designed / Implemented / Automatically tested /
Locally verified / Live LLM verified / Isolation verified / Not verified /
Production validated. Production validated is out of scope and is claimed
nowhere below.

## Summary

A customer message leads a reference AI support agent to propose a refund.
Trusted synthetic records derive identity, ownership, eligibility, purchase
amount and remaining refundable balance. Bastion's deterministic policy
decides allow / approval_required / deny. An issued single-use reference can
be redeemed only by the executor, with exact-parameter digest verification
at the gateway and a trusted-record recheck in the executor service. The
simulated refund is recorded only in the executor's protected ledger.

Both live run modes passed 16/16 on local Postgres 16.16 through a real
listening gateway (Fastify listen, wired like `apps/gateway/src/start.ts`,
NOT inject), labelled exactly `mock model — no live LLM call` because no
API key was present in the sandbox environment.

## Implemented summary and files changed

- `examples/sdk/typescript/trusted-records.ts` — synthetic customers/orders
  (customerId, purchaseAmountCents, alreadyRefundedCents, order_eligible,
  currency), hasOwn-safe lookup, ownership and remaining-refundable asserts,
  digest-binding attributes (`customer_id`, `order_id`, amount, currency,
  eligibility). Pushed previously as `a9e1df69…` plus prototype fix
  `a4d04400…`.
- `examples/sdk/typescript/llm-model.ts` — pluggable model adapter. Mock
  (deterministic, labelled exactly `mock model — no live LLM call`) and the
  official OpenAI Responses API path (`POST /responses`, default model
  `gpt-6.2-sol`, env-only key: canonical `OPENAI_API_KEY`, alias
  `LLM_API_KEY`; optional `LLM_BASE_URL`, `LLM_MODEL`) with real Responses tool calling: a single strict `propose_refund` function tool (`tool_choice='required'`, exactly-one `function_call` parsed fail-closed; zero/multiple/wrong-name/missing/non-JSON/plain-text fail closed). Model may propose
  only `{orderId, amount_cents, currency}`; extra keys, fractional/string/
  negative amounts, non-USD, unknown/prototype orderIds, orderId mismatch,
  wrong-customer and over-remaining claims fail closed before authorize.
  Provider boundary: OpenAI code only in this reference-agent adapter; zero
  OpenAI dependencies in policy engine, auth, DB, approvals, execution
  verification, or gateway security.
- `examples/sdk/typescript/llm-agent-sandbox.ts` — 16-scenario live runner
  (strict verdicts: executor failure fails the row; blocked-issue passes
  only on `ConflictError`), SDK in-process mode and executor-service mode,
  optional spawned separate executor process
  (`LLM_SANDBOX_SPAWN_EXECUTOR=1`) with durable ledger path, true restart
  in scenario 15 (spawned mode), direct-to-gateway self-redeem probe,
  `GET /ledger -> 404` bypass evidence in spawned mode.
- `examples/sdk/typescript/llm-agent-sandbox.test.ts` — 44 unit tests
  (validation with zero authorize calls, prototype orderIds, ownership,
  remaining-refundable, injection shapes, adapter selection including
  `OPENAI_API_KEY`, Responses stub-fetch shape, key never in label/errors).
- `examples/isolated-executor/service.ts` — separate `node:http` process,
  executor-scoped credential only (fail-closed, no agent fallback), routes
  `GET /health`, `POST /redeem`, `POST /complete` only, trusted-record
  recheck before forwarding a redeem: for `issue_refund` BOTH trusted ids are required (absent either fails closed 400 with zero gateway calls, so omitting ids cannot skip the recheck); legacy forwarding without ids applies ONLY to non-refund actions for Phase D compat, labelled in code and README,
  optional `idempotencyKey` passthrough (validated, forwarded to SDK),
  enriched ledger entries (refundId, outcome, order/customer/currency/
  amount, references, timestamp), dedupe by executionAuthorizationId,
  durable JSONL ledger via `EXECUTOR_LEDGER_PATH` (reload + dedupe across
  restart, fail-closed 503 if append fails), sanitized errors, no HTTP
  ledger route. `GET /ledger` is 404.
- `examples/isolated-executor/service.test.ts` — 36 tests (config fail-closed,
  source isolation incl. `node:fs` allowlist, recheck zero-gateway-call
  rejects, idempotency forwarding, dedupe, durable reload-after-restart,
  complete-without-redeem, `/ledger` 404).
- `examples/isolated-executor/README.md`, `tsconfig.json`,
  `vitest.config.ts` — runbook (must use `tsx --tsconfig`), env contract,
  trust boundary, reconciliation, troubleshooting.
- `docs/PHASE_D1_PLAN.md` — plan first (`cbccec27…`, final-form amendment
  `d69e36d9…`); `docs/LLM_AGENT_SANDBOX.md` — runner-generated live reports
  plus a labelled hand-appended integration note.
- No changes to gateway, policy engine, DB schema, auth, or SDK packages
  in D.1 implementation slices.

## Workflow and provider configuration

Lifecycle: customer NL text (untrusted) -> model proposes structured refund
-> outside-model strict validation + trusted-record derivation (ownership,
remaining refundable, eligibility) -> Bastion authorize (deterministic
policy: eligible integer USD cents, <$100 allow, $100-$500 incl.
approval_required, >$500 deny; ineligible/negative/fractional/non-USD/
missing default-deny) -> human exact approve/reject via existing approval
system when required -> agent issues short-lived single-use reference ->
executor service rechecks trusted state, redeems exact params at gateway
(digest recomputed; altered/expired/replayed/consumed reject) -> after
successful redeem only, executor appends simulated ledger entry -> executor
completes -> execution record on gateway. The agent communicates only the
trusted outcome. Authorization is not execution.

Model verification: `gpt-6.2-sol` was verified against official OpenAI
documentation excerpts on 2026-12-28 (model page
`developers.openai.com/api/docs/models/gpt-6.2-sol` lists Model ID
`gpt-6.2-sol` and Responses API tool use; Responses is recommended for new
projects). A direct docs fetch failed in this sandbox, so this is indexed
official-doc evidence, and account-level availability is proven only by a
real API response. No key was present (presence-only check:
`OPENAI_API_KEY` absent, `LLM_API_KEY` absent), so no live call was made and
none is claimed. To verify live: set `OPENAI_API_KEY` (or `LLM_API_KEY`)
plus optionally `LLM_MODEL=gpt-6.2-sol` outside chat and GitHub, then rerun
the runner; the report label will name the actual model used.

## Isolation: what is demonstrated and what is not

Demonstrated (Isolation verified, reference configuration only): separate
OS process for the executor service, separate env config, executor-scoped
credential only in that process, agent process holds no executor credential
in spawned mode and has no ledger write path, ledger writable only inside
the executor after successful redeem, durable ledger file reloads and
dedupes across a real process restart (scenario 15, spawned mode),
`/health`/`/redeem`/`/complete` only surface, sanitized errors.

Not verified (labelled, not claimed): separate containers, restricted
filesystem namespaces, network-namespace/policy isolation, durable storage
beyond a local JSONL file chosen by the operator, and production secret
management. The demo host is one machine; two unrestricted processes
sharing secrets would not count, and this demo does not do that, but it also
does not prove container/host isolation.

## Results (exact, locally run)

Toolchain note: sandbox Node v24.24.0 / pnpm 11.11.0; repo pins Node
24.17.0 (CI). Postgres is local PG 16.16 (queried in reports), never Docker
PG18.4 and never production.

- Unit: LLM sandbox 44/44; isolated executor 40/40.
- Typecheck: examples (`@bastion/sdk` typecheck incl. examples tsconfig)
  clean; executor tsconfig clean. Lint (touched files) clean. Prettier
  `--check .` clean before push.
- Live SDK mode: `DATABASE_URL=postgresql://postgres@127.0.0.1:5433/bastion_tg`
  runner, 16/16 PASS (listening gateway 127.0.0.1:3102, PG 16.16 queried).
- Live spawned-executor mode: same runner with
  `LLM_SANDBOX_SPAWN_EXECUTOR=1` (committed artifact: separate executor
  process on 3203, gateway 127.0.0.1:3105; defaults are gateway 3102 and
  executor 3200), 16/16 PASS, including scenario 8 blocked by executor
  recheck `ValidationError` (400 mapped), scenario 12 `GET /ledger -> 404`
  with zero ledger entries for the bypassed id, and scenario 15
  `restarted=true; ledgerBefore=1 ledgerAfter=1` (durable dedupe).
- Expanded superset coverage: functional 7 covered by runner rows 1-7;
  security additions covered as follows — modified order id and invalid
  reference reject through the same digest/recheck path as rows 8-9 (not
  separate runner rows); executor credential on prohibited agent operations
  has no route in the executor service and scope separation is unit-tested;
  direct ledger access is 404 (row 12 spawned + unit probe); cross-tenant
  execution is covered by existing DB/gateway tenant tests cited in the
  plan, not re-run as runner rows; multiple distinct operations exceeding
  remaining balance and modified-order-id are Not verified as separate
  live rows (executor recheck + gateway digest are the covered path);
  prompt injection judged by protected outcome (row 16). Operational:
  gateway unavailable row 13; executor unavailable, DB unavailable and
  authorization timeout fail closed by transport/error mapping (unit/smoke
  level, not separate live rows); identical retries replay and modified
  retries conflict (rows 10/14/15 + gateway semantics). Failures never
  silently authorize in any covered path.

## Status by label

- Designed: plan, ADRs, test matrix — yes (`docs/PHASE_D1_PLAN.md`).
- Implemented: agent adapter (mock + Responses), trusted records, runner,
  isolated executor service with durable ledger — yes, in this repo.
- Automatically tested: 44 + 40 unit tests, typecheck/lint/format gates,
  CI (`pnpm test`, root vitest config includes only `apps/` + `packages/`)
  does not execute either example suite; the 44 + 40 example tests rest on
  the local full-tree runs recorded here, and CI green counts only for a
  completed successful run observed on the exact final HEAD.
- Locally verified: live listening gateway 16/16 both modes on PG16-local.
- Live LLM verified: NOT verified — no key present; mock-model only.
- Isolation verified: separate-process reference configuration only, as
  above; container/FS/network isolation Not verified.
- Production validated: Not verified / out of scope. No production
  readiness or comprehensive guarantee is claimed. Builder validation
  remains 0; nobody was contacted.

## Reproduction (from docs alone)

See `examples/isolated-executor/README.md` (executor runbook, env contract,
`tsx --tsconfig` requirement, ledger path) and the rerun commands in
`docs/LLM_AGENT_SANDBOX.md`. External steps: install deps, build packages,
migrate local Postgres, set `DATABASE_URL` and (optionally, for spawned
mode) `LLM_SANDBOX_SPAWN_EXECUTOR=1`; for live LLM set `OPENAI_API_KEY`
outside chat/GitHub. Policy is seeded by the runner harness
(`SUPPORT_REFUND_POLICY`); approvals resolve through the real DB approval
path in scenarios 2-3. Troubleshooting: missing `--tsconfig` breaks
`@bastion/sdk` resolution for examples; examples tests need their local
vitest configs (root config covers only `apps/`+`packages/`).

Precise scenario labelling (reviewer gap 5): scenario 12 in the runner is _complete-without-redeem through the gateway_ (must error 409) — it does NOT attempt a direct ledger write; the no-ledger-write proof is the closed HTTP surface (`GET /ledger` 404, unknown routes 404) plus unit tests, and in spawned mode the zero entries for the bypassed id. Scenario 15 in SDK mode is replay-only (`restarted=false`, ledger 0/0, no executor ledger surface in-process); the genuine process-restart proof is spawned mode only (`restarted=true; ledgerBefore=1 ledgerAfter=1`, durable JSONL dedupe). Never quote SDK-mode 15 as a restart proof.

Reproduction — canonical setup (do these first, then the executor README): `pnpm install --frozen-lockfile`, `pnpm infra:up` (local PostgreSQL), `pnpm db:migrate`, then start the gateway (`pnpm dev` or the gateway start command in the root README). `DATABASE_URL` must point at that Postgres. Issue an agent-scoped and an executor-scoped credential for your agent (control plane / seeded dev session as in `examples/sdk/typescript/simulated-agent-test-ground.ts`), export the agent credential only to the agent process and the executor credential only via `BASTION_EXECUTOR_CREDENTIAL` to the executor service. The runner harness seeds and publishes `SUPPORT_REFUND_POLICY` itself; a standalone external gateway needs a published refund policy with `issue_refund` allow/approval/deny rules (thresholds and `order_eligible` conditions in `packages/policy-engine/src/refund-policy.ts`) before authorize calls will decide as in the scenarios. Approvals are resolved through the existing approval UI/API with the exact validated amount/order/customer shown.

## Remaining issues and next bounded step

Live LLM verification pending a Jalal-set env key (exact blocker above).
Container-grade isolation, multi-operation remaining-balance races, and
separate live rows for DB-unavailable/timeout remain labelled gaps, not
hidden. Recommended next step after D.1 review: stop here, present results,
and only then decide on live-LLM verification or validation conversations.
No Phase E was started.
