import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseDatabaseConfig } from '@bastion/config';
import { assertLocalDatabaseUrl, createDatabase, type DatabaseRuntime } from '@bastion/db';

import { createWebReadinessResponse } from '../src/server/health.js';

describe('web PostgreSQL readiness integration', () => {
  let database: DatabaseRuntime;

  beforeAll(() => {
    const config = parseDatabaseConfig(process.env);
    assertLocalDatabaseUrl(config.databaseUrl, 'Integration tests');
    database = createDatabase(config);
  });

  afterAll(async () => database.close());

  it('reports ready using a real PostgreSQL connection', async () => {
    await expect(createWebReadinessResponse(database.check)).resolves.toMatchObject({
      dependencies: { postgres: 'up' },
      status: 'ready',
    });
  });
});
