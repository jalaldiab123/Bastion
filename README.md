# Bastion

Bastion is the internal codename for a planned B2B authorization, human-approval, monitoring, and
audit platform for enterprise AI agents. Product implementation is complete through merged
**Phase 9.2 production human authentication**. Phase 9.3 adds private pre-release TypeScript and
Python server SDKs, a minimal agent CLI, compatibility contracts, and developer guidance locally.
It remains an unfinished pre-pilot build,
not a production-ready or externally deployed product.

The implemented scope remains deliberately small: the Phase 1 foundation plus synthetic
development identities, verifier-backed server sessions, login/logout, organization bootstrap and
switching, centralized human RBAC, tenant-scoped member/environment administration, final-owner
protection, environment-bound agent registration, one-time agent credential issuance, gateway
authentication/revocation, a pure deterministic policy engine, versioned publishing,
side-effect-free human simulation, durable runtime authorization requests and decisions,
agent-scoped idempotency, PostgreSQL rate limits, safe decision evidence views, atomic approval
requests, immutable human resolutions, agent-scoped status polling, bounded agent-reported
execution start/result records, derived governed history, bounded analysis, manual incidents, and
environment-scoped controls for new optional telemetry. The synthetic identity adapter remains for
explicit local development only; production password mode rejects it. Phase C (2026-12-27) adds
scoped agent/executor credentials and opaque, single-use execution authorizations: an
agent-scoped credential issues a short-lived reference bound to an authorization decision, and a
separate executor-scoped credential redeems it presenting the exact action/parameters, which the
server re-verifies against the canonical digest before the executor completes a simulated outcome
(`POST /v1/execution-authorizations`, `/redeem`, `/:id/complete`; migration 0011). This is
enforcement support for the synthetic support-refund reference workflow only: amounts are integer
USD cents, `order_eligible` must be explicitly `true`, ineligible/fractional/negative amounts deny,
and no real money moves and no payment provider is connected. Bastion does not itself perform the
customer tool action or independently verify the external side effect beyond the executor's
completion record, provide enterprise identity, publish SDK packages, automate
alerts/remediation, enforce retention/export, or connect its synthetic invoice examples to a
payment processor. Docker/Postgres 18.4 compose and production boot were not proven (local
Postgres 16 only); builder validation stands at 0 conversations.

The monorepo now contains exactly two websites: the private customer control plane in `apps/web` and
the public, static-content-only marketing site in `apps/marketing`. `apps/gateway` remains an API
service. A visual-only `packages/ui` package shares Bastion tokens and presentation primitives; it
contains no authentication, authorization, database, tenant, credential, or gateway behavior.

Nothing in this repository should be represented as secure, compliant, certified, immutable, or
production-ready. Bastion does not execute customer tools or connect to banks/payment processors.

## Prerequisites

- Node.js `24.17.0` (see `.nvmrc`)
- Corepack with the pinned pnpm `11.11.0` release from `package.json`
- Docker Desktop or another Docker Engine with Compose v2

The supported development runtime is Node `>=24.17.0 <25`. Do not use npm or Yarn to install project
dependencies.

## Initial setup

```bash
corepack enable pnpm
pnpm install
cp .env.example .env
pnpm infra:up
pnpm db:migrate
pnpm db:seed:development
pnpm db:check
```

`.env.example` contains synthetic local-only credentials. `.env` is ignored. Never reuse the example
password or commit a real credential.

## Development

```bash
pnpm dev
```

The root command builds shared packages, then starts their TypeScript watchers alongside:

- Private paid-firm application: <http://localhost:3000>
- Runtime API gateway: <http://localhost:3001>
- Public marketing website: <http://localhost:3002>

The web port uses Next.js's native `PORT` variable. The gateway uses `GATEWAY_HOST` and
`GATEWAY_PORT`. Both applications validate their required server environment at startup; missing or
invalid values stop startup without printing values.

