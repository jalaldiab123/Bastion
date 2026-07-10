# Bastion

Bastion is the internal codename for a planned B2B authorization, human-approval, monitoring, and audit platform for enterprise AI agents. Before an agent performs a sensitive tool action, it asks Bastion for a decision. Bastion returns exactly one of `allow`, `deny`, or `approval_required`.

This repository currently contains **Phase 0 planning artifacts only**. It does not contain a working service, does not execute customer tools, and must never connect the invoice-payment demonstration to a real bank or payment processor. Nothing here should be represented as secure, compliant, certified, immutable, or production-ready.

## MVP intent

The first MVP will let an organization register an agent, issue a one-time-visible API key, define deterministic policies, authorize proposed actions, route selected requests to an authorized human, poll for the exact request's final decision, and inspect the complete audit timeline.

The platform is an authorization control point, not a tool-execution proxy. An external agent remains responsible for acting on a final `allow` and for preventing duplicate execution in its own system.

## Planned repository

```text
apps/
  web/          # Next.js control plane
  gateway/      # Fastify runtime authorization API
  demo-agent/   # simulated invoice-payment agent
packages/
  db/ policy-engine/ sdk-typescript/ shared/ auth/
  audit/ observability/ config/ ui/
docs/adr/
infra/
.github/workflows/
```

The planned stack is pnpm workspaces, Turborepo, strict TypeScript, Next.js/React, Fastify, PostgreSQL, Drizzle, Zod, Vitest, Playwright, Pino, OpenTelemetry-compatible tracing, Docker Compose, and GitHub Actions. Redis/BullMQ will be added only if a measured asynchronous requirement warrants them.

## Documentation map

- [Product specification](docs/PRODUCT_SPEC.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Threat model](docs/THREAT_MODEL.md)
- [Policy language](docs/POLICY_LANGUAGE.md)
- [Milestones](docs/MILESTONES.md)
- [Architecture decisions](docs/adr/)
- [Instructions for coding agents](AGENTS.md)

## Security invariants

- Deny by default and fail closed.
- Scope every tenant-owned operation by organization; identifiers alone confer no access.
- Enforce centralized RBAC on the server; the browser is not a security boundary.
- Store only strong, salted/peppered API-key verifiers; show a raw key once and redact it everywhere else.
- Apply precedence `deny` > `require_approval` > `allow` > default deny.
- Bind approvals to an immutable canonical request and prevent reuse after completion or expiry.
- Keep secrets and authorization material out of logs, traces, errors, and audit metadata.
- Make policy evaluation pure and deterministic; never execute customer-provided code.
- Make retries idempotent without implying exactly-once external tool execution.
- Emit structured audit events for authorization, policy, approval, and administrative activity.

## Current status and next step

Phase 0 documents and empty planned directories are the only intended deliverables. The recommended next task is Phase 1 / Milestone 2: scaffold and validate the monorepo and local PostgreSQL infrastructure, without implementing product features. See [MILESTONES.md](docs/MILESTONES.md).
