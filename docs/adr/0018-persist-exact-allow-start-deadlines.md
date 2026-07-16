# ADR 0018: Persist exact allow-start deadlines

**Status:** Accepted

## Context

Phase 7 enforced a configurable window for starting an execution from an `allow` decision. Phase 8
history initially derived the deadline by adding the currently deployed configuration to the
historical decision timestamp. Changing configuration could therefore reinterpret an old decision,
and preexisting rows did not contain enough information to reconstruct the original deadline.

## Decision

Persist `allow_start_valid_until` on every new `allow` authorization decision in the same
transaction as the decision. Derive it from the fresh post-lock PostgreSQL decision time and the
validated configuration in effect for that authorization. Execution eligibility, governed history,
and observability use only this stored value.

Keep the column nullable solely for compatibility with decisions committed before migration 0009.
A legacy allow decision with no deadline is not assigned an inferred value: execution start fails
closed, history reports `unavailable`, and observability counts it as legacy unavailable. Non-allow
decisions must have a null deadline.

## Consequences

- Configuration changes cannot alter the lifecycle meaning of a newly committed allow decision.
- Legacy data remains readable without claiming a deadline that Bastion cannot prove.
- The database check constrains effect/deadline consistency, while the authorization service
  enforces the post-migration reverse invariant that every new allow decision has a deadline.
- Migration 0009 is additive and performs no historical backfill.

## Rejected alternatives

- Continue deriving from current configuration: reinterprets historical state.
- Backfill using the current value: invents certainty and may grant or remove eligibility wrongly.
- Store only a TTL duration: still requires reconstructing which configuration applied and is less
  direct than the committed deadline used by execution eligibility.
