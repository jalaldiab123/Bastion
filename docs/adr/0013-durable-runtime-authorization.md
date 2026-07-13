# ADR 0013: Durable runtime authorization and idempotency

**Status:** Accepted

## Context

Phase 5 must connect authenticated agent credentials to deterministic policy evaluation while
preserving retry safety, tenant isolation, coherent policy evidence, and fail-closed behavior. It
must not retain full customer action payloads or create human approvals.

## Decision

Expose one Fastify command, `POST /v1/authorize`. Authenticate and revalidate the exact credential
inside a PostgreSQL transaction. Use an authorization request row as the idempotency reservation,
unique by organization, agent, and SHA-256 idempotency-key digest. Bind the canonical request digest
to the validated action plus trusted organization, environment, and agent identity, while excluding
credential identity so rotated credentials can replay safely.

In the same transaction, select the active published policy versions, verify their document hashes,
run the pure engine, and insert one durable decision containing bounded matched-rule and policy
snapshot evidence. Store an attributes digest, never raw attributes or the raw idempotency key. Use
a PostgreSQL fixed-window bucket per credential for the initial abuse limit.

SHA-256 digests in this phase are equality and integrity identifiers, not encryption or
anonymization. Low-entropy attributes and predictable idempotency keys may be guessable by a reader
with database access. Customer-facing pages do not display these digests. A versioned,
domain-separated keyed-digest design—or removal of the separate attributes digest—remains an
explicit pre-pilot privacy decision.

Serialize runtime reads with human mutations through the organization row: runtime takes a shared
lock; tenant mutations retain their existing exclusive lock. Runtime then locks environment, agent,
credential, rate bucket, and idempotency reservation in a stable order.

## Consequences

- Identical retries return the original decision even after policy publication or credential
  rotation; changed-content retries conflict.
- PostgreSQL is on the authorization path. Its failure returns 503 and must never become allow.
- Raw action attributes are unavailable for later approval display. Phase 6 must decide a separate,
  explicit retention model before creating approval records.
- The database-backed rate limit is coherent and dependency-minimal, but it is not an edge DDoS
  defense and may become a contention point under load.
- Shared organization locks and exclusive credential/rate-bucket locks favor correctness over
  throughput. Requests may serialize per credential; benchmarking, pool sizing, and database-role
  separation remain pre-pilot work.
- More than 32 applicable active versions is an incomplete snapshot and returns 503 with a rolled
  back transaction; it is not persisted as a system-failure decision.
- `approval_required` is only an initial effect in Phase 5; no approval or final status exists yet.
- ADR 0014 extends the pre-pilot wire response to schema version 2 and adds atomic approval requests;
  the initial decision and the Phase 5 storage/idempotency semantics remain unchanged.

## Rejected alternatives

- In-memory idempotency or rate limiting: not coherent across processes and lost on restart.
- Redis in Phase 5: an additional dependency is not yet justified.
- Storing full request attributes: violates the minimum-retention boundary for this checkpoint.
- Credential-scoped idempotency: rotation could create duplicate decisions.
- Returning allow on database or evaluator failure: violates fail-closed authorization.
