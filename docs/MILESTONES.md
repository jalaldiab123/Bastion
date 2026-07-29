# Dependency-Aware Milestone Roadmap

This roadmap is a sequence, not a claim of completed functionality or delivery dates. Each milestone ends with a review before the next begins. Security and product assumptions are revisited as evidence develops.

## Dependency map

```text
1 Documentation
  -> 2 Monorepo/infrastructure
     -> 3 Users/orgs/RBAC
     -> 4 Agents/API keys
     -> 5 Pure policy engine
        -> 6 Policy persistence/gateway
           -> 7 Human approvals
              -> 8 Audit dashboard
                 -> 9 SDK/demo agent
                    -> 10 Hardening
                       -> 11 Staging
                          -> 12 Pilot preparation
```

Milestone 5 can begin after shared validation/types are established in Milestone 2 and may overlap late Milestones 3–4, but integration in Milestone 6 depends on 3–5. Audit contracts begin early and become user-facing in Milestone 8.

## 1. Architecture and documentation (Phase 0)

- **Objective:** Establish MVP scope, invariants, architecture, threats, policy semantics, and implementation sequence before code.
- **Major deliverables:** README, contributor-agent rules, product/architecture/threat/policy/milestone documents, eight ADRs, and empty approved repository skeleton.
- **Dependencies:** Product brief and stakeholder review.
- **Acceptance criteria:** All requested documents exist; decisions/trade-offs/open questions are explicit; no feature implementation, dependencies, or migrations exist; review confirms demo is simulation-only.
- **Security considerations:** Identify trust boundaries and highest threats; encode deny-by-default, tenant scope, centralized RBAC, key handling, exact approval binding, audit/redaction, and fail-closed rules.
- **Eventually required tests:** Documentation/link/lint checks and automated repository-scope guards; implementation security tests are specified, not run in Phase 0.

## 2. Monorepo and local infrastructure (recommended Phase 1)

- **Objective:** Produce a reproducible, minimal development foundation without product features.
- **Major deliverables:** pnpm workspace/Turborepo, strict shared TypeScript config, package boundaries, lint/format/type/test scripts, minimal Next.js/Fastify app shells, Docker Compose PostgreSQL, environment template with no secrets, initial GitHub Actions checks, dependency/update policy.
- **Dependencies:** Milestone 1 ADRs accepted; supported Node/pnpm versions chosen.
- **Acceptance criteria:** Clean install, build, lint, type-check, and empty/smoke test pass from documented commands; local PostgreSQL health check works; app shells expose only safe health endpoints; no Redis/BullMQ or business endpoints.
- **Security considerations:** Pin toolchain/lockfile, validate config at startup, separate public/server environment variables, non-root/minimal containers where practical, no committed credentials, restricted gateway egress design.
- **Eventually required tests:** Workspace boundary checks, strict type compilation, health/config failure tests, container health test, secret scan, dependency/license/vulnerability scanning with triage policy.

## 3. Users, organizations, and RBAC

- **Objective:** Establish trustworthy human identity, organization tenancy, membership, and server-side authorization.
- **Major deliverables:** Human auth/session integration decision; user/org/membership/environment schemas and reviewed migrations; centralized permissions and role matrix; organization-scoped repositories/services; minimal administration flows; audit events.
- **Dependencies:** Milestone 2; IdP and session approach resolved.
- **Acceptance criteria:** Owner can establish organization and manage permitted memberships/environments; every endpoint checks server permission; last-owner and membership lifecycle rules are explicit; tenant A cannot observe tenant B by known IDs.
- **Security considerations:** Trusted organization context, CSRF/session controls, secure cookies, role-change invalidation, generic lookup errors, least-privilege DB access, audit state/event atomicity.
- **Eventually required tests:** Full permission matrix per endpoint, two-tenant isolation including joins/list/counts, forged org/role inputs, session expiry/revocation/CSRF, membership concurrency and last-owner invariants, audit/redaction integration.

## 4. Agent registration and API keys

