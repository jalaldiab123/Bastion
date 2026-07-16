# Phase 7: Execution Reporting

**Status:** Committed and merged through PR #8; post-merge CI passing

## Scope and trust boundary

Phase 7 records a lifecycle asserted by an authenticated agent after an authorization decision.
It adds one start record and at most one terminal `succeeded` or `failed` result. Bastion does not
call the customer tool, verify the side effect, issue an execution token, or guarantee exactly-once
external execution.

The runtime endpoints are:

- `POST /v1/executions`
- `POST /v1/executions/:executionId/result`
- `GET /v1/executions/:executionId`

All use schema version 1, return `Cache-Control: no-store`, and require a currently valid agent
credential. A rotated credential for the same active agent may complete or retrieve an execution.
Foreign and nonexistent IDs have equivalent safe behavior.

## Eligibility and lifecycle

An immutable `deny` decision can never start. A new `allow` decision records the exact end of its
configured start window, which defaults to 15 minutes and is bounded from one minute to 24 hours.
Execution eligibility uses that persisted deadline; legacy allow decisions without one fail closed. An
`approval_required` decision must reference its exact approval request and an approved resolution
whose validity has not expired at the fresh post-lock PostgreSQL start time. Legacy or incomplete
approval state fails closed.

Each decision has at most one execution and each execution has at most one terminal result. Later
approval expiry does not invalidate an already committed start. Current organization, environment,
agent, and credential state is still revalidated before a result or status response.

## Authentication, locking, and time

Candidate credential lookup locates a tenant only. Each transaction locks and revalidates the
organization, environment, agent, and exact credential and recomputes the complete token verifier.
It then locks operation-specific rate/idempotency, decision/execution, and applicable approval rows
before reading one final fresh PostgreSQL time. Credential expiry and lifecycle validity are checked
against that final time. A credential that expires behind a later lock aborts the entire transaction,
including provisional usage and rate-limit changes.

Success returns only after commit. Rollback retains no execution, result, or orphan idempotency
state. A test-only fault boundary proves retries can safely recover after rollback. Controlled
PostgreSQL lock tests prove current agent state wins over a blocked start.

## Idempotency and rate limits

Start and result use independent required `Idempotency-Key` values. The same key and canonical body
replays the original committed object; changed content conflicts. A different key cannot create a
second execution or terminal result. Raw keys are never stored.

Starts and results share a durable per-credential bucket, defaulting to 60 requests per 60 seconds.
Status reads use a separate bucket, defaulting to 120 requests per 60 seconds. Malformed bodies and
invalid credentials consume neither bucket. Authenticated replays, conflicts, and not-found
operations do consume capacity.

## Data minimization

Start may include one normalized external reference. A result may include a canonical result code
and a flat, bounded metadata object. These fields never enter structured logs or agent status
responses. Human pages validate and escape them and never render raw JSON, credentials,
idempotency data, hashes, policy conditions, authorization attributes, or approval context.

SHA-256 digests are internal equality/integrity identifiers. They are not encryption or
anonymization and are not customer-facing.

## Human control plane and demo

All five active roles receive the centralized `executions:view` permission. `/app/executions` and
`/app/executions/[executionId]` provide tenant-scoped, bounded operational views. Agent details show
recent reports. The pages state prominently that execution status is agent-reported and was not
executed or independently verified by Bastion.

The synthetic Northstar demo includes started, succeeded, failed, and approval-backed examples,
each tied to a distinct decision. It contains no retrievable credential and performs no external
action.

## Deferred work

SDKs, tool integrations, signed grants, independent execution verification, webhooks, a complete
agent timeline, analytics, exports, retention controls, production database-role separation, and
throughput benchmarking remain outside Phase 7.