`DEV_AUTH_ENABLED=true` enables the synthetic identity picker only in development/test.
`BASTION_DEMO_MODE=true` additionally enables the explicit **Open demo workspace** entry point. The
demo flag is optional and defaults to false; configuration rejects it outside development and also
rejects it when development authentication is disabled. The entry point uses the existing opaque
server-session architecture and a fixed seeded identity—it never accepts a caller-selected tenant.
`WEB_ORIGIN` is the exact trusted origin required for state-changing form requests. Production
configuration rejects development authentication and requires an HTTPS origin.
`NEXT_PUBLIC_BASTION_APP_URL` controls only the public marketing site's customer-login link and is
restricted in code to `http://localhost:3000` or `https://app.bastion.ai`. The marketing application
does not receive private server configuration.

## Website boundaries

`apps/web` is the private Bastion product for paying firms. It preserves server-side sessions,
tenant scoping, centralized RBAC, CSRF/origin validation, bounded request handling, and safe errors.
Its responsive application shell covers organization administration, agents and one-time
credentials, policy lifecycle and simulation, authorization decisions, approvals, governed
history, observability, manual incidents, optional telemetry controls, and administrative activity.
The overview combines real tenant-scoped seven-day authorization and execution aggregates with
recent governed actions and manual incidents; it contains no hard-coded customer metrics.

`apps/marketing` is the public Bastion site for prospective customers, partners, investors, and
candidates. Its routes are `/`, `/product`, `/security`, `/use-cases`, `/company`, and `/contact`.
All routes are public-content-only and statically rendered. Automated lint and source-boundary tests
prevent imports from database, authentication, tenant, authorization, approval, policy, or gateway
packages. The contact form is an explicitly local UI demonstration and stores or transmits nothing.

The intended production domains are `app.bastion.ai` for the private application and `bastion.ai`
for the public website. No documentation, status, trust, internal-admin, or separate analytics
website is introduced. Phase 8.5 changes presentation only: database schema, runtime contracts,
credential behavior, policy semantics, approvals, execution reporting, tenant isolation, and RBAC
remain unchanged.

## Production foundation

Phase 9.1 preserves three externally routed services: `bastion.ai` for marketing,
`app.bastion.ai` for the private control plane, and `api.bastion.ai` for the agent gateway. Expected
traffic flows through reviewed DNS/TLS termination and a load balancer to separate OCI containers;
web and gateway connect to private PostgreSQL. A distinct one-off migration image uses separate
migration credentials. Runtime services never apply migrations during startup.

The root `Dockerfile` contains pinned, non-root `web`, `gateway`, `marketing`, and `migration`
targets. `pnpm production:simulate` validates them in an isolated local Compose project with
temporary synthetic TLS and credentials, a disposable database volume, separate database roles,
outage/recovery checks, and cleanup. This is a validation harness, not a production orchestrator,
public deployment, or hosting-provider choice.

Production configuration rejects development authentication, demo mode, insecure or conflicting
public origins, ambiguous proxy/CORS settings, unverified database TLS, missing database
credentials, unsafe logging levels, and invalid pool/timeout bounds. Phase 9.2 provides an
invitation-only local-password identity path, but Bastion is not deployed and enterprise identity
remains deferred. See
[`docs/operations/`](docs/operations/) for the provider-neutral deployment and incident runbooks.

## Local demo workspace

`pnpm db:seed:development` idempotently creates the five existing synthetic identities and the
**Northstar Labs — Demo** workspace. The workspace contains synthetic members, Production, Staging,
and Sandbox environments, agents, policy lifecycle examples, allow/deny/approval-required
decisions, pending/approved/rejected/expired approvals, started/succeeded/failed execution reports,
a linked synthetic incident, distinct environment telemetry-control examples, and administrative
activity. Counts shown by
the private overview are queried from this tenant-scoped PostgreSQL data; they are not hard-coded
frontend metrics.

