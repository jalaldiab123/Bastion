# ADR 0010: Tenant administration and centralized RBAC

- **Status:** Accepted for Phase 2 Checkpoint 2B
- **Date:** 2026-07-11

## Context

Checkpoint 2A established server sessions, organizations, memberships, environments, and a minimal
audit-event store, but deliberately did not authorize general tenant administration. Checkpoint 2B
needs a small permission model and organization-scoped mutation boundary before multiple firms can
be exercised adversarially.

## Decision

Human control-plane authorization is centralized in `packages/auth`. The five approved roles map to
named permissions in one deny-by-default matrix. Owners have every Checkpoint 2B permission. Admins
have the same route capabilities, but role-authority rules prevent them from granting owner or
modifying an owner. Security admins may read organization, member, environment, and administrative
activity state. Operators and viewers may read organization, member, and environment state. Every
role may switch only to an active organization in which that user has an active membership.

Every new organization-owned database service accepts `organizationId` explicitly and includes it
in its SQL predicates. Browser organization IDs are never authority: each request resolves the
server session and revalidates the active user, organization, membership, session, and permission.
Cross-tenant targets fail with a non-enumerating result.

Tenant mutations run in PostgreSQL transactions and lock the organization row with
`SELECT ... FOR UPDATE` before changing state. That row is the common serialization point for owner
mutations. Demoting or deactivating an active owner counts active owners while the row lock is held;
the final active owner cannot be changed. Multiple owners are allowed. Memberships and environments
are disabled/reactivated rather than deleted, and successful state changes write their audit event
inside the same transaction.

Environment keys remain immutable. Display names are mutable and case-insensitively unique within
an organization through a tenant-qualified index. The same key or name may exist in another
organization.

`/app/activity` is a bounded, organization-scoped list of allowlisted human administrative events.
It does not dump metadata or represent agent actions, telemetry, analytics, or execution history.

## Consequences

- Route handlers delegate authorization and tenant mutations rather than comparing roles locally.
- PostgreSQL, not a process-local lock, enforces owner-mutation serialization across application
  instances.
- Organization switching changes only the verified session and uses a fixed internal redirect.
- Development identity lookup remains an explicitly local mechanism; invitations, email delivery,
  SSO, and production identity are deferred.
- The audit store remains an append-oriented foundation, not an immutable or full audit product.

## Alternatives considered

- Per-handler role checks were rejected because they drift and fail closed inconsistently.
- Advisory locks were rejected because the organization row already provides a collision-free,
  inspectable serialization key.
- Hard deletion of memberships or environments was rejected because status transitions preserve a
  safer administrative record.
- A broad control-plane REST API was rejected in favor of the minimal server-rendered form routes
  required by this checkpoint.
