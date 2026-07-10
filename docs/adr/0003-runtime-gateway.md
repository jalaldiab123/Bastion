# ADR 0003: Fastify Runtime Authorization Gateway

- **Status:** Accepted for planning
- **Date:** 2026-07-10

## Context

Agent authorization is latency-sensitive, externally exposed, schema-heavy, and security critical. It should scale and fail independently of dashboard rendering, without becoming an arbitrary tool proxy.

## Decision

Use Fastify for `apps/gateway` as a stateless TypeScript HTTP service. It authenticates agent keys, applies strict byte/depth/schema and operational limits, derives trusted scope, canonicalizes/digests proposals, enforces idempotency, loads policies, invokes the pure engine, persists state/audit transactionally, returns exactly the three decision values, and serves scoped status retrieval.

The gateway never executes customer tools and needs no customer-tool egress. Dependency, validation, and evaluation failures fail closed. Operational errors are not encoded as permission.

## Consequences

Fastify provides a lean plugin/schema-oriented runtime and independent scaling. A second app adds deployment/configuration surface, and careless plugin order or schema differences can weaken controls. Central hooks, shared schemas, route inventories, limits, redaction, and contract/security tests are required.

## Alternatives considered

- **Next.js API routes:** fewer deployables, but couples runtime availability/scaling/release risk to the control plane.
- **Express:** familiar, but Fastify's schema/performance model is preferred.
- **Multiple runtime microservices:** unnecessary operational and transactional complexity.
- **Execution proxy:** rejected because it expands credentials, network reach, tool semantics, and liability beyond MVP.

## Follow-up

Define the public API, canonical request digest, timeout/rate limits, status semantics, and deployment network policy before Milestone 6.