With `NODE_ENV=development`, `DEV_AUTH_ENABLED=true`, and `BASTION_DEMO_MODE=true`, choose **Open
demo workspace** on `/login` or follow the local-only marketing link. This creates a normal secure
development session already scoped to the fixed demo organization. If the flag, seeded identity,
organization, or active owner membership is missing, entry fails closed. The demo uses no real
credentials, customer data, bank connection, email/CRM integration, or execution authority. Rerun
the seed to restore its deterministic display state; there is intentionally no automatic
destructive reset command.

After seeding, open `/login` and select one of the synthetic `@bastion.local` identities. A login
creates an opaque, HTTP-only, same-site session cookie. Only its SHA-256 verifier is stored; the raw
token is never queried or persisted. New users create their first organization through `/onboarding`.
That transaction also creates an active owner membership, a default sandbox environment, sets the
session's active organization, and records the related administrative audit events.

Authenticated users can switch only among active organizations in which they have active
memberships. `/app`, `/app/members`, `/app/environments`, and `/app/activity` provide the intentionally
minimal Checkpoint 2B control plane. The activity page is human administrative activity only; it is
not agent history.

`/app/agents` and `/app/agents/[agentId]` provide minimal Phase 3 machine-identity administration.
Agent credentials use `bst_agent_v1.<credential-id>.<secret>`, are returned once in a no-store
response, and are never retrievable later. The runtime proof endpoint is
`GET http://127.0.0.1:3001/v1/agent/whoami`; it authenticates the bearer credential and returns safe
trusted identity metadata only. It does not authorize or execute any action.

`/app/policies` provides organization/environment-scoped policy administration. Creation starts a
validated draft; publishing creates an immutable active version; earlier published versions can be
reactivated and policies can be archived without deletion. `/app/policies/simulator` evaluates
active versions without persisting a runtime decision or approval. Language syntax and limits are
documented in `docs/POLICY_LANGUAGE.md`.

Authenticated agents submit proposed actions to `POST http://127.0.0.1:3001/v1/authorize` with one
bearer credential, one 16–128 character `Idempotency-Key`, and literal `application/json`. The body
is limited to 32 KiB and attributes retain the policy engine's 16 KiB and structural bounds. All
three effects (`allow`, `deny`, and `approval_required`) return response schema version 2 after the
request and exact decision evidence commit atomically. Request schema version 1 remains accepted.
An `approval_required` result includes a bounded approval object, and its approval request commits in
the same transaction. Invalid credentials return 401, changed-content retries return
409, rate limiting returns 429, and persistence failure returns 503. Every response is `no-store`;
any non-200 result must be treated as not authorized. Pre-Phase 6 approval-required decisions have no
approval request: replay returns a sanitized service-unavailable response and never manufactures a
workflow. A new authorization attempt with a new idempotency key is required.

`/app/approvals` and `/app/approvals/[approvalRequestId]` provide the bounded, tenant-scoped human
review queue. Owner, admin, security-admin, and operator roles can approve or reject one pending,
unexpired request; viewer can inspect but cannot resolve. Resolutions are insert-only and derive
their role snapshot and time from current PostgreSQL state. Approval context is optional, flat,
strictly bounded display-only data and is never used by policy evaluation or returned to agents.

Agents retrieve only their own lifecycle state with
`GET http://127.0.0.1:3001/v1/approval-requests/:approvalRequestId`. The endpoint uses a separate
PostgreSQL polling bucket and returns `pending`, `approved`, `rejected`, or `expired`. Approval is
informational workflow state only: no response is an execution token, permit, bearer grant, or tool
invocation authority.

After an eligible decision, an agent may report an external lifecycle with
`POST http://127.0.0.1:3001/v1/executions`, report its one terminal result at
`POST /v1/executions/:executionId/result`, and retrieve safe state with
`GET /v1/executions/:executionId`. Start and result require independent idempotency keys. An allow
must start within the configured window; an approval-required decision must have a currently valid
approved resolution. Deny can never start. A committed start remains reportable after approval
expiry, subject to current tenant, environment, agent, and credential state.

