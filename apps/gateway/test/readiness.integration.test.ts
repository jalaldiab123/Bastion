import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseDatabaseConfig } from '@bastion/config';
import { assertLocalDatabaseUrl, createDatabase, type DatabaseRuntime } from '@bastion/db';
import { createLogger } from '@bastion/observability';

import { buildServer } from '../src/app.js';

describe('gateway PostgreSQL readiness integration', () => {
  let database: DatabaseRuntime;

  beforeAll(() => {
    const config = parseDatabaseConfig(process.env);
    assertLocalDatabaseUrl(config.databaseUrl, 'Integration tests');
    database = createDatabase(config);
  });

  afterAll(async () => database.close());

  it('reports ready using a real PostgreSQL connection', async () => {
    const server = buildServer({
      authenticateAgent: async () => ({ authenticated: false, reason: 'invalid_credential' }),
      authorizeAgent: async () => ({ status: 'unauthenticated' }),
      checkDatabase: database.check,
      config: Object.freeze({
        approvalPendingTtlSeconds: 3_600,
        approvalStatusRateLimitRequests: 120,
        approvalStatusRateLimitWindowSeconds: 60,
        authorizationRateLimitRequests: 60,
        authorizationRateLimitWindowSeconds: 60,
        deploymentEnvironment: 'test',
        executionStartTtlSeconds: 900,
        executionStatusRateLimitRequests: 120,
        executionStatusRateLimitWindowSeconds: 60,
        executionWriteRateLimitRequests: 60,
        executionWriteRateLimitWindowSeconds: 60,
        environment: 'test',
        host: '127.0.0.1',
        logLevel: 'silent',
        port: 3001,
        requestTimeoutMs: 10_000,
        shutdownGracePeriodMs: 15_000,
        trustedProxyCidrs: Object.freeze([]),
      }),
      getApprovalStatus: async () => ({ status: 'not_found' }),
      logger: createLogger({ environment: 'test', level: 'silent', service: 'gateway-test' }),
    });

    const response = await server.inject({ method: 'GET', url: '/health/ready' });
    expect(response.statusCode).toBe(200);
    expect(response.json().dependencies).toEqual({ postgres: 'up' });
    await server.close();
  });
});
