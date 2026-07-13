# Phase 5: Runtime Authorization Gateway

**Status:** Implemented and merged; extended by Phase 6 response schema version 2

## Scope

Phase 5 connects Phase 3 agent credentials to the Phase 4 deterministic policy engine. It adds one
runtime command, `POST /v1/authorize`, durable request and initial-decision records, agent-scoped
idempotency, a PostgreSQL per-credential fixed-window rate limit, and tenant-scoped read-only human
decision pages. Bastion still does not create approvals or execute customer tools.

## HTTP contract and limits

- Exactly one `Authorization: Bearer <credential>` header.
- Exactly one `Idempotency-Key` using `[A-Za-z0-9._:-]`, 16–128 characters.
- Literal `Content-Type: application/json`; alternate, duplicated, or parameterized values fail.
- Authorization body maximum: 32 KiB based on bytes actually read by Fastify.
- Attributes retain the Phase 4 maximum of 16 KiB plus existing depth, key, property, array, and
  scalar limits.
- Top-level schema is strict: schema version 1, normalized tool/action, optional normalized
  resource type, and attributes. Caller-provided identity fields are rejected.
- Successful `allow`, `deny`, and `approval_required` results use HTTP 200. Errors use 400, 401,
  409, 429, or 503. All endpoint responses use `Cache-Control: no-store`.

Any non-200 result is not authorization. `approval_required` records only the initial policy effect;
there is no approval row or final-decision polling endpoint in this phase.

## Trusted identity and transaction

The credential parser supplies only a candidate credential ID. Final acceptance locks and verifies
fresh PostgreSQL state in this order:

1. active organization (`FOR SHARE`);
2. active environment (`FOR SHARE`);
3. active agent (`FOR SHARE`);
4. exact credential (`FOR UPDATE`) with verifier, expiry, and revocation checks;
5. per-credential rate bucket (`FOR UPDATE`);
6. organization/agent/idempotency reservation;
7. active published policy snapshot and decision insert.

Human tenant mutations take the organization row `FOR UPDATE`, so disable, revocation, and policy
publication serialize against runtime authentication and snapshot selection. The trusted
organization, environment, agent, and credential context comes only from the locked database rows.

## Idempotency and evidence

The raw idempotency key is SHA-256 hashed and scoped by organization plus agent. The canonical
request hash includes schema, normalized request fields, validated attributes, and trusted
organization/environment/agent identity. It intentionally excludes credential identity so a retry
after safe credential rotation returns the original decision.

An identical retry returns the original request ID, decision ID, timestamp, effect, reason, engine
version, and matched rules with `idempotentReplay: true`; it is never reevaluated. The snapshot hash
remains an internal integrity value and is not returned by the Phase 6 response schema.
Changed content returns a sanitized conflict. The unique reservation ensures concurrent identical
requests commit one request and one decision.

Stored request data includes a separate attributes hash but no raw attributes. Stored decision
evidence contains bounded IDs, normalized keys, effects, reason codes, version numbers, and hashes.
Evidence JSON is schema-validated again before replay or human rendering. Policy documents and
customer descriptions are not returned.

The SHA-256 values retained by Phase 5 are equality and integrity identifiers. They are not
encryption and are not anonymization: a database reader may be able to guess low-entropy attributes
or predictable idempotency keys and compare their digests. Full hashes are therefore omitted from
the normal customer UI. Whether to remove the separate attributes digest or introduce a versioned,
domain-separated keyed digest is an explicit pre-pilot privacy decision, not part of this checkpoint.

## Failure semantics

No applicable allow rule produces deterministic default deny. Invalid or hash-mismatched applicable
policy state produces a persisted system-failure deny when PostgreSQL remains writable. Database,
transaction, or persistence failure returns sanitized 503 and no decision; callers must fail closed.
Rate-limit requests are counted transactionally per credential and window; the first N requests are
accepted and later requests receive 429 with a bounded `Retry-After`.

An applicable-policy query that detects more than the supported 32 active versions has not
established a complete snapshot. It therefore rolls back and returns sanitized 503 rather than
persisting a denial with incomplete evidence.

Organization and credential locks prioritize credential, tenant-state, and policy-snapshot
correctness over throughput. Authorization traffic can serialize per credential, and tenant
configuration writes serialize with runtime reads through the organization row. Load benchmarking,
pool sizing, keyed-digest selection, and separation of migration/admin and runtime database roles
remain required pre-pilot work.

The actual-socket boundary test can be rerun with:

```bash
pnpm exec vitest run apps/gateway/test/authorization-socket.integration.test.ts \
  --config vitest.integration.config.ts
```

It uses an ephemeral loopback listener and synthetic in-memory decisions, retains no credential or
request artifacts, and closes the listener after the test.

## Deliberate non-goals

Phase 6 subsequently adds approvals and a status API without changing Phase 5's stored initial
decision. Historical Phase 5 `approval_required` decisions are intentionally not backfilled; their
replay fails safely and a new idempotency key is required to enter the Phase 6 lifecycle.

No execution, webhooks, SDK, full payload retention, runtime
audit event per request, agent action history, analytics, billing, or Phase 6/7 placeholder tables are
included. The control-plane list is a minimal safe decision view, not the full audit product.
