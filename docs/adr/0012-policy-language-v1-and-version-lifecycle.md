# ADR 0012: Policy Language v1 and Version Lifecycle

- **Status:** Accepted
- **Date:** 2026-07-11

## Context

ADR 0006 established a pure, limited engine but left canonical representation, complexity bounds, target breadth, and exact wire vocabulary open. Phase 4 uses multi-rule documents, `approval_required`, optional agent/resource lists, and `not_exists`, while deferring planned string operators.

## Decision

Language v1 is the strict JSON document specified in `docs/POLICY_LANGUAGE.md`. The effect vocabulary is `allow`, `approval_required`, and `deny`. Operators are `eq`, `neq`, `in`, `not_in`, `lt`, `lte`, `gt`, `gte`, `exists`, and `not_exists`. Target tool/action lists are required; agent/resource lists are optional; all conditions must match. Zero conditions are allowed for an explicit bounded target rule. Arbitrary code, regular expressions, string search operators, and nested boolean expressions are excluded.

Canonical JSON recursively sorts object keys while preserving arrays. A SHA-256 digest protects public policy-content integrity. The pure package accepts candidates plus trusted context and performs no I/O. Persistence has stable policies and immutable published versions, at most one draft per policy, optimistic draft revisions, and one tenant-qualified active-version reference. Publishing and activation serialize on organization, environment, policy, then version rows.

Phase 4 simulation is a side-effect-free human control-plane operation. It does not create a runtime authorization request, decision, approval, or per-simulation audit event.

## Consequences

The vocabulary and bounds are small enough to test exhaustively and default safely, at the cost of limited expressiveness. Older planning examples using `require_approval`, `contains`, `starts_with`, or `ends_with` are superseded for version 1. Any semantic expansion requires a new language version and migration/compatibility analysis.

## Alternatives considered

- Retain the early single-effect document: rejected because independent rules and deterministic conflict evidence are required.
- Store mutable JSON directly on a policy row: rejected because publication history and trustworthy evidence require immutable versions.
- Add an external policy runtime: rejected as unnecessary scope and attack surface.
- Persist every simulation: rejected because this is configuration analysis, not Phase 5 runtime decision processing.