`/app/executions` and `/app/executions/[executionId]` are tenant-scoped operational views available
to all active roles. They display only validated safe metadata. For this legacy execution path,
status is reported by the agent: Bastion did not execute or independently verify the action, and
these agent-reported records are not execution permits or proof of an external side effect. (The
separate Phase C execution-authorization records above are single-use, digest-bound permits
redeemed by an isolated executor; likewise they prove redemption/completion records, not the
external side effect itself.)

`/app/history`, `/app/history/[authorizationRequestId]`, and
`/app/agents/[agentId]/history` derive a tenant-scoped governed lifecycle from committed
authorization, approval, execution, policy, incident, and directly related administrative records.
`/app/observability` provides bounded SQL-derived counts, rates, medians, and ranked lists for a
seven-day default and 90-day maximum range. These surfaces cover only activity routed or reported
through Bastion and use PostgreSQL time for lifecycle correctness.

`/app/incidents` provides manual, optimistic-versioned investigation records with append-only typed
events and tenant-qualified governed-action links. It is not automatic detection or remediation.
`/app/data-controls` lets owner, admin, and security-admin roles reject or allowlist new optional
approval context, execution references, and result metadata by environment. Settings are
prospective and never silently strip, rewrite, or delete historical records. Operator and viewer
queries do not select optional sensitive telemetry.

`/app/authorization-decisions` is a tenant-scoped, read-only view of safe decision metadata and
bounded policy evidence. It never renders raw attributes, credential material, policy documents, or
arbitrary JSON.

## Health endpoints

| Service   | Liveness               | Readiness               |
| --------- | ---------------------- | ----------------------- |
| Web       | `GET /api/health/live` | `GET /api/health/ready` |
| Gateway   | `GET /health/live`     | `GET /health/ready`     |
| Marketing | `GET /api/health/live` | `GET /api/health/ready` |

Liveness confirms only that the process is running. Private web and gateway readiness run a bounded
PostgreSQL `SELECT 1` check and return HTTP `200` with `postgres: "up"` or HTTP `503` with
`postgres: "down"`. Public marketing readiness validates its public-only startup configuration and
process availability without importing or connecting to the database. Responses contain only
service name, status, UTC timestamp, and dependency status when applicable—never connection details
or database errors.

The gateway accepts or generates `x-request-id`, limits general request bodies to 1 MiB and
authorization bodies to 32 KiB, limits URLs to 2,048 characters, and uses 10-second
request/connection timeouts. `AUTHORIZATION_RATE_LIMIT_REQUESTS` and
`AUTHORIZATION_RATE_LIMIT_WINDOW_SECONDS` configure the PostgreSQL-backed per-credential fixed
window (development defaults: 60 requests per 60 seconds). These are initial settings, not measured
production capacity.

`APPROVAL_PENDING_TTL_SECONDS`, `APPROVAL_VALIDITY_TTL_SECONDS`,
`APPROVAL_STATUS_RATE_LIMIT_REQUESTS`, and `APPROVAL_STATUS_RATE_LIMIT_WINDOW_SECONDS` configure the
bounded pending lifetime, approved-state lifetime, and the dedicated credential polling bucket.

`EXECUTION_START_TTL_SECONDS` configures the allow-to-start window recorded on each new allow
decision. Later configuration changes do not reinterpret that decision's deadline; legacy allow
decisions without a recorded deadline fail closed as unavailable. Execution starts/results use
`EXECUTION_WRITE_RATE_LIMIT_REQUESTS` and `EXECUTION_WRITE_RATE_LIMIT_WINDOW_SECONDS`; execution
status uses the separate `EXECUTION_STATUS_RATE_LIMIT_REQUESTS` and
`EXECUTION_STATUS_RATE_LIMIT_WINDOW_SECONDS` bucket.

## Commands

