# Phase 6: Human Approval Lifecycle

**Status:** Completed and merged before Phase 7

## Scope and non-authority boundary

Phase 6 turns each newly committed `approval_required` authorization decision into exactly one
durable approval request. It adds a tenant-scoped human queue, one immutable approval or rejection,
derived expiry, and an agent-qualified lifecycle-status endpoint.

Approval is informational workflow state. Phase 6 did not create an execution token, signed permit,
bearer grant, grant-consumption endpoint, execution record, execution report, or tool invocation.
Phase 7 subsequently added a separately authenticated, revalidated reporting lifecycle; it still
does not create execution authority.

## Wire contracts

- `POST /v1/authorize` continues to accept request `schemaVersion: 1`.
- Successful authorization responses now use `schemaVersion: 2` for `allow`, `deny`,
  `approval_required`, and idempotent replay.
- Internal policy/hash identifiers formerly present in the pre-pilot response are not public.
- Only `approval_required` includes `approval`, containing the request ID, current effective status,
  expiry, and relative status path.
- `GET /v1/approval-requests/:approvalRequestId` returns lifecycle schema version 1 and only stable
  authorization/approval IDs, status, and timestamps. Context, notes, resolver identity, credential
  metadata, and policy evidence are never returned to the agent.

There is no SDK in the repository. Gateway tests and internal callers were migrated atomically.

## Atomic creation and legacy compatibility

Authorization request, initial decision, and approval request are inserted in one PostgreSQL
transaction. `allow` and `deny` create no approval. Failure at any insertion or commit boundary
retains none of the transaction's rows. A unique decision reference and restrictive composite
foreign key enforce one request per decision and limit references to decisions whose effect is
`approval_required`.

Migration `0006` performs no historical backfill. A Phase 5 approval-required decision can therefore
exist without an approval request. Replaying that legacy idempotency key returns a sanitized 503,
does not synthesize or partially create a workflow, and requires the agent to make a new
authorization attempt with a new idempotency key.

## Approval context

`approvalContext` is optional display-only input. It is included in the canonical authorization
request hash but never influences policy evaluation. It is persisted only for an approval-required
decision. The object is limited to 16 keys and 4 KiB canonical UTF-8, with keys at most 64
characters and scalar string values at most 256 characters. Values may be strings, finite bounded
numbers, booleans, or null; nested objects and arrays, dangerous keys, control characters,
duplicates, malformed UTF-8, and oversized data fail with generic errors.

Context is never logged, copied to audit metadata, placed in URLs/cookies, or returned to agents. It
is rendered only through React escaping after typed validation to an authorized human.

## Human authorization and resolution order

All active roles may view approvals. Owner, admin, security admin, and operator may resolve;
viewer may not. Current authorization comes from the active PostgreSQL session, user, organization,
and membership. `resolving_role_snapshot` is copied only from the validated `membership_role` enum
and is historical evidence, never current authorization.

A resolution transaction takes locks and checks in this order:

1. organization and current active membership;
2. current active user and exact unrevoked human session;
3. environment and agent;
4. exact tenant-qualified approval request;
5. any existing resolution;
6. fresh `clock_timestamp()`;
7. unresolved and pending-expiry checks;
8. active environment and agent checks for approval;
9. one insert-only resolution.

Rejection remains possible after an agent or environment is disabled so a reviewer can close unsafe
work. The approved validity deadline is derived from the same post-lock database time as the
resolution. A uniqueness constraint resolves races; losers receive a safe conflict. Resolutions are
never updated or deleted by an application service.

## Agent polling order and rate limiting

Candidate credential lookup locates the tenant only. The status transaction locks the active
organization, environment, agent, and exact credential; recomputes the complete credential verifier;
then obtains fresh PostgreSQL time. Expiration, revocation, status, ownership, and verifier checks
complete before the dedicated polling bucket is consumed. Invalid credentials therefore return one
generic 401 and do not consume polling capacity.

The request lookup includes organization, environment, and agent predicates. A credential cannot
list approvals and cannot read a different agent's request. Foreign and nonexistent IDs both return
generic 404. Polling uses a separate PostgreSQL fixed-window bucket so it cannot consume authorization
capacity.

## Storage and lifecycle

`approval_requests` stores the exact decision/request relationship, tenant/environment/agent scope,
optional bounded context, creation time, and pending deadline. `approval_resolutions` stores one
outcome, resolver user and bounded role snapshot, resolution time, optional bounded note, and an
approved-valid-until timestamp only for approval. Effective state is derived as:

- unresolved before pending deadline: `pending`;
- approved before approved-valid-until: `approved`;
- immutable rejected resolution: `rejected`;
- unresolved or approved state past its deadline: `expired`.

The queue is operational workflow history, not `/app/activity` administrative audit history. Phase 6
does not create audit events for authorization, polling, or approval state transitions.

## Residual risks and deferred work

Organization and credential locks prioritize correctness over throughput and can serialize tenant
mutations or polling per credential. Load testing, edge DDoS controls, separate runtime/migration
database roles, retention, external identity, step-up authentication, separation of duties,
multi-person approvals, notifications, and independent security review remain pre-pilot work.
