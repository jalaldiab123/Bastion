# Instructions for Coding Agents

These instructions apply to the entire repository. More specific nested `AGENTS.md` files may add constraints but must not weaken these security invariants.

## Before editing

1. Read this file, `README.md`, relevant specifications/ADRs, and any nearer `AGENTS.md`.
2. Inspect the working tree and existing implementation. State what exists, assumptions, intended scope, plan, and relevant security boundaries before edits.
3. Preserve unrelated user changes. Ask before materially expanding scope or changing an accepted architectural decision.
4. Implement only the requested phase. Do not turn planning tasks into feature work.

## Git safety

- Treat all existing changes as user-owned unless proven otherwise.
- Never discard, overwrite, force-push, rewrite history, or use destructive reset/clean commands without explicit authorization.
- Prefer small, reviewable commits when commits are requested. Do not commit secrets, generated credentials, local databases, or environment files.
- Do not claim checks passed unless they were actually run; report exact commands and failures.

## Tenant isolation and identifiers

- Every tenant-owned read, write, update, delete, join, uniqueness check, and background job must be scoped by trusted `organization_id` derived from authenticated context.
- Never accept a client-supplied organization ID as authority. Never authorize access solely because an opaque identifier exists.
- Prefer repository/service APIs that require organization scope, tenant-qualified constraints, and tests using two organizations. Review raw SQL explicitly.
- Cross-tenant references must be prevented by schema constraints where practical and by server-side authorization always.

## Authentication, RBAC, and API keys

- The UI is untrusted. Enforce authentication and centralized permission checks server-side for every operation.
- Define permissions centrally and map `owner`, `admin`, `security_admin`, `operator`, and `viewer` to permissions. Do not scatter role-name comparisons through handlers.
- Generate agent keys with a cryptographically secure RNG. Use a non-secret key identifier plus a high-entropy secret. Display the raw key once.
- Persist only a versioned fixed-length verifier/digest appropriate for high-entropy keys, plus safe metadata. Phase 3 uses SHA-256 of the complete generated token under ADR 0011 and has no pepper; changing that algorithm requires a new migration and ADR. Never log, audit, trace, later return, or store raw keys.
- Check tenant, environment, agent status, key status, expiry, and revocation on every authentication. Revocation must fail closed.

## Policy engine invariants

- Keep `packages/policy-engine` pure: no database, network, clock, filesystem, randomness, dynamic code loading, or customer executable code.
- Validate and normalize input before evaluation. Accept only documented effects and operators; no JavaScript, SQL, regex, templates, or arbitrary expressions.
- Evaluation order is deterministic: applicable matched `deny` overrides `require_approval`, which overrides `allow`; no match is `deny`.
- Use explicit type semantics and canonical data. Do not silently coerce strings, numbers, money, dates, or missing values.
- Version policies immutably. Record the exact policy versions and engine version used for every decision.

## Approvals, idempotency, and audit

- Bind an approval to the organization, decision request, canonical request digest, policy result/version, environment, agent, tool, and action reviewed.
- Approval/rejection must be a conditional, transactional state transition. Completed, rejected, cancelled, superseded, or expired approvals cannot be reused.
- Idempotency keys are scoped to organization + authenticated agent + operation. The same key and same canonical payload returns the stored result; a different payload is a conflict.
- Do not imply that gateway idempotency guarantees exactly-once execution by an external agent.
- Emit structured, schema-versioned events for every authorization attempt (including authentication/validation failure), evaluation, decision, approval, and administrative change. Pre-auth events may lack trusted tenant attribution; never use a caller-supplied organization claim as audit authority. Do not put secrets, authorization headers, session tokens, full sensitive payloads, or raw credentials in audit metadata.
- Business state and its audit event must be committed atomically (transactional outbox/event row pattern). Treat audit storage as tamper-evident/append-only-oriented, not magically immutable.

## Logging, tracing, and errors

- Use allowlisted structured fields and centralized recursive redaction. Redact headers, cookies, credentials, tokens, secrets, and sensitive action arguments before serialization.
- Keep public errors generic. Do not leak whether cross-tenant objects, users, agents, or keys exist.
- Propagate correlation/trace IDs, not credentials. Audit events and operational logs serve different purposes.
- Bound request size, JSON depth/complexity, query cost, timeouts, and concurrency at ingress. Authentication and authorization failures fail closed.

## Database and migrations

- Use PostgreSQL and Drizzle as accepted in ADR 0004. No production migrations are permitted during Phase 0.
- From Phase 1 onward, generate reviewed migrations; never edit an applied migration. Include forward/backward compatibility and rollback/data-backfill notes.
- Use transactions for security-relevant state changes. Add tenant-qualified unique/foreign-key constraints where feasible. Avoid database defaults that hide security-sensitive state.
- Never run destructive migrations or production database commands without explicit approval and a recovery plan.

## Testing requirements

- Add tests proportionate to each change. Security-sensitive behavior needs negative and adversarial cases, not only happy paths.
- Required suites eventually include: pure policy truth tables and determinism/property tests; two-tenant isolation; permission matrices; API-key lifecycle/revocation; idempotency payload mismatch; concurrent approval races/expiry; audit completeness/redaction; request limits; integration tests against PostgreSQL; and Playwright critical flows.
- Tests must use synthetic credentials and simulated payments only. Never contact a real bank, processor, or customer tool.

## Dependencies and scope

- Use the approved stack and workspace packages. Pin and review dependencies; prefer platform/library capabilities already present.
- Do not add Kubernetes, Kafka, billing, real payments, custom ML models, arbitrary code execution, unnecessary services, Redis, or BullMQ without an accepted need and decision record.
- Do not install a large framework or introduce a new service during an unrelated task. Keep control-plane and runtime concerns separated without premature microservices.
- Never weaken deny-by-default, tenant scoping, server RBAC, exact-request approval binding, deterministic evaluation, or redaction to make a test pass.

## Completion report

Every task handoff must state: outcome; files changed; important decisions/assumptions; security impact; migrations/dependencies added; exact validation commands and results; known gaps/risks; and the recommended next bounded task. Never claim production readiness, security, compliance, certification, or immutability.
