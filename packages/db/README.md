# Database foundation

This package contains PostgreSQL/Drizzle connectivity and migration infrastructure only. It does
not contain Bastion domain entities.

The `system_migration_probe` table exists solely to validate generated migrations in Phase 1. Once
applied, its migration must not be edited; future changes require a new reviewed migration.
The initial migration is additive and has no backfill. Removing the probe requires a new reviewed
migration that drops the table; never rewrite the applied migration file.

From the repository root:

```bash
pnpm db:generate  # generate reviewed SQL from src/schema.ts
pnpm db:migrate   # apply committed migrations
pnpm db:check     # run a safe SELECT 1 connectivity probe
```

Never run these commands against an unknown or production database. Phase 1 local values are
synthetic and live in the ignored `.env` file copied from `.env.example`.
