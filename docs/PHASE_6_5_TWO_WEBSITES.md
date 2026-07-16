# Phase 6.5: Two-Website Product Experience

**Status:** Historical visual checkpoint; implemented and superseded by merged Phase 8.5

This document records the Phase 6.5 scope at the time it was delivered. Later Phase 7 and Phase 8
backend capabilities and the Phase 8.5 presentation refresh supersede its capability and visual
status statements; its security separation and two-website decision remain in force.

## Scope

Phase 6.5 creates exactly two website surfaces while retaining the Fastify gateway as an API-only
service:

| Surface               | Local URL               | Intended production domain | Responsibility                                      |
| --------------------- | ----------------------- | -------------------------- | --------------------------------------------------- |
| Private application   | `http://localhost:3000` | `app.bastion.ai`           | Authenticated, tenant-scoped customer control plane |
| Runtime gateway       | `http://localhost:3001` | To be decided              | Agent-facing API service, not a website             |
| Public marketing site | `http://localhost:3002` | `bastion.ai`               | Static public product and company content           |

No documentation, status, trust, internal-administration, or separate analytics website is added.

## Visual system

`packages/ui` owns visual-only React primitives and shared CSS tokens: the Bastion mark and wordmark,
icons, page headers, status badges, metric cards, empty states, color, spacing, borders, radii,
shadows, focus treatment, and reduced-motion behavior. It has no access to database, authentication,
authorization, tenant, credentials, approvals, audit storage, or gateway behavior.

The system adapts the supplied visual references rather than copying them: the private application
uses a dense deep-navy operational surface with electric-blue ambient depth, while the public site
uses a more dramatic black/navy composition, large asymmetric typography, and restrained violet
accents. Layered interface components replace stock or generated imagery. Text-bearing semantic
states remain distinct from the blue/violet brand treatment, so color never carries status meaning
alone. Layouts support desktop, tablet, and mobile widths, visible keyboard focus, semantic
headings, labelled fields, bounded table overflow, and reduced motion.

## Private application

The private application retains the complete Phase 6 behavior and server security boundaries. The
redesign changes markup and styling around existing tenant-scoped services and mutation routes; it
does not change session validation, RBAC, CSRF protection, credential behavior, policy semantics,
authorization responses, approval APIs, idempotency, or rate limits.

The responsive shell groups navigation into Overview, Operations, Control, and Organization. Items
are hidden for usability when the role lacks permission, but server-side permission checks remain
authoritative. The overview uses existing tenant-qualified reads and labels bounded results honestly.
Decision and approval views retain safe allowlists: no raw attributes, credentials, idempotency keys,
hashes, policy conditions, or arbitrary JSON are rendered.

## Public marketing boundary

`apps/marketing` depends only on Next.js, React, React DOM, and `@bastion/ui`. ESLint restrictions and
a committed filesystem-level test reject imports from all private Bastion packages, `pg`, Drizzle,
or private application source trees. The site reads no customer identifiers or private server
configuration. Its only custom environment value is the public customer-login URL, constrained to
the local or intended production application origin.

At this checkpoint, marketing claims distinguished implemented capabilities from then-upcoming
execution reporting, governed timelines, analytics, and investigation. Those capabilities were
subsequently added in Phases 7 and 8; SDKs, integrations, and export workflows remain future work. The site claims no
certification, compliance, penetration testing, production readiness, or uptime guarantee. The
contact interface is local-only and persists or transmits no lead data.

## Development demo entry

`BASTION_DEMO_MODE` is an explicit, optional flag that defaults to false. Configuration accepts true
only with development authentication in the development runtime. The public site exposes its demo
link only during local development; the link reaches the private login page and never imports a
private service.

The private demo route uses exact-origin form validation and the ordinary verifier-backed session
architecture. The server chooses a fixed seeded identity and fixed organization, validates their
active state in PostgreSQL, and creates a tenant-scoped session. Browser input cannot choose the
identity or organization. Missing flags, production mode, missing seed data, and inactive identity
state all fail closed.

The idempotent development seed creates **Northstar Labs — Demo** with synthetic tenant-owned
environments, role-bearing memberships, agents, verifier-only credential metadata, published and
archived policies, durable decisions, approvals in each lifecycle state, and safe administrative
events. No raw agent credential is created or recoverable, no action is executed, and no real
customer or payment data exists. The private overview derives every metric from this real local
PostgreSQL state. There is no automatic destructive reset.

## Non-goals

- No production backend contract or database schema changes.
- No migration.
- No execution token, permit, execution record, report, or tool invocation.
- At this historical checkpoint, no SDK, telemetry analytics, agent-action history, or Phase 7
  implementation was present.
- No external CRM, email, lead database, deployment, or production domain configuration.
