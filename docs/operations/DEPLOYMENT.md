# Deployment runbook

Bastion is pre-pilot. This runbook defines a provider-neutral deployment sequence; it does not
authorize or perform a public deployment.

## Preconditions

- Approved provider, account, region, DNS, TLS edge, registry, secret manager, and proxy CIDRs.
- Private managed PostgreSQL with a reviewed CA and separate administrator, migrator, and runtime
  credentials.
- Immutable reviewed image references for `marketing`, `web`, `gateway`, and `migration`.
- An approved change window, rollback image references, and a database backup/recovery decision.
- Phase 9.2 password authentication prerequisites are configured, an initial owner bootstrap is
  approved, and authenticated TLS SMTP delivery is verified.

## Sequence

1. Build, scan, and publish all four targets from one reviewed commit.
2. Inject `MIGRATION_DATABASE_URL` only into the one-off migration job and apply committed
   migrations once. A failure stops deployment; do not start new application images.
3. Deploy gateway and web with `DATABASE_URL` for the runtime role, verified TLS, explicit origins,
   proxy CIDRs, timeouts, password authentication enabled, and demo/development authentication
   disabled.
4. Deploy marketing with public-only configuration.
5. Route synthetic traffic only after liveness and readiness succeed. Preserve the external Host
   header and never expose PostgreSQL.
6. Roll instances gradually, remove readiness before termination, and retain the previous image
   references until the verification window closes.
7. Verify public marketing, protected private routes, authenticated synthetic gateway behavior,
   sanitized health responses, and redacted logs.

The gateway needs no customer-tool egress. Restrict service egress to explicitly required package,
identity, telemetry, and PostgreSQL destinations as those dependencies are selected.
