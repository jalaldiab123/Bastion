import { createHash, randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { issueAgentCredentialToken } from '@bastion/auth';
import { parseDatabaseConfig, type GatewayConfig } from '@bastion/config';
import {
  agentCredentials,
  agents,
  assertLocalDatabaseUrl,
  authorizationAttributesHash,
  authorizationDecisions,
  authorizationPolicySnapshotHash,
  authorizationRequestHash,
  authorizationRequests,
  completeExecutionAuthorization,
  createDatabase,
  environments,
  issueExecutionAuthorization,
  organizationMemberships,
  organizations,
  redeemExecutionAuthorization,
  users,
  userSessions,
  validateAuthorizationRequest,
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

const rateLimit = { maximumRequests: 1_000, windowSeconds: 60 } as const;

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

describe.sequential('execution authorization gateway HTTP routes', () => {
  let database: DatabaseRuntime;
  const userId = randomUUID();
  const organizationId = randomUUID();
  const environmentId = randomUUID();
  const agentId = randomUUID();
  const membershipId = randomUUID();
  const sessionId = randomUUID();
  const agentCred = issueAgentCredentialToken();
  const executorCred = issueAgentCredentialToken();

  async function createAllowDecision(): Promise<string> {
    const validated = validateAuthorizationRequest({
      action: 'issue_refund',
      attributes: { amount_cents: 5_000, currency: 'USD', order_eligible: true },
      resourceType: 'support_refund',
      schemaVersion: 1,
      tool: 'support_refund',
    });
    if (validated === null) throw new Error('fixture validation failed');
    const decidedAt = new Date();
    const requestId = randomUUID();
    const decisionId = randomUUID();
    await database.db.insert(authorizationRequests).values({
      action: 'issue_refund',
      agentId,
      attributesHash: authorizationAttributesHash(validated.attributes),
      credentialId: agentCred.credentialId,
      environmentId,
      id: requestId,
      idempotencyKeyHash: digest(`authorization-${requestId}`),
      organizationId,
      receivedAt: decidedAt,
      requestHash: authorizationRequestHash(validated, {
        agentId,
        environmentId,
        organizationId,
      }),
      resourceType: 'support_refund',
      schemaVersion: 1,
      tool: 'support_refund',
    });
    await database.db.insert(authorizationDecisions).values({
      agentId,
      allowStartValidUntil: new Date(decidedAt.getTime() + 900_000),
      decidedAt,
      defaulted: false,
      effect: 'allow',
      engineVersion: '1.0.0',
      environmentId,
      evaluatedPolicyCount: 0,
      evaluationDurationMicroseconds: 1,
      id: decisionId,
      matchedRuleCount: 0,
      matchedRules: [],
      organizationId,
      policySnapshot: [],
      policySnapshotHash: authorizationPolicySnapshotHash([]),
      reasonCode: 'REFUND_TEST',
      requestId,
      systemFailure: false,
    });
    return decisionId;
  }

  function makeServer() {
    return buildServer({
      authenticateAgent: async () => ({ authenticated: false, reason: 'invalid_credential' }),
      authorizeAgent: async () => ({ status: 'unauthenticated' }),
      checkDatabase: database.check,
      completeExecutionAuthorization: ({
        body,
        executionAuthorizationId,
        idempotencyKey,
        rawToken,
      }) =>
        completeExecutionAuthorization(
          database,
          rawToken,
          idempotencyKey,
          executionAuthorizationId,
          body,
          rateLimit,
        ),
      config,
      getApprovalStatus: async () => ({ status: 'not_found' }),
      issueExecutionAuthorization: ({ body, idempotencyKey, rawToken }) =>
        issueExecutionAuthorization(database, rawToken, idempotencyKey, body, rateLimit),
      logger: createLogger({
        environment: 'test',
        level: 'silent',
        service: 'gateway-exec-auth-test',
      }),
      redeemExecutionAuthorization: ({ body, idempotencyKey, rawToken }) =>
        redeemExecutionAuthorization(database, rawToken, idempotencyKey, body, rateLimit),
    });
  }

  function headers(rawToken: string, key: string) {
    return {
      authorization: `Bearer ${rawToken}`,
      'content-type': 'application/json',
      'idempotency-key': key,
    };
  }

  beforeAll(async () => {
    const databaseConfig = parseDatabaseConfig(process.env);
    assertLocalDatabaseUrl(databaseConfig.databaseUrl, 'Gateway execution authorization test');
    database = createDatabase(databaseConfig);
    const now = new Date();
    await database.db.insert(users).values({
      createdAt: now,
      displayName: 'Gateway Phase C owner',
      id: userId,
      identityProvider: 'development',
      identitySubject: `gwphasec-${userId}`,
      normalizedEmail: `gwphasec-${userId}@example.test`,
      status: 'active',
      updatedAt: now,
    });
    await database.db.insert(organizations).values({
      createdAt: now,
      createdByUserId: userId,
      id: organizationId,
      name: 'Gateway Phase C org',
      slug: `gwphasec-${organizationId}`,
      status: 'active',
      updatedAt: now,
    });
    await database.db.insert(organizationMemberships).values({
      createdAt: now,
      createdByUserId: userId,
      id: membershipId,
      organizationId,
      role: 'owner',
      status: 'active',
      updatedAt: now,
      userId,
    });
    await database.db.insert(environments).values({
      createdAt: now,
      createdByUserId: userId,
      id: environmentId,
      key: 'gwphasec-sandbox',
      name: 'Gateway Phase C sandbox',
      organizationId,
      status: 'active',
      type: 'sandbox',
      updatedAt: now,
    });
    await database.db.insert(agents).values({
      createdAt: now,
      createdByUserId: userId,
      description: null,
      disabledAt: null,
      displayName: 'Gateway Phase C agent',
      environmentId,
      id: agentId,
      key: 'gwphasec-agent',
      organizationId,
      status: 'active',
      updatedAt: now,
    });
    await database.db.insert(agentCredentials).values([
      {
        agentId,
        createdAt: now,
        createdByUserId: userId,
        credentialScope: 'agent',
        expiresAt: null,
        id: agentCred.credentialId,
        label: 'agent',
        lastUsedAt: null,
        organizationId,
        publicPrefix: agentCred.publicPrefix,
        revokedAt: null,
        revokedByUserId: null,
        verifier: agentCred.verifier,
        verifierVersion: 1,
      },
      {
        agentId,
        createdAt: now,
        createdByUserId: userId,
        credentialScope: 'executor',
        expiresAt: null,
        id: executorCred.credentialId,
        label: 'executor',
        lastUsedAt: null,
        organizationId,
        publicPrefix: executorCred.publicPrefix,
        revokedAt: null,
        revokedByUserId: null,
        verifier: executorCred.verifier,
        verifierVersion: 1,
      },
    ]);
    await database.db.insert(userSessions).values({
      activeOrganizationId: organizationId,
      authenticatedAt: now,
      authenticationMethod: 'development',
      clientLabel: 'Gateway Phase C',
      createdAt: now,
      expiresAt: new Date(now.getTime() + 3_600_000),
      id: sessionId,
      idleExpiresAt: new Date(now.getTime() + 3_600_000),
      lastUsedAt: now,
      revokedAt: null,
      tokenVerifier: digest(sessionId).toString('hex'),
      userId,
      verifierVersion: 1,
    });
  });

  afterAll(async () => {
    for (const statement of [
      'delete from execution_authorizations where organization_id = $1',
      'delete from agent_execution_redeem_rate_limits where organization_id = $1',
      'delete from execution_results where organization_id = $1',
      'delete from executions where organization_id = $1',
      'delete from agent_execution_status_rate_limits where organization_id = $1',
      'delete from agent_execution_write_rate_limits where organization_id = $1',
      'delete from approval_resolutions where organization_id = $1',
      'delete from approval_requests where organization_id = $1',
      'delete from authorization_decisions where organization_id = $1',
      'delete from authorization_requests where organization_id = $1',
      'delete from agent_credentials where organization_id = $1',
      'delete from agents where organization_id = $1',
      'delete from environments where organization_id = $1',
      'delete from user_sessions where active_organization_id = $1',
      'delete from organization_memberships where organization_id = $1',
      'delete from organizations where id = $1',
    ]) {
      await database.pool.query(statement, [organizationId]);
    }
    await database.pool.query('delete from users where id = $1', [userId]);
    await database.close();
  });

  it('happy path over HTTP: issue -> redeem exact -> complete succeeded', async () => {
    const server = makeServer();
    const decisionId = await createAllowDecision();
    const issued = await server.inject({
      headers: headers(agentCred.rawToken, 'gwphasec-issue-happy-1'),
      method: 'POST',
      payload: JSON.stringify({ authorizationDecisionId: decisionId, schemaVersion: 1 }),
      url: '/v1/execution-authorizations',
    });
    expect(issued.statusCode).toBe(200);
    expect(issued.headers['cache-control']).toBe('no-store');
    const issuedBody = issued.json() as {
      executionAuthorizationId: string;
      reference: string;
      status: string;
    };
    expect(issuedBody.status).toBe('issued');
    expect(issuedBody.reference.startsWith('bastion_ref_')).toBe(true);

    const redeemed = await server.inject({
      headers: headers(executorCred.rawToken, 'gwphasec-redeem-happy-1'),
      method: 'POST',
      payload: JSON.stringify({
        action: 'issue_refund',
        attributes: { amount_cents: 5_000, currency: 'USD', order_eligible: true },
        reference: issuedBody.reference,
        resourceType: 'support_refund',
        schemaVersion: 1,
        tool: 'support_refund',
      }),
      url: '/v1/execution-authorizations/redeem',
    });
    expect(redeemed.statusCode).toBe(200);
    expect(redeemed.json()).toMatchObject({ status: 'redeemed' });

    const completed = await server.inject({
      headers: headers(executorCred.rawToken, 'gwphasec-complete-happy-1'),
      method: 'POST',
      payload: JSON.stringify({
        outcome: 'succeeded',
        resultCode: 'REFUND_RECORDED',
        schemaVersion: 1,
      }),
      url: `/v1/execution-authorizations/${issuedBody.executionAuthorizationId}/complete`,
    });
    expect(completed.statusCode).toBe(200);
    expect(completed.json()).toMatchObject({ status: 'succeeded' });
    await server.close();
  });

  it('negatives over HTTP: altered amount 409, agent credential redeem 401', async () => {
    const server = makeServer();
    const decisionId = await createAllowDecision();
    const issued = await server.inject({
      headers: headers(agentCred.rawToken, 'gwphasec-issue-alter-1'),
      method: 'POST',
      payload: JSON.stringify({ authorizationDecisionId: decisionId, schemaVersion: 1 }),
      url: '/v1/execution-authorizations',
    });
    expect(issued.statusCode).toBe(200);
    const issuedBody = issued.json() as { reference: string };

    const agentRedeem = await server.inject({
      headers: headers(agentCred.rawToken, 'gwphasec-redeem-agent-1'),
      method: 'POST',
      payload: JSON.stringify({
        action: 'issue_refund',
        attributes: { amount_cents: 5_000, currency: 'USD', order_eligible: true },
        reference: issuedBody.reference,
        resourceType: 'support_refund',
        schemaVersion: 1,
        tool: 'support_refund',
      }),
      url: '/v1/execution-authorizations/redeem',
    });
    expect(agentRedeem.statusCode).toBe(401);

    const altered = await server.inject({
      headers: headers(executorCred.rawToken, 'gwphasec-redeem-alter-1'),
      method: 'POST',
      payload: JSON.stringify({
        action: 'issue_refund',
        attributes: { amount_cents: 9_999, currency: 'USD', order_eligible: true },
        reference: issuedBody.reference,
        resourceType: 'support_refund',
        schemaVersion: 1,
        tool: 'support_refund',
      }),
      url: '/v1/execution-authorizations/redeem',
    });
    expect(altered.statusCode).toBe(409);
    await server.close();
  });
});
