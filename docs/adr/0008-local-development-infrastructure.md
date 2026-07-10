# ADR 0008: Docker Compose for Minimal Local Infrastructure

- **Status:** Accepted for planning
- **Date:** 2026-07-10

## Context

Developers and CI need reproducible PostgreSQL-backed integration tests without adopting production orchestration or unnecessary services. Phase 0 must not install dependencies or create infrastructure implementation.

## Decision

In Milestone 2, use Docker Compose to run only PostgreSQL and any genuinely required local supporting service. Run web/gateway through workspace scripts initially for fast iteration. Use synthetic seed/test data, a non-secret committed environment template, health checks, pinned image versions/digests where practical, isolated volumes/networks, and documented reset/backup behavior.

Do not include Redis/BullMQ until an accepted asynchronous requirement exists. Do not include Kafka, Kubernetes, real payment infrastructure, production credentials, or customer tool connectivity. Docker Compose is local/test tooling, not the production deployment design.

## Consequences

Local onboarding and integration testing are simpler and closer to PostgreSQL behavior than in-memory substitutes. Docker availability/resource differences can affect contributors, local defaults may be copied unsafely, and pinned images need maintenance. CI must run database tests reproducibly and configuration must reject unsafe production reuse.

## Alternatives considered

- **Host-installed PostgreSQL:** less container overhead but inconsistent setup/versioning.
- **SQLite/in-memory database:** faster but poor fidelity for PostgreSQL constraints, transactions, and concurrency.
- **Kubernetes locally:** excessive complexity and explicitly out of scope.
- **Cloud development database:** network/credential/data-lifecycle burden and weaker offline reproducibility.

## Follow-up

Milestone 2 will create and validate Compose configuration. Document ports, volumes, synthetic credentials, health, teardown, and version update process; never claim it is production hardening.