| Command                      | Purpose                                                            |
| ---------------------------- | ------------------------------------------------------------------ |
| `pnpm dev`                   | Start package watchers, both websites, and the gateway             |
| `pnpm build`                 | Build every meaningful workspace for production                    |
| `pnpm lint`                  | Run shared ESLint checks                                           |
| `pnpm format`                | Format repository files with Prettier                              |
| `pnpm format:check`          | Verify formatting without changes                                  |
| `pnpm typecheck`             | Run strict TypeScript in every meaningful workspace                |
| `pnpm test`                  | Build shared packages and run database-free unit tests             |
| `pnpm test:integration`      | Run explicitly local/CI PostgreSQL integration tests               |
| `pnpm run ci`                | Run formatting, linting, types, unit/integration tests, and builds |
| `pnpm infra:up`              | Start and wait for local PostgreSQL                                |
| `pnpm infra:down`            | Remove the local container/network but preserve its named volume   |
| `pnpm infra:logs`            | Follow PostgreSQL logs                                             |
| `pnpm db:generate`           | Generate reviewed Drizzle SQL from the technical schema            |
| `pnpm db:migrate`            | Apply committed Drizzle migrations                                 |
| `pnpm db:seed:development`   | Idempotently seed identities and the synthetic demo workspace      |
| `pnpm db:check`              | Run a sanitized database connectivity probe                        |
| `pnpm db:migrate:production` | Run committed migrations with the separate migration URL           |
| `pnpm db:roles:provision`    | Apply reviewed database privilege-group templates                  |
| `pnpm production:check`      | Check container, repository-secret, and production boundaries      |
| `pnpm production:simulate`   | Run and clean the isolated local production-like harness           |

In pnpm 11, bare `pnpm ci` is a package-manager alias for frozen dependency installation. Use
`pnpm run ci` for Bastion's verification suite. GitHub Actions explicitly uses
`pnpm install --frozen-lockfile` before individual checks.

## Database and migration workflow

Local infrastructure runs PostgreSQL `18.4-alpine` only, bound to loopback with a named volume.
Ordinary `infra:down` does not delete data. Redis, BullMQ, Kafka, pgAdmin, and real payment services
are absent.

`packages/db` retains the Phase 1 `system_migration_probe` table and the reviewed Checkpoint 2A
schema for users, organizations, memberships, environments, sessions, and minimal audit events.
Migration `0002` adds only the tenant-qualified, case-insensitive environment display-name index
required by Checkpoint 2B.
Migration `0003` adds the Phase 3 agent and credential tables. Migration `0004` adds only policy and
policy-version persistence, constraints, indexes, and tenant-qualified relationships.
Migration `0005` adds authorization requests, decisions, and per-credential rate-limit buckets. It
stores hashes and bounded decision evidence, not raw attributes or idempotency keys; all foreign keys
are restrictive and tenant-qualified.
Migration `0006` adds approval requests, immutable resolutions, and a separate agent polling
rate-limit table. It adds no historical backfill: Phase 5 approval-required decisions remain legacy
records without workflows. It also adds a tenant-qualified decision reference proving an approval
request can reference only an `approval_required` decision. Foreign keys are restrictive.
Migration `0007` adds execution starts, one insert-only terminal result per execution, and separate
durable execution write/status rate buckets. It binds each execution to its exact tenant, agent,
authorization decision, reporting credential, and approved resolution when applicable. It adds no
execution authority, historical backfill, or destructive cascade.
Migration `0008` adds manual incidents, typed incident events, tenant-qualified governed-action
links, environment telemetry-control settings/keys, and bounded history indexes. It adds no
lifecycle projection, automatic alert, export/retention job, destructive cascade, or Phase 9
schema.
Migration `0009` adds only the nullable, exact allow-start deadline on authorization decisions and
a consistency check. New allow decisions always record it; legacy rows remain null and are reported
as unavailable rather than being reinterpreted from current configuration.
Inspect generated SQL before applying it and never edit an applied migration. Migration `0001` is
additive and requires no backfill; rollback is a new reviewed migration after backing up any data,
not an edit to migration history.

Development seeds, integration tests, and temporary migration helpers require a loopback database
without an environment-variable bypass. CI uses loopback PostgreSQL and synthetic workflow
credentials.

