# Phase 2 Checkpoint 2B: Tenant administration and RBAC

Checkpoint 2B completes the bounded Phase 2 human tenant-control foundation. It does not add agent
authentication, agent keys, policies, decisions, approvals, execution events, telemetry, SDK
behavior, invitations, email delivery, SSO, or external identity providers.

## Implemented boundary

- Active organization switching among the signed-in user's active memberships.
- Central role-to-permission mapping and role-authority checks in `packages/auth`.
- Organization-scoped member listing, addition of existing development users, role changes, and
  membership disable/reactivation.
- Organization-scoped environment listing, creation, display-name updates, and
  disable/reactivation. Stable environment keys do not change.
- PostgreSQL organization-row locking for every tenant mutation and final-owner protection.
- A minimal `/app/activity` view containing only allowlisted human administrative events.
- Server-rendered organization, member, environment, and activity pages backed by authenticated
  form routes.
- Two-tenant, stale-state, privilege-escalation, uniqueness, audit, and concurrent-owner PostgreSQL
  tests.

## Permission matrix

| Capability                   | Owner | Admin | Security admin | Operator | Viewer |
| ---------------------------- | :---: | :---: | :------------: | :------: | :----: |
| Switch organization          |  yes  |  yes  |      yes       |   yes    |  yes   |
| View organization            |  yes  |  yes  |      yes       |   yes    |  yes   |
| Update organization          |  yes  |  yes  |       no       |    no    |   no   |
| View members                 |  yes  |  yes  |      yes       |   yes    |  yes   |
| Add/change/disable members   |  yes  |  yes  |       no       |    no    |   no   |
| View environments            |  yes  |  yes  |      yes       |   yes    |  yes   |
| Administer environments      |  yes  |  yes  |       no       |    no    |   no   |
| View administrative activity |  yes  |  yes  |      yes       |    no    |   no   |

The capability table is only the first authorization layer. Role authority additionally prevents
an actor from granting a role above their own or modifying a higher-privileged member. Thus an admin
cannot create, demote, disable, or reactivate an owner.

## Security behavior

Mutation handlers require an authenticated server session, exact configured origin, exact supported
content type, streamed 64 KiB body limit, single-valued fields, Zod validation, and a fixed internal
redirect. Database services recheck live state inside their transaction. Tenant-owned methods
require an explicit organization ID, and organization predicates are present in all owned-resource
queries. Successful audit rows are inserted in the same transaction as their state change.

An active organization may have multiple owners but must retain at least one active owner. Every
tenant mutation locks the organization row. Owner demotion/deactivation is evaluated while that lock
is held, so concurrent attempts cannot both remove the final owners.

Administrative activity is newest-first, fixed at 25 items per page, and limited to pages 1–100.
It renders safe labels and selected allowlisted details only; it does not expose raw metadata,
session identifiers, cookies, headers, bodies, tokens, database details, or failed-login emails.
