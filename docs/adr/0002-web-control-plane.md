# ADR 0002: Next.js and React for the Web Control Plane

- **Status:** Accepted for planning
- **Date:** 2026-07-10

## Context

Human administrators and reviewers need organization, agent, key, policy, approval, and audit workflows. The UI needs productive server rendering/routing and a mature component ecosystem, but the browser must not be a security boundary.

## Decision

Use Next.js with React for `apps/web`. Server-side routes/actions call application services that enforce verified identity, trusted organization context, centralized permissions, validation, transactions, and audit. Client state, route visibility, and disabled buttons are presentation only. Prefer server-rendered data access where it reduces exposed APIs, while applying the same authorization regardless of entry point.

Keep shared visual primitives in `packages/ui`, domain/wire schemas in `packages/shared`, and authorization in `packages/auth`. Choose the human IdP/session approach before Milestone 3.

## Consequences

The choice accelerates accessible administrative workflows and keeps one language across the repository. It adds framework/server-client boundary complexity, CSRF/session/caching hazards, and risk of secrets entering client bundles. Strict server-only modules, output caching rules, CSP/security headers, dependency review, and end-to-end permission tests are required.

## Alternatives considered

- **Separate SPA plus API:** explicit separation but extra surface/deployment complexity for the MVP.
- **Fastify serving all UI/API:** smaller framework set but less productive for planned dashboard workflows.
- **Other React metaframeworks:** viable; Next.js matches the preferred architecture and team assumption.

## Follow-up

Record IdP/session and caching choices separately. Never import verifier peppers, database credentials, or server authorization implementation into client code.
