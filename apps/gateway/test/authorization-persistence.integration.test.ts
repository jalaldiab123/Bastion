import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { issueAgentCredentialToken } from '@bastion/auth';
import { parseDatabaseConfig, type GatewayConfig } from '@bastion/config';
import {
  assertLocalDatabaseUrl,
  authorizeAgentAction,
  createDatabase,
  type DatabaseRuntime,
} from '@bastion/db';
import { createLogger } from '@bastion/observability';

import { buildServer } from '../src/app.js';

const config: GatewayConfig = Object.freeze({
  approvalPendingTtlSeconds: 3_600,
  approvalStatusRateLimitRequests: 120,
  approvalStatusRateLimitWindowSeconds: 60,
  authorizationRateLimitRequests: 100,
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
});

describe.sequential('authorization gateway PostgreSQL failure boundary', () => {
  let database: DatabaseRuntime;
  const userId = randomUUID();
  const organizationId = randomUUID();
  const environmentId = randomUUID();
  const agentId = randomUUID();
  const issued = issueAgentCredentialToken();
  const policyIds: string[] = [];

  beforeAll(async () => {
    const databaseConfig = parseDatabaseConfig(process.env);
    assertLocalDatabaseUrl(databaseConfig.databaseUrl, 'Gateway authorization persistence test');
    database = createDatabase(databaseConfig);
    const now = new Date();
    await database.pool.query(
      `insert into users
         (created_at, display_name, id, identity_provider, identity_subject, normalized_email, status, updated_at)
       values ($1, $2, $3, 'development', $4, $5, 'active', $1)`,
      [now, 'Gateway overflow reviewer', userId, userId, `${userId}@example.test`],
    );
    await database.pool.query(
      `insert into organizations
         (created_at, created_by_user_id, id, name, slug, status, updated_at)
       values ($1, $2, $3, $4, $5, 'active', $1)`,
      [now, userId, organizationId, 'Gateway overflow tenant', `gateway-overflow-${randomUUID()}`],
    );
    await database.pool.query(
      `insert into environments
         (created_at, created_by_user_id, id, key, name, organization_id, status, type, updated_at)
       values ($1, $2, $3, 'sandbox', 'Sandbox', $4, 'active', 'sandbox', $1)`,
      [now, userId, environmentId, organizationId],
    );
    await database.pool.query(
      `insert into agents
         (created_at, created_by_user_id, description, disabled_at, display_name, environment_id, id, key, organization_id, status, updated_at)
       values ($1, $2, null, null, $3, $4, $5, 'gateway-overflow-agent', $6, 'active', $1)`,
      [now, userId, 'Gateway overflow agent', environmentId, agentId, organizationId],
    );
    await database.pool.query(
      `insert into agent_credentials
         (agent_id, created_at, created_by_user_id, expires_at, id, label, last_used_at, organization_id, public_prefix, revoked_at, revoked_by_user_id, verifier, verifier_version)
       values ($1, $2, $3, null, $4, $5, null, $6, $7, null, null, $8, 1)`,
      [
        agentId,
        now,
        userId,
        issued.credentialId,
        'Gateway overflow credential',
        organizationId,
        issued.publicPrefix,
        issued.verifier,
      ],
    );
    const document = { rules: [], schemaVersion: 1 };
    const documentHash = createHash('sha256').update(JSON.stringify(document)).digest();
    for (let index = 0; index < 33; index += 1) {
      const policyId = randomUUID();
      const versionId = randomUUID();
      policyIds.push(policyId);
      await database.pool.query(
        `insert into policies
           (active_version_id, created_at, created_by_user_id, description, display_name, environment_id, id, key, organization_id, status, updated_at)
         values (null, $1, $2, null, $3, $4, $5, $6, $7, 'active', $1)`,
        [
          now,
          userId,
          `Gateway overflow ${String(index).padStart(2, '0')}`,
          environmentId,
          policyId,
          `gateway-overflow-${String(index).padStart(2, '0')}`,
          organizationId,
        ],
      );
      await database.pool.query(
        `insert into policy_versions
           (created_at, created_by_user_id, document, document_hash, draft_revision, id, organization_id, policy_id, published_at, published_by_user_id, status, updated_at, version_number)
         values ($1, $2, $3::jsonb, $4, 1, $5, $6, $7, $1, $2, 'published', $1, 1)`,
        [now, userId, JSON.stringify(document), documentHash, versionId, organizationId, policyId],
      );
      await database.pool.query(
        'update policies set active_version_id = $1 where organization_id = $2 and id = $3',
        [versionId, organizationId, policyId],
      );
    }
  });

  afterAll(async () => {
    await database.pool.query('delete from authorization_decisions where organization_id = $1', [
      organizationId,
    ]);
    await database.pool.query('delete from authorization_requests where organization_id = $1', [
      organizationId,
    ]);
    await database.pool.query(
      'delete from agent_authorization_rate_limits where organization_id = $1',
      [organizationId],
    );
    await database.pool.query(
      'update policies set active_version_id = null where organization_id = $1',
      [organizationId],
    );
    await database.pool.query('delete from policy_versions where organization_id = $1', [
      organizationId,
    ]);
    await database.pool.query('delete from policies where organization_id = $1', [organizationId]);
    await database.pool.query('delete from agent_credentials where organization_id = $1', [
      organizationId,
    ]);
    await database.pool.query('delete from agents where organization_id = $1', [organizationId]);
    await database.pool.query('delete from environments where organization_id = $1', [
      organizationId,
    ]);
    await database.pool.query('delete from organizations where id = $1', [organizationId]);
    await database.pool.query('delete from users where id = $1', [userId]);
    await database.close();
  });

  it('returns sanitized 503 and rolls back an incomplete policy snapshot', async () => {
    const server = buildServer({
      authenticateAgent: async () => ({ authenticated: false, reason: 'invalid_credential' }),
      authorizeAgent: ({ body, idempotencyKey, rawToken }) =>
        authorizeAgentAction(database, rawToken, idempotencyKey, body, {
          maximumRequests: 100,
          windowSeconds: 60,
        }),
      checkDatabase: database.check,
      config,
      getApprovalStatus: async () => ({ status: 'not_found' }),
      logger: createLogger({
        environment: 'test',
        level: 'silent',
        service: 'gateway-overflow-test',
      }),
    });
    const key = 'gateway-policy-overflow-key';
    const response = await server.inject({
      headers: {
        authorization: `Bearer ${issued.rawToken}`,
        'content-type': 'application/json',
        'idempotency-key': key,
      },
      method: 'POST',
      payload: Buffer.from('{"schemaVersion":1,"tool":"invoice_payment","action":"create"}'),
      url: '/v1/authorize',
    });
    expect(response.statusCode).toBe(503);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({ error: 'service_unavailable', schemaVersion: 1 });
    expect(response.body).not.toContain('policy');
    const failed = await database.pool.query<{ decisions: number; requests: number }>(
      `select
         (select count(*)::int from authorization_requests where organization_id = $1) as requests,
         (select count(*)::int from authorization_decisions where organization_id = $1) as decisions`,
      [organizationId],
    );
    expect(failed.rows[0]).toEqual({ decisions: 0, requests: 0 });

    await database.pool.query(
      'update policies set status = $1 where organization_id = $2 and id = $3',
      ['archived', organizationId, policyIds[0]],
    );
    const retry = await server.inject({
      headers: {
        authorization: `Bearer ${issued.rawToken}`,
        'content-type': 'application/json',
        'idempotency-key': key,
      },
      method: 'POST',
      payload: Buffer.from('{"schemaVersion":1,"tool":"invoice_payment","action":"create"}'),
      url: '/v1/authorize',
    });
    expect(retry.statusCode).toBe(200);
    expect(retry.json()).toMatchObject({ effect: 'deny', idempotentReplay: false });
    await server.close();
  });
});
