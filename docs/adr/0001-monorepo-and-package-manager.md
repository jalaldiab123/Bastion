# ADR 0001: TypeScript Monorepo with pnpm and Turborepo

- **Status:** Accepted for planning
- **Date:** 2026-07-10

## Context

The MVP needs a web control plane, runtime gateway, demo agent, and cohesive packages for security-critical types, policy, authentication, audit, and data access. A small team benefits from atomic changes and shared validation while still needing explicit boundaries.

## Decision

Use a strict TypeScript monorepo with pnpm workspaces and Turborepo. Pin supported Node and pnpm versions, commit the lockfile, centralize strict compiler/lint/test defaults, and expose explicit package APIs. Use the planned `apps/` and `packages/` structure. Deployable apps remain independently buildable.

Turborepo coordinates tasks/caching; it must not conceal undeclared inputs or make security checks optional. Workspace dependency direction and runtime-vs-control-plane boundaries will be checked in CI.

## Consequences

Benefits include atomic schema/API updates, one toolchain, shared types, easier refactoring, and fewer premature services. Risks include broad repository access, accidental cross-layer imports, longer CI, and a compromised dependency affecting multiple apps. Package ownership/review and import rules mitigate but do not remove those risks.

## Alternatives considered

- **npm/Yarn workspaces:** workable, but pnpm's strict linking and efficient store are preferred; this is operational preference, not a security guarantee.
- **Separate repositories:** stronger administrative isolation but costly coordination/version drift for an early small team.
- **Nx:** capable but additional framework surface is unnecessary initially.
- **Single unstructured application:** simplest briefly, but blurs pure evaluator and plane boundaries.

## Follow-up

Milestone 2 will add manifests/configuration and validate build/task boundaries. This ADR does not authorize product implementation in Phase 0.
