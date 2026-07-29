import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { issueAgentCredentialToken } from '@bastion/auth';
import { parseDatabaseConfig, type GatewayConfig } from '@bastion/config';
import {
  assertLocalDatabaseUrl,
  authenticateAgentCredential,
  authorizeAgentAction,
  createDatabase,
  getAgentApprovalStatus,
  getAgentExecutionStatus,
  reportAgentExecutionResult,
  startAgentExecution,
  type DatabaseRuntime,
} from '@bastion/db';
import { createLogger } from '@bastion/observability';
import { BastionClient } from '../../../packages/sdk-typescript/src/index.js';
import { AuthenticationError, ConflictError } from '../../../packages/sdk-typescript/src/index.js';
import { agentIdentityResponseSchema } from '../../../packages/sdk-typescript/src/schemas.js';
import { hashPolicyDocument } from '../../../packages/policy-engine/src/index.js';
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

describe.sequential('Phase 9.3 SDK clients against Fastify and PostgreSQL', () => {
  let database: DatabaseRuntime;
  let gatewayUrl: string;
  const userId = randomUUID();
  const organizationId = randomUUID();
  const environmentId = randomUUID();
  const agentId = randomUUID();
  const policyId = randomUUID();
  const versionId = randomUUID();
  const issued = issueAgentCredentialToken();
  let server: ReturnType<typeof buildServer>;

  beforeAll(async () => {
    const databaseConfig = parseDatabaseConfig(process.env);
    assertLocalDatabaseUrl(databaseConfig.databaseUrl, 'SDK client integration test');
    database = createDatabase(databaseConfig);
    const now = new Date();
    await database.pool.query(
      `insert into users
       (created_at, display_name, id, identity_provider, identity_subject, normalized_email, status, updated_at)
       values ($1, 'SDK integration owner', $2, 'development', $3, $4, 'active', $1)`,
      [now, userId, userId, `${userId}@example.test`],
    );
    await database.pool.query(
      `insert into organizations
         (created_at, created_by_user_id, id, name, slug, status, updated_at)
       values ($1, $2, $3, 'SDK integration tenant', $4, 'active', $1)`,
      [now, userId, organizationId, `sdk-${randomUUID()}`],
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
       values ($1, $2, null, null, 'SDK test agent', $3, $4, 'sdk-test-agent', $5, 'active', $1)`,
      [now, userId, environmentId, agentId, organizationId],
    );
    await database.pool.query(
      `insert into agent_credentials
         (agent_id, created_at, created_by_user_id, expires_at, id, label, last_used_at, organization_id, public_prefix, revoked_at, revoked_by_user_id, verifier, verifier_version)
       values ($1, $2, $3, null, $4, 'SDK integration', null, $5, $6, null, null, $7, 1)`,
      [
        agentId,
        now,
        userId,
        issued.credentialId,
        organizationId,
        issued.publicPrefix,
        issued.verifier,
      ],
    );
    const document = {
      rules: [
        {
          conditions: [],
          effect: 'allow',
          key: 'sdk-allow',
          match: { actions: ['run'], tools: ['sdk_test'] },
          reasonCode: 'SDK_TEST_ALLOWED',
        },
        {
          conditions: [],
          effect: 'deny',
          key: 'sdk-deny',
          match: { actions: ['deny'], tools: ['sdk_test'] },
          reasonCode: 'SDK_TEST_DENIED',
        },
        {
          conditions: [],
          effect: 'approval_required',
          key: 'sdk-review',
          match: { actions: ['review'], tools: ['sdk_test'] },
          reasonCode: 'SDK_TEST_REVIEW',
        },
      ],
      schemaVersion: 1,
    };
    await database.pool.query(
      `insert into policies
         (active_version_id, created_at, created_by_user_id, description, display_name, environment_id, id, key, organization_id, status, updated_at)
       values (null, $1, $2, null, 'SDK allow', $3, $4, 'sdk-allow', $5, 'active', $1)`,
      [now, userId, environmentId, policyId, organizationId],
    );
    await database.pool.query(
      `insert into policy_versions
         (created_at, created_by_user_id, document, document_hash, draft_revision, id, organization_id, policy_id, published_at, published_by_user_id, status, updated_at, version_number)
       values ($1, $2, $3::jsonb, $4, 1, $5, $6, $7, $1, $2, 'published', $1, 1)`,
      [
        now,
        userId,
        JSON.stringify(document),
        Buffer.from(hashPolicyDocument(document), 'hex'),
        versionId,
        organizationId,
        policyId,
      ],
    );
    await database.pool.query(
      'update policies set active_version_id = $1 where organization_id = $2 and id = $3',
      [versionId, organizationId, policyId],
    );
    server = buildServer({
      authenticateAgent: (rawToken) => authenticateAgentCredential(database, rawToken),
      authorizeAgent: ({ body, idempotencyKey, rawToken }) =>
        authorizeAgentAction(
          database,
          rawToken,
          idempotencyKey,
          body,
          { maximumRequests: 100, windowSeconds: 60 },
          { allowStartTtlSeconds: 900, pendingTtlSeconds: 3_600 },
        ),
      checkDatabase: database.check,
      config,
      getApprovalStatus: (approvalRequestId, rawToken) =>
        getAgentApprovalStatus(database, rawToken, approvalRequestId, {
          maximumRequests: 120,
          windowSeconds: 60,
        }),
      getExecutionStatus: (executionId, rawToken) =>
        getAgentExecutionStatus(database, rawToken, executionId, {
          maximumRequests: 120,
          windowSeconds: 60,
        }),
      logger: createLogger({ environment: 'test', level: 'silent', service: 'sdk-integration' }),
      reportExecutionResult: ({ body, executionId, idempotencyKey, rawToken }) =>
        reportAgentExecutionResult(database, rawToken, executionId, idempotencyKey, body, {
          maximumRequests: 60,
          windowSeconds: 60,
        }),
      startExecution: ({ body, idempotencyKey, rawToken }) =>
        startAgentExecution(
          database,
          rawToken,
          idempotencyKey,
          body,
          { maximumRequests: 60, windowSeconds: 60 },
          { allowStartTtlSeconds: 900 },
        ),
    });
    await server.listen({ host: '127.0.0.1', port: 0 });
    const address = server.server.address();
    if (address === null || typeof address === 'string')
      throw new Error('SDK test gateway unavailable');
    gatewayUrl = `http://127.0.0.1:${String(address.port)}`;
  });

  afterAll(async () => {
    if (server !== undefined) await server.close();
    if (database === undefined) return;
    for (const table of [
      'execution_results',
      'executions',
      'approval_resolutions',
      'approval_requests',
      'authorization_decisions',
      'authorization_requests',
      'agent_execution_status_rate_limits',
      'agent_execution_write_rate_limits',
      'agent_approval_status_rate_limits',
      'agent_authorization_rate_limits',
    ]) {
      await database.pool.query(`delete from ${table} where organization_id = $1`, [
        organizationId,
      ]);
    }
    await database.pool.query('update policies set active_version_id = null where id = $1', [
      policyId,
    ]);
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

  it('runs the complete lifecycle through the TypeScript SDK', async () => {
    const contractResponse = await fetch(`${gatewayUrl}/v1/agent/whoami`, {
      headers: { authorization: `Bearer ${issued.rawToken}` },
    });
    const contractResult = agentIdentityResponseSchema.safeParse(await contractResponse.json());
    expect(contractResult.success, contractResult.error?.message).toBe(true);
    const client = new BastionClient({ baseUrl: gatewayUrl, credential: issued.rawToken });
    const identity = await client.whoami();
    const decision = await client.authorize({
      action: 'run',
      attributes: {},
      schemaVersion: 1,
      tool: 'sdk_test',
    });
    const execution = await client.startExecution({
      authorizationDecisionId: decision.response.decisionId,
      schemaVersion: 1,
    });
    const result = await client.reportExecutionResult(execution.response.executionId, {
      outcome: 'succeeded',
      resultCode: 'SDK_TEST_OK',
      schemaVersion: 1,
    });
    const status = await client.getExecutionStatus(execution.response.executionId);
    expect(identity.identity.agentId).toBe(agentId);
    expect(decision.response.effect).toBe('allow');
    expect(result.response.status).toBe('succeeded');
    expect(status.status).toBe('succeeded');
  });

  it('runs the complete lifecycle through the installed Python SDK', async () => {
    const python = process.env['BASTION_PYTHON'] ?? '.python-sdk-venv/bin/python';
    const result = await spawnPython(python, {
      BASTION_AGENT_CREDENTIAL: issued.rawToken,
      BASTION_SDK_GATEWAY_URL: gatewayUrl,
    });
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      agentId,
      decisionEffect: 'allow',
      executionStatus: 'succeeded',
      resultStatus: 'succeeded',
    });
    expect(`${result.stdout}${result.stderr}`).not.toContain(issued.rawToken);
  });

  it('returns deny normally and handles pending then approved execution explicitly', async () => {
    const client = new BastionClient({ baseUrl: gatewayUrl, credential: issued.rawToken });
    const denied = await client.authorize({
      action: 'deny',
      schemaVersion: 1,
      tool: 'sdk_test',
    });
    expect(denied.response.effect).toBe('deny');

    const approval = await client.authorize({
      action: 'review',
      approvalContext: { ticket: 'SYNTHETIC-SDK-APPROVAL' },
      schemaVersion: 1,
      tool: 'sdk_test',
    });
    expect(approval.response.effect).toBe('approval_required');
    if (approval.response.approval === undefined) throw new Error('approval response missing');
    const pending = await client.getApprovalStatus(approval.response.approval.approvalRequestId);
    expect(pending.status).toBe('pending');
    const resolvedAt = new Date();
    await database.pool.query(
      `insert into approval_resolutions
        (approval_request_id, approved_valid_until, id, organization_id, outcome, resolved_at,
         resolving_role_snapshot, resolved_by_user_id, reviewer_note, schema_version)
       values ($1, $2, $3, $4, 'approved', $5, 'owner', $6, null, 1)`,
      [
        approval.response.approval.approvalRequestId,
        new Date(resolvedAt.getTime() + 600_000),
        randomUUID(),
        organizationId,
        resolvedAt,
        userId,
      ],
    );
    const approved = await client.getApprovalStatus(approval.response.approval.approvalRequestId);
    expect(approved.status).toBe('approved');
    const execution = await client.startExecution({
      authorizationDecisionId: approval.response.decisionId,
      schemaVersion: 1,
    });
    const failed = await client.reportExecutionResult(execution.response.executionId, {
      outcome: 'failed',
      resultCode: 'SDK_TEST_FAILED',
      schemaVersion: 1,
    });
    expect(failed.response.status).toBe('failed');
  });

  it('replays the same mutation and rejects a changed request with the same key', async () => {
    const client = new BastionClient({ baseUrl: gatewayUrl, credential: issued.rawToken });
    const key = `sdk-integration-${randomUUID()}`;
    const request = { action: 'run', schemaVersion: 1 as const, tool: 'sdk_test' };
    const first = await client.authorize(request, { idempotencyKey: key });
    const replay = await client.authorize(request, { idempotencyKey: key });
    expect(replay.response.requestId).toBe(first.response.requestId);
    expect(replay.response.decisionId).toBe(first.response.decisionId);
    expect(replay.response.idempotentReplay).toBe(true);
    await expect(
      client.authorize({ ...request, action: 'deny' }, { idempotencyKey: key }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('returns a generic authentication error after credential revocation', async () => {
    const second = issueAgentCredentialToken();
    await database.pool.query(
      `insert into agent_credentials
        (agent_id, created_at, created_by_user_id, expires_at, id, label, last_used_at,
         organization_id, public_prefix, revoked_at, revoked_by_user_id, verifier, verifier_version)
       values ($1, clock_timestamp(), $2, null, $3, 'SDK revocation test', null, $4, $5, null,
         null, $6, 1)`,
      [agentId, userId, second.credentialId, organizationId, second.publicPrefix, second.verifier],
    );
    const client = new BastionClient({ baseUrl: gatewayUrl, credential: second.rawToken });
    expect((await client.whoami()).identity.agentId).toBe(agentId);
    await database.pool.query(
      `update agent_credentials
       set revoked_at = clock_timestamp(), revoked_by_user_id = $1
       where organization_id = $2 and id = $3`,
      [userId, organizationId, second.credentialId],
    );
    await expect(client.whoami()).rejects.toBeInstanceOf(AuthenticationError);
    await database.pool.query(
      'delete from agent_credentials where organization_id = $1 and id = $2',
      [organizationId, second.credentialId],
    );
  });
});

async function spawnPython(
  python: string,
  environment: Record<string, string>,
): Promise<{ code: number | null; stderr: string; stdout: string }> {
  return new Promise((resolve) => {
    const child = spawn(python, ['apps/gateway/test/python-sdk-smoke.py'], {
      cwd: new URL('../../..', import.meta.url).pathname,
      env: { ...process.env, ...environment },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    child.on('close', (code) => resolve({ code, stderr, stdout }));
  });
}