## Validation

For database-free checks:

```bash
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

For the complete local suite:

```bash
pnpm infra:up
pnpm db:migrate
pnpm db:seed:development
pnpm db:check
pnpm test:integration
pnpm run ci
```

The Phase 5 actual-socket boundary can be rerun independently with:

```bash
pnpm exec vitest run apps/gateway/test/authorization-socket.integration.test.ts \
  --config vitest.integration.config.ts
```

It binds only an ephemeral loopback port and uses synthetic, non-retained request data.

The Phase 7 execution socket boundary is:

```bash
pnpm exec vitest run apps/gateway/test/execution-socket.integration.test.ts \
  --config vitest.integration.config.ts
```

## Troubleshooting

- **Node/pnpm mismatch:** activate Node from `.nvmrc`, then run `corepack enable pnpm` and
  `pnpm --version`.
- **Missing `.env`:** copy `.env.example`; application startup fails closed without required values.
- **Port already used:** change `PORT`, `GATEWAY_PORT`, or `POSTGRES_PORT` in `.env`. Keep database
  URLs consistent with the PostgreSQL port.
- **PostgreSQL not ready:** run `pnpm infra:logs`, wait for a healthy container, then retry
  `pnpm db:check`.
- **Stale generated output:** generated `dist`, `.next`, `.turbo`, coverage, and TypeScript build-info
  files are ignored and may be regenerated. Do not delete or reset user-owned source changes.

## Documentation

- [Product specification](docs/PRODUCT_SPEC.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Threat model](docs/THREAT_MODEL.md)
- [Policy language](docs/POLICY_LANGUAGE.md)
- [Milestones](docs/MILESTONES.md)
- [Phase 3 agent identity](docs/PHASE_3_AGENT_IDENTITY.md)
- [Phase 4 policy engine](docs/PHASE_4_POLICY_ENGINE.md)
- [Phase 5 authorization gateway](docs/PHASE_5_AUTHORIZATION_GATEWAY.md)
- [Phase 6 human approvals](docs/PHASE_6_HUMAN_APPROVALS.md)
- [Phase 6.5 two-website experience](docs/PHASE_6_5_TWO_WEBSITES.md)
- [Phase 7 execution reporting](docs/PHASE_7_EXECUTION_REPORTING.md)
- [Phase 8 history, observability, incidents, and data controls](docs/PHASE_8_HISTORY_OBSERVABILITY_INCIDENTS_DATA_CONTROLS.md)
- [Phase 8.5 premium two-site refresh](docs/PHASE_8_5_PREMIUM_TWO_SITE_REFRESH.md)
- [Phase 8.6 pre-Phase 9 hardening](docs/PHASE_8_6_PRE_PHASE_9_HARDENING.md)
- [Phase 9.1 production foundation](docs/PHASE_9_1_PRODUCTION_FOUNDATION.md)
- [Phase 9.2 production human authentication](docs/PHASE_9_2_PRODUCTION_HUMAN_AUTH.md)
- [Phase 9.3 agent SDKs and developer tooling](docs/PHASE_9_3_AGENT_SDKS.md)
- [SDK quickstart: enforced execution authorization (agent issue -> executor redeem -> complete)](docs/sdk/QUICKSTART.md)
- [Production operations runbooks](docs/operations/)
- [Runtime API](docs/API.md)
- [Architecture decisions](docs/adr/)
- [Instructions for coding agents](AGENTS.md)

Phase 9.3 adds private, locally built server SDKs but no package publication or deployment. Phase C
adds the execution-authorization redemption path described above (agent issue / executor redeem with
digest re-verification, expiry, replay and concurrency protection) for the synthetic refund workflow;
it still does not perform customer tools itself, independently verify external outcomes beyond
executor completion records, move real money or call a payment provider, add enterprise SSO, automate
alerts/remediation, enforce retention/export, create external infrastructure, or begin Phase 9.4.
