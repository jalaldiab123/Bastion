# ADR 0014: Atomic human approval lifecycle

**Status:** Accepted

## Context

An initial `approval_required` effect is not itself a human decision. Bastion needs a durable,
tenant-qualified workflow without storing full action attributes, weakening Phase 5 idempotency, or
creating execution authority. Creation and resolution must remain coherent under retries, expiry,
revocation, disable operations, and concurrent reviewers.

## Decision

Create exactly one `approval_requests` row in the same transaction as every new Phase 6
approval-required authorization decision. Add one insert-only `approval_resolutions` row for the
first valid approval or rejection. Effective pending/approved/expired state is derived from immutable
timestamps using fresh PostgreSQL time obtained after the relevant locks.

Use restrictive, tenant-qualified foreign keys and uniqueness constraints. The approval request
references the complete decision key including the `approval_required` effect. Resolution role is a
bounded `membership_role` snapshot copied only from freshly authorized database state. It is evidence
and is never used to authorize later access.

Keep request schema version 1 and bump successful authorization responses to schema version 2. The
new response omits internal hashes and includes bounded approval metadata only when the initial
effect is `approval_required`. Idempotent replay keeps the immutable decision but derives current
approval status.

Do not backfill Phase 5 decisions. A legacy approval-required replay without a request fails with a
sanitized service-unavailable response and creates no row; a new idempotency key is required.

Expose a credential-authenticated, agent-qualified status GET with a separate PostgreSQL rate bucket.
Authenticate and lock first, obtain fresh database time second, consume the poll bucket third, and
load the scoped workflow last. Keep human context, notes, resolver data, policy evidence, and all
credential material out of this response.

## Consequences

- A post-Phase 6 transaction cannot commit an approval-required decision without its approval
  request through the application service; database constraints enforce the request-to-decision
  direction.
- Concurrent human resolutions serialize and at most one immutable outcome commits.
- Disabled agents/environments cannot be approved, but an authorized reviewer may reject pending
  work.
- Polling an expired/revoked credential does not consume a bucket.
- Context is useful but deliberately small and display-only; raw policy attributes remain absent.
- Organization and credential locks favor correctness over throughput and require benchmarking
  before a pilot.
- Approval is informational state only. This decision introduces no permit, grant, consumption,
  execution, reporting, or tool-proxy capability.

## Rejected alternatives

- Backfilling Phase 5 decisions: it would manufacture workflows outside the original atomic
  authorization transaction and obscure provenance.
- Updating an approval request state column: mutable terminal state is less auditable and creates
  more transition races than a single resolution row.
- Application wall-clock correctness: timestamps obtained before blocked locks can admit stale
  expiry decisions.
- Sharing the authorization rate bucket: polling would consume proposal capacity.
- Returning context or reviewer data to agents: unnecessary disclosure and confused-deputy risk.
- Execution tokens or signed permits: Phase 7 design work and explicitly outside this checkpoint.
