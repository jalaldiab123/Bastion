import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseDatabaseConfig } from '@bastion/config';
import { createDatabase, type DatabaseRuntime } from '@bastion/db';
import { createLogger } from '@bastion/observability';

import { buildServer } from '../src/app.js';

describe('gateway PostgreSQL readiness integration', () => {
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
    const server = buildServer({
      checkDatabase: database.check,
      config: Object.freeze({
        environment: 'test',
        host: '127.0.0.1',
        logLevel: 'silent',
        port: 3001,
      }),
      logger: createLogger({ environment: 'test', level: 'silent', service: 'gateway-test' }),
    });

    const response = await server.inject({ method: 'GET', url: '/health/ready' });
    expect(response.statusCode).toBe(200);
    expect(response.json().dependencies).toEqual({ postgres: 'up' });
    await server.close();
  });
});