- **Objective:** Create organization/environment-bound agents and safe credential lifecycle management.
- **Major deliverables:** Agent/credential schema and migrations; CSPRNG split-key format; versioned verifier strategy; one-time issuance UI/API; authenticate, rotate, expire, revoke; safe metadata and audit events.
- **Dependencies:** Milestone 3 permissions, environments, database and secrets approach.
- **Acceptance criteria:** Authorized admin can register agent and see raw key once; database/logs/audit do not contain it; valid key authenticates correct active agent/environment; invalid/revoked/expired keys fail generically and closed.
- **Security considerations:** Entropy, fixed-length constant-time verification, verifier versioning, lookup enumeration, rate limits, last-used privacy, privileged issuance/revocation, and ADR 0011's no-pepper trade-off.
- **Eventually required tests:** Key entropy/format, verifier known vectors, raw-key persistence/telemetry sentinel scan, wrong-agent/org/status, expiry/revocation/rotation races, authentication rate limiting, permission matrix and audit completeness.

## 5. Pure policy engine

- **Objective:** Implement and prove the deterministic language in isolation from storage/network.
- **Major deliverables:** Versioned schemas/types, field-path allowlist, limits, operator semantics, pure evaluator, effect precedence/evidence, invoice policy fixtures, package documentation.
- **Dependencies:** Milestones 1–2; API canonical types and money representation decision.
- **Acceptance criteria:** All specified operators/effects work with strict types; candidate order cannot affect result; deny/approval/allow precedence and default deny hold; package has no runtime I/O or executable expression mechanism.
- **Security considerations:** Prototype/path safety, complexity bounds, no coercion/regex/code, finite numeric rules, missing-field semantics, invalid policy/request fail closed, immutable/versioned inputs.
- **Eventually required tests:** Operator truth tables and boundaries, property tests for permutation/determinism/precedence, fuzzing malformed definitions/paths/Unicode/numbers, complexity limits, dependency/static checks preventing I/O imports, demo threshold cases.

## 6. Policy persistence and authorization gateway

- **Objective:** Persist/version policies and provide the agent authorization/status APIs with transactional idempotency and audit.
- **Major deliverables:** Policy/version, decision request/decision, idempotency, match evidence, and audit schema/migrations; scoped policy admin; gateway schemas/limits; canonical digest; orchestration; three-state response; status retrieval; OpenAPI contract.
- **Dependencies:** Milestones 3–5; canonicalization/idempotency/error contract decisions.
- **Acceptance criteria:** Authenticated agent receives correct deterministic result; unknown/no-match/error denies; same idempotency key/payload returns stored outcome and mismatch conflicts; all state/evidence/audit is tenant/agent scoped and transactional.
- **Security considerations:** Bind credential context instead of client org/environment, request byte/depth/field limits, database timeout/pool control, strict applicability, engine/version evidence, generic errors, telemetry redaction, no tool execution.
- **Eventually required tests:** API contract/negative schema tests, two-tenant/cross-agent reads, idempotency concurrency/recovery/mismatch, DB rollback/audit atomicity, dependency failures, request floods/limits, policy storage/version immutability, injection attempts, performance baseline.

## 7. Human approvals

- **Objective:** Safely route and resolve exact immutable mid-risk requests.
- **Major deliverables:** Approval schema/migration and state machine; scoped review queue/detail; request digest display; permissioned approve/reject endpoint; expiry semantics; final decision/status update; audit events.
- **Dependencies:** Milestone 6; approval TTL, self-approval/separation, and policy-change invalidation decisions.
- **Acceptance criteria:** One pending approval per request; authorized operator resolves it once while pending/unexpired; race losers and stale/replayed attempts fail safely; any argument change produces a different request/digest and cannot reuse approval.
- **Security considerations:** Forged approvals, CSRF/session compromise, confused deputy, exact context display, atomic transitions, time source, self-approval rules, minimal sensitive data access.
- **Eventually required tests:** Permission matrix/two-tenant access, approve/reject/expiry transitions, concurrent opposite decisions, duplicate retries, policy/config change behavior, digest mutation for every material field, clock boundaries, audit sequence/redaction.

## 8. Audit dashboard

