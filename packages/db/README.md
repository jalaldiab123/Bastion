# Database foundation

This package contains PostgreSQL/Drizzle connectivity, migration infrastructure, and the Phase 2
human identity and tenant-administration persistence boundary. It does not contain agent, policy,
decision, approval, idempotency, or runtime audit-domain entities.

The `system_migration_probe` table exists solely to validate generated migrations in Phase 1. Once
applied, its migration must not be edited; future changes require a new reviewed migration.
The initial migration is additive and has no backfill. Removing the probe requires a new reviewed
migration that drops the table; never rewrite the applied migration file.

From the repository root:

```bash
pnpm db:generate  # generate reviewed SQL from src/schema.ts
pnpm db:migrate   # apply committed migrations
pnpm db:seed:development # seed five synthetic local identities idempotently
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

The development seed refuses non-loopback databases unless explicitly running in CI and requires
development authentication to be enabled. Rerunning it updates synthetic display data but never
reactivates a disabled user. Never run these commands against an unknown or production database.
Local values are synthetic and live in the ignored `.env` copied from `.env.example`.
