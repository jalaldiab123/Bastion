# ADR 0017: Derived governed history, manual incidents, and telemetry data controls

**Status:** Accepted

## Context

Bastion has durable authorization, approval, and agent-reported execution records, but operators
need a coherent tenant-scoped view, bounded analysis, manual investigation records, and explicit
control over optional telemetry. A separate mutable history projection would duplicate the source
of truth and create reconciliation risk.

## Decision

Derive governed history and observability directly from existing lifecycle tables in repeatable-read
PostgreSQL transactions using one database timestamp per response. Filter and paginate in SQL with
stable `(received_at, id)` cursors. Add only indexes required for the bounded query contract.

Add manual incidents with a current optimistic-versioned state and typed append-only event rows.
Incident mutations lock and reauthorize the tenant before the incident row, append their event, and
write allowlisted Administrative Activity metadata in one transaction. Incidents may link existing
tenant-qualified authorization requests but do not modify lifecycle records.

Add environment-scoped controls for new approval context, execution external references, and result
metadata. Reject disallowed data rather than silently dropping it. Normalize configured object keys
strictly and permanently reject built-in secret-related keys. Settings changes do not rewrite
historical rows. Preserve committed idempotent replay behavior by applying current settings only to
new lifecycle attempts.

Restrict optional telemetry visibility to owner, admin, and security-admin roles. Lower-privileged
queries omit sensitive columns rather than selecting and filtering them in application memory.

## Consequences

- Lifecycle state remains explainable from committed source records without projection drift.
- Bounded joins and aggregates need indexes and performance measurement before pilot-scale use.
- The original Phase 8 implementation inferred old allow expiry from current configuration. The
  later ADR 0018 correction persists exact deadlines for new decisions and treats legacy missing
  deadlines as unavailable instead of inventing certainty.
- Incident text and optional telemetry remain untrusted customer-controlled data and require typed
  validation, escaping, tenant scoping, and restricted visibility.
- Data-control changes are prospective; customers need separate retention/deletion work for old data.
- History covers only actions routed or reported through Bastion.

## Rejected alternatives

- A materialized history table: duplicates lifecycle truth and introduces reconciliation semantics.
- Silent metadata stripping: changes authenticated request meaning and weakens idempotency clarity.
- Retroactive rewriting on settings update: damages durable evidence and creates destructive scope.
- Arbitrary incident event JSON: expands leakage and rendering risk.
- Automatic incident creation or alerts: requires detection quality and operations design outside
  Phase 8.