- **Objective:** Give authorized users a useful correlated timeline without turning audit storage into a leakage source.
- **Major deliverables:** Versioned event catalog, scoped timeline/list/detail UI, safe filters, actor/subject/correlation presentation, retention/access design, integrity/backup plan, reconciliation checks.
- **Dependencies:** Event producers in Milestones 3–7; viewer permissions and sensitive-field classification.
- **Acceptance criteria:** Required administrative/auth/request/evaluation/decision/approval events appear in order/correlation; cross-tenant access is impossible; UI/export contains no forbidden secrets; missing-event reconciliation is observable.
- **Security considerations:** Append-only-oriented database permissions, audit/state atomicity, privileged access and exports, metadata allowlist, pagination/filter query limits, database-operator residual tampering risk.
- **Eventually required tests:** Event contract snapshots, completeness for every state transition, secret sentinel/redaction, tenant/RBAC, pagination/filter abuse, append/update permissions, reconciliation and backup/restore evidence.

## 9. TypeScript SDK and simulated demo agent

- **Objective:** Demonstrate safe integration and all three policy outcomes without executing real payments.
- **Major deliverables:** Typed SDK for authorize/status with required idempotency, timeouts and safe error semantics; invoice demo fixtures/policies; CLI/UI walkthrough; local simulated execution ledger.
- **Dependencies:** Stable APIs from Milestones 6–8.
- **Acceptance criteria:** Demo produces allow below USD 1,000, approval from USD 1,000 to below 10,000, and deny at/above 10,000 or for blocked vendor/country/unauthorized action; approval resolves and timeline correlates; no bank/processor dependency or endpoint exists.
- **Security considerations:** SDK never maps errors/timeouts to allow; credentials via environment/secret mechanism only; exact digest/status matching; executor idempotency explained; synthetic data; explicit “simulation” labeling.
- **Eventually required tests:** SDK retries/timeouts/error mapping, API compatibility, digest/ID mismatch, demo boundary table and deny precedence, duplicate simulated execution prevention, credential/log sentinel, Playwright end-to-end walkthrough, network test ensuring no payment hosts.

## 10. Security and reliability hardening

- **Objective:** Address measured risks and operational failure modes before any staging claim.
- **Major deliverables:** Threat-model refresh, abuse/rate/concurrency controls, performance/load tests, dependency/SAST/secret/container scanning, backup/restore and failure tests, incident/runbooks, security headers/config, accessibility pass, remediation ledger.
- **Dependencies:** Integrated MVP through Milestone 9 and target SLO/risk decisions.
- **Acceptance criteria:** No unresolved critical/high issues without explicit accountable acceptance; fail-closed behavior verified under dependency faults; restore/recovery exercise succeeds to stated objectives; capacity limits and alerts documented; critical accessibility flows reviewed.
- **Security considerations:** Avoid availability controls that bypass authorization; privileged operations/secrets; audit integrity; supply chain/provenance; DoS isolation; compromised admin response; independent review scope.
- **Eventually required tests:** Load/soak/fault injection, rate-limit fairness, DB exhaustion, parser fuzzing, authorization/authentication security regression, backup restore, dependency outage, session/key incident drills, SAST/DAST/manual penetration testing as appropriate.

## 11. Staging deployment

- **Objective:** Deploy a production-like, non-customer environment with controlled access and operational evidence.
- **Major deliverables:** Infrastructure/deployment ADRs and code, isolated accounts/network/secrets/database, migrations pipeline, TLS/DNS, monitoring/alerts, backups, smoke tests, rollback/runbooks, synthetic data only.
- **Dependencies:** Milestone 10 gates; hosting/region/RPO/RTO/retention decisions.
- **Acceptance criteria:** Repeatable reviewed deployment; least-privilege identities and egress controls; migrations/rollback rehearsal; monitoring and backups verified; demo runs with synthetic data; no production/customer credentials.
- **Security considerations:** Environment separation, CI/OIDC and secret access, protected deployment approvals, service/DB identities, encryption, admin access logs, telemetry retention, gateway has no customer-tool egress.
- **Eventually required tests:** Post-deploy smoke/contract/E2E, infrastructure policy/scans, TLS/header checks, network/egress tests, backup/restore and rollback, credential rotation, alert delivery and disaster exercise.

## 12. Pilot preparation

