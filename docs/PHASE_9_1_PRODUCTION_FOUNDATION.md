# Phase 9.1: Production infrastructure and operational foundation

**Status:** Committed and merged through PR #13; not deployed

Phase 9.1 makes the repository deployable and operable without changing Bastion's product
contracts. It does not make Bastion production-ready, create external infrastructure, or provide
production human authentication.

## Phase 9 program

1. **Phase 9.1:** production infrastructure and operational foundation.
2. **Phase 9.2:** production human authentication, account recovery, invitations, MFA foundation,
   and enterprise identity preparation.
3. **Phase 9.3:** Python SDK, TypeScript SDK, integration examples, and developer tooling.
4. **Phase 9.4:** retention, deletion, exports, backups, monitoring, operational security, and
   capacity validation.
5. **Phase 9.5:** customer onboarding, pilot documentation, support operations, final security
   review, and the pilot-readiness gate.

Phase 9.1 is the merged deployment foundation. Phase 9.2 builds production human authentication on
top of it without changing these runtime boundaries.

## Deployment contract

```text
Internet
  -> DNS and managed TLS edge
     -> bastion.ai     -> marketing container (public content only)
     -> app.bastion.ai -> web container -> private PostgreSQL
     -> api.bastion.ai -> gateway container -> private PostgreSQL

One-off migration job -> private PostgreSQL
```

The edge must preserve the original public `Host` value. The gateway accepts forwarded identity
only from explicitly configured proxy CIDRs and has no browser CORS policy. PostgreSQL is never
public. A secret manager injects runtime and migration credentials separately.

The repository provides four OCI targets in one reviewed multi-stage Dockerfile: `marketing`,
`web`, `gateway`, and `migration`. They use the exact Node 24.17.0 Debian slim digest and a numeric
non-root runtime user. Website images use Next.js standalone output; the gateway and migration job
contain production workspace deployments. Ordinary service startup never applies migrations.

## Fail-closed production configuration

Production requires a named `BASTION_DEPLOYMENT_ENVIRONMENT`, three distinct HTTPS public origins,
explicit trusted-proxy and no-browser-CORS declarations, authenticated database URLs, verified
database TLS with a CA file, bounded database pools/timeouts, and bounded request/shutdown
timeouts. It rejects development authentication, demo mode, localhost/IP origins, debug/trace
logging, ambiguous proxy configuration, and migration credentials in runtime configuration.

ADR 0009's opaque session design is unchanged. Bastion does not add an unused session signing
secret: session tokens retain at least 256 bits of entropy, only their verifier is stored, and the
production cookie contract remains `Secure`, `HttpOnly`, `SameSite=Lax`, and `Path=/`. Selecting
human identity implementation arrived in Phase 9.2; enterprise IdP integration remains deferred.

## Lifecycle and health

The gateway marks itself unavailable before shutdown, rejects new non-health work, lets Fastify
drain bounded in-flight work, closes the database pool, and applies a hard shutdown deadline. The
private Next.js process registers startup instrumentation that marks readiness unavailable and
closes its shared pool during termination; the Next.js server remains responsible for terminating
its own HTTP listener.

All three services expose minimal liveness/readiness responses with `Cache-Control: no-store`.
Private-service readiness includes PostgreSQL. Responses reveal no version, deployment name,
database identifier, migration state, or topology.

## Local production simulation

`pnpm production:simulate` creates an isolated Compose project, disposable network/database volume,
and temporary synthetic TLS material outside the repository. It bootstraps distinct database
roles, runs the migration job once, keeps development authentication/demo mode disabled, seeds only
synthetic data into the isolated database for an authenticated gateway probe, tests outage and
recovery, and removes only its own resources. It never attaches to `bastion_postgres_data`.

This harness validates a provider-neutral contract; Docker Compose is not the selected production
orchestrator.

## Supply-chain and privacy baseline

GitHub Actions use full commit SHA references with version comments. CI checks frozen dependencies,
migration drift, repository secret/artifact boundaries, the full test/build suite, all container
targets, numeric non-root users, and runtime-content exclusions. Structured production request
logs contain only bounded operational fields and recursively redact credential, database,
telemetry, approval, incident, header, cookie, body, and idempotency material.

## External owner decisions

No external resource was created. Before any public deployment, owners must select and approve:

- hosting provider, account structure, region, and data-residency boundary;
- DNS/domain ownership, edge/TLS service, and exact trusted proxy CIDRs;
- container registry, secret manager, and deployment-approval process;
- managed PostgreSQL tier, private networking, CA distribution, and instance sizing;
- cost limits, production log destination and access policy;
- later Phase 9.4 RPO/RTO, backup/restore, retention, export, monitoring, and alert policy.

Bastion remains pre-pilot. It governs and records activity routed or reported through its layer;
agent execution reports remain authenticated assertions, not independent proof.
