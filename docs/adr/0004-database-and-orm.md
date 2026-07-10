# ADR 0004: PostgreSQL with Drizzle ORM

- **Status:** Accepted for planning
- **Date:** 2026-07-10

## Context

Organizations, memberships, policies, idempotency, decisions, approvals, and audit state need relational constraints and transactions. Approval races and atomic audit emission are central correctness concerns.

## Decision

Use PostgreSQL as the initial system of record and Drizzle for typed schema/query/migrations in `packages/db`. Every tenant-owned table carries `organization_id`; repositories require trusted tenant scope; use tenant-qualified unique/foreign-key constraints where practical. Security-relevant state and its audit event commit in one transaction. Conditional transitions/unique constraints coordinate idempotency and approvals.

Migrations are reviewed, forward/backward-compatible where deployment requires it, and run by a distinct controlled identity. Do not create production migrations in Phase 0. Evaluate PostgreSQL row-level security later as defense in depth, never as a replacement for scoped application access.

## Consequences

PostgreSQL provides transactions, constraints, and operational maturity. A shared database increases blast radius and requires careful query discipline, pool management, backups, and least privilege. Drizzle improves typed access but cannot prove authorization or eliminate unsafe raw SQL.

## Alternatives considered

- **Document database:** flexible payload storage but poorer fit for relational tenant constraints and approval/idempotency transactions.
- **Separate database per tenant:** stronger physical isolation but too much provisioning/migration overhead for MVP.
- **Prisma/other ORMs:** viable; Drizzle is chosen for explicit SQL-oriented typing and preferred stack.
- **Event store as primary:** unnecessary complexity; relational state plus structured audit rows is adequate initially.

## Follow-up

Write a schema ADR if final relationships, RLS, partitioning, retention, or audit-integrity design materially change this plan.
