import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseDatabaseConfig } from '@bastion/config';
import { createDatabase, type DatabaseRuntime } from '@bastion/db';

import { createWebReadinessResponse } from '../src/server/health.js';

describe('web PostgreSQL readiness integration', () => {
  let database: DatabaseRuntime;

  beforeAll(() => {
    const config = parseDatabaseConfig(process.env);
    const host = new URL(config.databaseUrl).hostname;
    if (
      !new Set(['127.0.0.1', '::1', 'localhost']).has(host) &&
      process.env.BASTION_CI !== 'true'
    ) {
      throw new Error('Integration tests require a loopback database unless BASTION_CI=true');
    }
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
