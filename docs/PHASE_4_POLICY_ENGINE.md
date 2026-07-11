# Phase 4: Policy Engine, Versioning, Publishing, and Simulation

## Scope

Phase 4 implements the pure deterministic engine, organization/environment-scoped policies, versioned drafts and publications, activation/archive lifecycle, administrative audit events, RBAC, and a human control-plane simulator. It is not an authorization gateway and does not produce durable runtime decisions or approvals.

## Lifecycle

1. An authorized owner, admin, or security administrator creates a policy in an active environment. The same transaction creates draft version 1.
2. Draft saves require the caller's current revision. A stale revision is rejected without a write or success audit event.
3. Publishing revalidates the stored digest and document, marks the version published, and selects it as active atomically.
4. A new draft copies the active published document. Published versions cannot be edited.
5. A prior published version may be activated. A policy may be archived/reactivated without deleting its versions.

Every mutation locks the organization row through centralized tenant authorization, then environment, policy, and version in stable order. Policy, version, environment, and organization IDs are included in tenant-qualified SQL predicates and foreign keys.

## Permissions

- owner/admin/security_admin: view, create/update policies, manage drafts/versions/status, simulate;
- operator: view policies/versions and simulate;
- viewer: view policies/versions only;
- unknown/inactive roles and stale sessions fail closed.

The UI uses the same matrix for usability, while services enforce permissions from fresh database state.

## Endpoints and pages

Pages: `/app/policies`, `/app/policies/[policyId]`, version history, and `/app/policies/simulator`. Mutations are narrow form POST routes under `/api/control-plane`; they use exact-origin checks, streamed body limits, single-value parsing, Zod validation, safe redirects, and transactional audit writes. Simulator output is `no-store` JSON and contains only bounded evidence.

## Explicitly deferred

Phase 5 authorization endpoints, request/decision/idempotency tables, approval workflows, agent action audit history, SDK behavior, execution, tool/model proxies, and the invoice demo are absent.
