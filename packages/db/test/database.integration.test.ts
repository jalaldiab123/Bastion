import { parseDatabaseConfig } from '@bastion/config';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { assertLocalDatabaseUrl, createDatabase, type DatabaseRuntime } from '../src/index.js';

describe('PostgreSQL integration', () => {
  let database: DatabaseRuntime;

  beforeAll(() => {
    const config = parseDatabaseConfig(process.env);
    assertLocalDatabaseUrl(config.databaseUrl, 'Integration tests');
    database = createDatabase(config);
  });

  afterAll(async () => {
    await database.close();
  });

  it('connects to PostgreSQL', async () => {
    await expect(database.check()).resolves.toBeUndefined();
  });

  it('finds the technical migration probe table', async () => {
    const result = await database.db.execute<{ table_name: string | null }>(
      sql`select to_regclass('public.system_migration_probe')::text as table_name`,
    );
    expect(result.rows[0]?.table_name).toBe('system_migration_probe');
  });
});
