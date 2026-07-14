# ADR 0016: Agent-reported execution lifecycle

**Status:** Accepted

## Context

Authorization and approval establish whether an external agent may proceed, but they do not show
whether that agent attempted or completed the action. Bastion needs a bounded operational record
without becoming a tool executor, issuing a bearer permit, or claiming independent proof of an
external side effect.

## Decision

Accept credential-authenticated execution start, terminal-result, and status reports. Bind each
execution to exactly one immutable authorization decision and permit at most one execution per
decision and one terminal result per execution. An `allow` decision is startable only within a
bounded post-decision window. An `approval_required` decision is startable only while its exact
approved resolution remains valid. A deny decision is never startable.

Store the reporting credential as provenance, while permitting any currently valid credential for
the same agent to retrieve or complete the record. Revalidate organization, environment, agent,
and exact credential state under PostgreSQL locks on every runtime operation. Use one final fresh
PostgreSQL time obtained after all operation-specific blocking locks for expiry, rate windows, and
lifecycle timestamps. Late credential expiry aborts the transaction and its provisional rate or
usage changes.

Use separate durable per-credential rate buckets for execution writes and status reads. Start and
result idempotency store only SHA-256 equality digests of the raw key and canonical request. These
digests are not encryption or anonymization. Raw keys, credentials, request bodies, external
references, and result metadata do not enter logs.

Expose tenant-scoped human read pages through centralized `executions:view`. Keep execution rows
out of Administrative Activity: they are operational lifecycle data, not human administrative
audit events.

## Consequences

- Bastion records what the authenticated agent reports; it does not execute or independently
  verify the external action.
- Approval validity gates execution start. Once start commits, later approval expiry does not
  prevent the one terminal report, although current identity and tenant state still must permit it.
- One-decision/one-execution and one-execution/one-result uniqueness prevent duplicate lifecycle
  rows, but cannot guarantee exactly-once customer-tool side effects.
- Organization and credential locking favors correctness over throughput and requires load testing
  before a pilot.
- External references and bounded result metadata are customer-controlled assertions and must be
  escaped, tenant-scoped, and treated as untrusted display data.

## Rejected alternatives

- Executing customer tools: expands Bastion into a high-risk proxy and confused deputy.
- Signed permits or execution tokens: creates delegated execution authority not needed for
  reporting.
- Mutable execution status rows: obscures the insert-only terminal transition and weakens race
  reasoning.
- Administrative audit events per report: conflates machine operational state with human
  configuration activity.
- Application wall-clock correctness: timestamps read before blocked locks can make expiry and
  rate decisions from stale time.
