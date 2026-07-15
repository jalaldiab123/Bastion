# Database foundation

This package contains PostgreSQL/Drizzle connectivity, migration infrastructure, and the Phase 2
human identity, tenant administration, Phase 3 agent credentials, Phase 4 policy/version
persistence, Phase 5 durable authorization, the Phase 6 approval lifecycle, and Phase 7 execution
reports. Phase 8 adds derived governed-history queries, bounded observability, manual incidents, and
environment telemetry controls. It does not contain execution authority, SDK behavior, automatic
incident detection, or a mutable agent-history projection.

The `system_migration_probe` table exists solely to validate generated migrations in Phase 1. Once
applied, its migration must not be edited; future changes require a new reviewed migration.
The initial migration is additive and has no backfill. Removing the probe requires a new reviewed
migration that drops the table; never rewrite the applied migration file.

From the repository root:

```bash
pnpm db:generate  # generate reviewed SQL from src/schema.ts
pnpm db:migrate   # apply committed migrations
pnpm db:seed:development # seed identities and the synthetic demo workspace idempotently
pnpm db:check     # run a safe SELECT 1 connectivity probe
```

Migration `0001` adds users, organizations, memberships, environments, verifier-only sessions, and
minimal administrative audit events. It is additive and has no data backfill. Its foreign keys use
restrictive behavior rather than cascades. Rollback requires a separately reviewed forward migration
and a backup because dropping these tables loses identity/administrative history; never rewrite the
applied SQL.

Migration `0002` adds only a tenant-qualified, case-insensitive unique index for environment display
names. Applying the index can briefly lock the environments table; deployment planning must account
for that once real tenant data exists. The Checkpoint 2B services require an explicit organization
ID for every owned-resource operation and insert successful administrative audit events in the same
transaction as their mutation.

Migration `0003` adds only `agents`, `agent_credentials`, and the constrained `agent_status` enum.
Agents are organization/environment bound through composite foreign keys. Credentials store a
32-byte SHA-256 verifier and safe metadata only; raw tokens are never persisted. All foreign keys
are restrictive, and the migration has no data backfill. A rollback that drops these tables would
destroy agent identity history and therefore requires a separately reviewed forward migration and
backup.

Migration `0004` adds only `policies`, `policy_versions`, and their two status enums. It has no
backfill, uses restrictive tenant-qualified foreign keys, permits one draft per policy, checks the
32-byte content digest, and enforces consistent draft/publication metadata. The active-version
foreign key proves that a selected version belongs to the same tenant and policy. Published
immutability and published-only activation are enforced by transactionally serialized services.

Migration `0005` adds `authorization_requests`, `authorization_decisions`, and
`agent_authorization_rate_limits` plus the authorization effect enum. Requests store trusted tenant,
environment, agent, and credential references; normalized tool/action metadata; and 32-byte hashes.
Raw attributes and idempotency keys are deliberately not stored. Decisions store bounded matched
rule and policy-snapshot evidence with a 32-byte snapshot hash. Composite restrictive foreign keys
prevent cross-tenant reference substitution. Rate-limit buckets are keyed by tenant and credential.
The migration is additive and has no backfill.

Migration `0006` adds `approval_requests`, insert-only `approval_resolutions`, and the separate
`agent_approval_status_rate_limits` polling bucket. Approval requests are tenant/environment/agent
qualified and reference exactly one `approval_required` decision; resolutions use the bounded
membership-role enum and enforce outcome/validity consistency. Foreign keys are restrictive and no
historical Phase 5 decisions are backfilled. The application transaction enforces the reverse
post-deployment invariant that every newly committed approval-required decision has exactly one
approval request.

Migration `0007` adds `executions`, insert-only `execution_results`, and independent durable
execution-write and execution-status rate-limit tables. Composite restrictive foreign keys bind an
execution to one tenant, environment, agent, authorization request/decision, reporting credential,
and the exact approved resolution when approval is required. Unique constraints enforce one
execution per decision and one result per execution. Raw credentials, idempotency keys, request
attributes, and request bodies are absent. The application revalidates eligibility and current
identity under locks; the schema does not make an execution report independent proof of an external
side effect.

Migration `0008` adds manual `incidents`, typed `incident_events`, tenant-qualified
`incident_action_links`, prospective `telemetry_data_controls`, and normalized
`telemetry_data_control_keys`. It also adds the tenant-qualified authorization-request key needed
by incident links and indexes for bounded history/observability filters. Foreign keys are
restrictive; there are no cascades, lifecycle projections, alerts, exports, or retention jobs.
History remains derived from existing lifecycle records in repeatable-read transactions.

The development seed refuses non-loopback databases without an environment-variable bypass and
requires development authentication to be enabled. It creates five synthetic identities and the
Northstar Labs — Demo tenant with environments, memberships, agents, verifier-only credential
metadata, policies, decisions, approval states, four execution lifecycle examples, a linked manual
incident, two environment telemetry-control examples, and safe administrative events. It creates no
raw agent credential and executes no action. Rerunning it updates deterministic synthetic display data
but never reactivates a disabled user. Never run these commands against an unknown or production
database. Local values are synthetic and live in the ignored `.env` copied from `.env.example`.