- **Objective:** Establish whether a bounded design-partner pilot is safe and operable under explicitly agreed limitations.
- **Major deliverables:** Pilot scope/use-case and data-flow review, customer security requirements, support/on-call/incident processes, onboarding/offboarding/key rotation, retention/deletion/export terms, risk register, training, go/no-go checklist, legal/privacy/security reviews.
- **Dependencies:** Stable staging evidence from Milestone 11; named pilot requirements and owners.
- **Acceptance criteria:** All pilot data/tools/regions/roles/SLOs and non-goals documented; critical risks mitigated or explicitly accepted by authorized owners; operational exercises complete; customer understands Bastion authorizes but does not ensure execution behavior; rollback/exit plan exists.
- **Security considerations:** Tenant configuration review, least-privilege access, compromised-admin/key response, data minimization/residency, audit access/integrity limitations, no unsupported compliance/production-readiness claims.
- **Eventually required tests:** Pilot-specific acceptance/security test plan, tenant isolation regression, permission/key lifecycle exercise, incident tabletop, restore/recovery, load envelope, end-to-end synthetic approval/audit, offboarding/deletion/export verification.

## Current gate

Milestone 3 is implemented through both Phase 2 review checkpoints. Checkpoint 2A provides synthetic
development identity, secure server sessions, atomic organization bootstrap, creator ownership, a
sandbox environment, and the audit foundation. Checkpoint 2B adds active organization switching,
centralized RBAC, membership/environment administration, owner-invariant concurrency controls,
adversarial tenant tests, minimal control-plane pages, and the bounded Administrative Activity list.
Phase 3 implements Milestone 4's bounded agent registry, environment binding, one-time credential
issuance, runtime authentication proof, revocation, safe metadata, and administrative events. It
is followed by Phase 4, which implements Milestone 5's pure deterministic language plus policy
versioning and human simulation. Phase 5 implements the Milestone 6 initial authorization slice:
runtime authentication, strict proposal parsing, durable requests and initial decisions,
organization/agent-scoped idempotency, coherent policy evidence, fail-closed errors, PostgreSQL rate
limits, and a minimal safe human decision view. Phase 6 implements Milestone 7's atomic approval
request creation, bounded review context, tenant-scoped queue, insert-only human resolution, expiry,
and agent-qualified lifecycle polling. SDK behavior, execution authority, and independently
verified execution remain unimplemented. Phase 6.5 separates the private product
and public marketing websites without changing backend authority. Phase 7 adds one bounded,
credential-authenticated execution start and one terminal agent-reported result per eligible
decision, tenant-scoped human execution views, separate durable rate limits, and synthetic demo
records. These records are agent assertions, not tool invocation or independently verified proof.
Phase 8 implements the bounded Milestone 8 investigation slice: a governed lifecycle derived from
existing committed records, SQL-derived observability, manual versioned incidents, environment
controls for new optional telemetry, and role-based sensitive-value omission. It does not add a
parallel history projection, automatic alerts/incidents, retention/deletion/export enforcement, or
independent execution verification. Phase 8.5 provides the premium two-site presentation and Phase
8.6 hardens cross-phase clock, rollback, historical deadline, and assurance boundaries.

Phase 9 is intentionally split into five reviewed checkpoints:

1. **Phase 9.1:** production infrastructure and operational foundation.
2. **Phase 9.2:** production human authentication, account recovery, invitations, MFA foundation,
   and enterprise identity preparation.
3. **Phase 9.3:** Python SDK, TypeScript SDK, integration examples, and developer tooling.
4. **Phase 9.4:** retention, deletion, exports, backups, monitoring, operational security, and
   capacity validation.
5. **Phase 9.5:** customer onboarding, pilot documentation, support operations, final security
   review, and pilot-readiness gate.

Phase 9.3 is the current implementation gate. Phase 9.1 merged fail-closed production
configuration, pinned non-root OCI targets, distinct migration/runtime database boundaries,
graceful lifecycle controls, secure HTTP/logging defaults, hardened CI, runbooks, and an isolated
local production simulation. Phase 9.2 merged invitation-only password authentication, verifier-only
recovery and invitation tokens, TOTP MFA, server-side session controls, and SMTP delivery. It does
not create external infrastructure or enterprise SSO. Phase 9.3 adds private TypeScript and Python
server SDKs, a minimal CLI, a versioned contract, shared fixtures, and local integration tooling.
Packages remain unpublished, and Phase 9.4–9.5 remain unimplemented.
