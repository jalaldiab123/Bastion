# ADR 0019: Production deployment and runtime boundaries

**Status:** Accepted

## Context

Bastion has three deployable services and one database migration concern. Production foundations
must not merge public and private trust boundaries, grant schema ownership to runtime services, or
turn local Compose into an implicit production-orchestrator decision.

## Decision

Build separate OCI targets for marketing, web, gateway, and one-off migration work from one pinned
multi-stage Dockerfile. Run containers as a numeric non-root user. Use Next.js standalone output for
the two websites and production workspace deployment output for Fastify and migration code.

Externally route exactly three services: `bastion.ai`, `app.bastion.ai`, and `api.bastion.ai`.
Terminate TLS at a reviewed edge that preserves the public Host header. Configure proxy trust only
for explicit CIDRs. Keep gateway browser CORS disabled and PostgreSQL private.

Use distinct migration and runtime database credentials. Runtime processes never migrate at
startup. The migration job alone consumes `MIGRATION_DATABASE_URL`; runtime services consume only
`DATABASE_URL`. SQL role templates establish owner/migrator, DML runtime, and optional read-only
groups without passwords or automatic remote administration.

Use Compose only for an isolated local production simulation. The future hosting provider remains
an explicit owner decision.

## Consequences

- Images and service identities can be built and reviewed independently.
- Migrations are deliberate, ordered deployment steps and cannot be triggered by service restart.
- Correct proxy CIDRs, managed TLS, secret injection, private networking, and PostgreSQL CA
  distribution are deployment prerequisites.
- Phase 9.1 creates repository deployment foundations, not a public deployment or production human
  login.
- Provider selection, backups, monitoring, capacity evidence, identity, and pilot operations remain
  later Phase 9 decisions.

## Rejected alternatives

- One container/process for all surfaces: mixes public/private failure and trust boundaries.
- Runtime migration on startup: gives ordinary services excessive DDL authority and creates races.
- Floating base images: weakens reproducibility and provenance review.
- Kubernetes/provider-specific infrastructure now: selects operational complexity without owner
  decisions or deployment evidence.
- PostgreSQL RLS redesign: out of scope and not required for this deployment-boundary decision.
