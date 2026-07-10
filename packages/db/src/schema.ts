import { integer, pgTable, timestamp } from 'drizzle-orm/pg-core';

/** Infrastructure-only table used to validate the migration pipeline. */
export const systemMigrationProbe = pgTable('system_migration_probe', {
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
});
