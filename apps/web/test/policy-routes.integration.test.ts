import { randomUUID } from 'node:crypto';

import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { issueSessionToken, SESSION_COOKIE_NAME } from '@bastion/auth';
import { parseDatabaseConfig } from '@bastion/config';
import {
  assertLocalDatabaseUrl,
  createAgent,
  createDatabase,
  createDevelopmentSession,
  createOrganization,
  disableAgent,
  getPolicyDraft,
  reactivateAgent,
  resolveSession,
  updateOrganizationEnvironmentStatus,
  type DatabaseRuntime,
  type SessionContext,
} from '@bastion/db';
import type { Role } from '@bastion/shared';

const runtimeHolder = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('../src/server/runtime.js', () => ({ getWebRuntime: () => runtimeHolder.current }));

import { POST as createPolicyPost } from '../src/app/api/control-plane/policies/create/route.js';
import { POST as simulatePolicyPost } from '../src/app/api/control-plane/policies/simulate/route.js';
import { POST as statusPolicyPost } from '../src/app/api/control-plane/policies/status/route.js';
import { POST as updatePolicyPost } from '../src/app/api/control-plane/policies/update/route.js';
import { POST as activateVersionPost } from '../src/app/api/control-plane/policy-versions/activate/route.js';
import { POST as createDraftPost } from '../src/app/api/control-plane/policy-versions/draft/route.js';
import { POST as publishVersionPost } from '../src/app/api/control-plane/policy-versions/publish/route.js';
import { POST as updateDraftPost } from '../src/app/api/control-plane/policy-versions/update/route.js';

const origin = 'http://127.0.0.1:3000';
const sentinel = 'phase-4-1-private-simulator-sentinel';
const policyDocument = JSON.stringify({
  rules: [
    {
      conditions: [{ operator: 'gte', path: 'attributes.amount', value: 10000 }],
      effect: 'deny',
      key: 'deny-high',
      match: { actions: ['create'], tools: ['invoice_payment'] },
      reasonCode: 'DENY_HIGH',
    },
    {
      conditions: [{ operator: 'gte', path: 'attributes.amount', value: 1000 }],
      effect: 'approval_required',
      key: 'approve-middle',
      match: { actions: ['create'], tools: ['invoice_payment'] },
      reasonCode: 'APPROVE_MIDDLE',
    },
    {
      conditions: [{ operator: 'lt', path: 'attributes.amount', value: 1000 }],
      effect: 'allow',
      key: 'allow-low',
      match: { actions: ['create'], tools: ['invoice_payment'] },
      reasonCode: 'ALLOW_LOW',
    },
  ],
  schemaVersion: 1,
});

describe.sequential('Phase 4 actual control-plane route handlers', () => {
  let database: DatabaseRuntime;
  let context: SessionContext;
  let rawSessionToken: string;
  let organizationId: string;
  let environmentId: string;
  let agentId: string;
  let policyId: string;
  let firstVersionId: string;
  const logs: string[] = [];
  const organizationIds: string[] = [];
  const requestIds: string[] = [];
  const sessionIds: string[] = [];
  const userIds: string[] = [];

  async function auditCount(tenantId: string): Promise<number> {
    const result = await database.pool.query<{ count: string }>(
      'select count(*)::text as count from audit_events where organization_id = $1',
      [tenantId],
    );
    return Number(result.rows[0]?.count ?? '0');
  }

  function requestId(label: string): string {
    const value = `phase4-route-${label}-${randomUUID()}`;
    requestIds.push(value);
    return value;
  }

  function request(
    path: string,
    body: URLSearchParams,
    options: Readonly<{ contentType?: string; originHeader?: string | null }> = {},
  ): NextRequest {
    const headers = new Headers({
      cookie: `${SESSION_COOKIE_NAME}=${rawSessionToken}`,
      'x-request-id': requestId('http'),
    });
    if (options.originHeader !== null) headers.set('origin', options.originHeader ?? origin);
    if (options.contentType !== '') {
      headers.set('content-type', options.contentType ?? 'application/x-www-form-urlencoded');
    }
    return new NextRequest(`${origin}${path}`, { body, headers, method: 'POST' });
  }

  async function createTenant(label: string): Promise<{
    context: SessionContext;
    environmentId: string;
    organizationId: string;
    rawToken: string;
  }> {
    const userId = randomUUID();
    userIds.push(userId);
    const now = new Date();
    const identity = {
      displayName: `Route ${label}`,
      normalizedEmail: `${userId}@example.test`,
      provider: 'development',
      subject: userId,
      userId,
      userStatus: 'active' as const,
    };
    await database.pool.query(
      `insert into users
        (id, normalized_email, display_name, status, identity_provider, identity_subject, created_at, updated_at)
       values ($1, $2, $3, 'active', $4, $5, $6, $6)`,
      [
        userId,
        identity.normalizedEmail,
        identity.displayName,
        identity.provider,
        identity.subject,
        now,
      ],
    );
    const issued = issueSessionToken();
    sessionIds.push(issued.sessionId);
    await createDevelopmentSession(database, identity, issued, requestId('session'));
    const initial = await resolveSession(database, issued.rawToken);
    if (initial === null) throw new Error('Route session was not created');
    const created = await createOrganization(
      database,
      initial,
      { name: `Route ${label}`, slug: `route-${label}-${randomUUID()}` },
      requestId('organization'),
    );
    organizationIds.push(created.organizationId);
    const scoped = await resolveSession(database, issued.rawToken);
    if (scoped?.activeOrganization === undefined) throw new Error('Route tenant was not scoped');
    return {
      context: scoped,
      environmentId: created.environmentId,
      organizationId: created.organizationId,
      rawToken: issued.rawToken,
    };
  }

  async function createActor(role: Role): Promise<{ rawToken: string; sessionId: string }> {
    const userId = randomUUID();
    userIds.push(userId);
    const now = new Date();
    const identity = {
      displayName: `Route ${role}`,
      normalizedEmail: `${userId}@example.test`,
      provider: 'development',
      subject: userId,
      userId,
      userStatus: 'active' as const,
    };
    await database.pool.query(
      `insert into users
        (id, normalized_email, display_name, status, identity_provider, identity_subject, created_at, updated_at)
       values ($1, $2, $3, 'active', $4, $5, $6, $6)`,
      [
        userId,
        identity.normalizedEmail,
        identity.displayName,
        identity.provider,
        identity.subject,
        now,
      ],
    );
    const issued = issueSessionToken();
    sessionIds.push(issued.sessionId);
    await createDevelopmentSession(database, identity, issued, requestId(`session-${role}`));
    await database.pool.query(
      `insert into organization_memberships
        (id, organization_id, user_id, role, status, created_by_user_id, created_at, updated_at)
       values ($1, $2, $3, $4, 'active', $5, $6, $6)`,
      [randomUUID(), organizationId, userId, role, context.userId, now],
    );
    await database.pool.query(
      'update user_sessions set active_organization_id = $1 where id = $2',
      [organizationId, issued.sessionId],
    );
    return { rawToken: issued.rawToken, sessionId: issued.sessionId };
  }

  beforeAll(async () => {
    const config = parseDatabaseConfig(process.env);
    assertLocalDatabaseUrl(config.databaseUrl, 'Policy route integration tests');
    database = createDatabase(config);
    runtimeHolder.current = {
      config: { developmentAuthEnabled: true, origin },
      database,
      logger: {
        info: () => undefined,
        warn: (...values: unknown[]) => logs.push(JSON.stringify(values)),
      },
    };
    const tenant = await createTenant('owner');
    context = tenant.context;
    rawSessionToken = tenant.rawToken;
    organizationId = tenant.organizationId;
    environmentId = tenant.environmentId;
    agentId = await createAgent(
      database,
      context,
      organizationId,
      {
        description: null,
        displayName: 'Route Agent',
        environmentId,
        key: 'route-agent',
      },
      requestId('agent'),
    );
  });

  afterAll(async () => {
    if (organizationIds.length > 0) {
      await database.pool.query(
        'delete from audit_events where organization_id = any($1::uuid[])',
        [organizationIds],
      );
      await database.pool.query(
        'update policies set active_version_id = null where organization_id = any($1::uuid[])',
        [organizationIds],
      );
      await database.pool.query(
        'delete from policy_versions where organization_id = any($1::uuid[])',
        [organizationIds],
      );
      await database.pool.query('delete from policies where organization_id = any($1::uuid[])', [
        organizationIds,
      ]);
      await database.pool.query('delete from agents where organization_id = any($1::uuid[])', [
        organizationIds,
      ]);
    }
    if (requestIds.length > 0) {
      await database.pool.query('delete from audit_events where request_id = any($1::text[])', [
        requestIds,
      ]);
    }
    if (sessionIds.length > 0) {
      await database.pool.query('delete from user_sessions where id = any($1::uuid[])', [
        sessionIds,
      ]);
    }
    if (organizationIds.length > 0) {
      await database.pool.query(
        'delete from environments where organization_id = any($1::uuid[])',
        [organizationIds],
      );
      await database.pool.query(
        'delete from organization_memberships where organization_id = any($1::uuid[])',
        [organizationIds],
      );
      await database.pool.query('delete from organizations where id = any($1::uuid[])', [
        organizationIds,
      ]);
    }
    if (userIds.length > 0) {
      await database.pool.query('delete from users where id = any($1::uuid[])', [userIds]);
    }
    await database.close();
  });

  it('runs the complete policy lifecycle through the actual route handlers', async () => {
    const createResponse = await createPolicyPost(
      request(
        '/api/control-plane/policies/create',
        new URLSearchParams({
          description: 'Route policy',
          displayName: 'Route policy',
          environmentId,
          key: 'route-policy',
        }),
      ),
    );
    expect(createResponse.status).toBe(303);
    expect(createResponse.headers.get('location')).toBe(`${origin}/app/policies`);
    const policyResult = await database.pool.query<{ id: string }>(
      'select id from policies where organization_id = $1 and key = $2',
      [organizationId, 'route-policy'],
    );
    const policy = policyResult.rows[0];
    if (policy === undefined) throw new Error('Route did not create policy');
    policyId = policy.id;

    expect(
      (
        await updatePolicyPost(
          request(
            '/api/control-plane/policies/update',
            new URLSearchParams({
              description: 'Updated',
              displayName: 'Updated route policy',
              policyId,
            }),
          ),
        )
      ).status,
    ).toBe(303);
    const draft = await getPolicyDraft(database, context, organizationId, policyId);
    if (draft === null) throw new Error('Route draft was not created');
    firstVersionId = draft.id;
    expect(
      (
        await updateDraftPost(
          request(
            '/api/control-plane/policy-versions/update',
            new URLSearchParams({
              document: policyDocument,
              expectedRevision: String(draft.draftRevision),
              policyId,
              versionId: draft.id,
            }),
          ),
        )
      ).status,
    ).toBe(303);
    const updated = await getPolicyDraft(database, context, organizationId, policyId);
    if (updated === null) throw new Error('Route draft update failed');
    expect(
      (
        await publishVersionPost(
          request(
            '/api/control-plane/policy-versions/publish',
            new URLSearchParams({
              expectedRevision: String(updated.draftRevision),
              policyId,
              versionId: updated.id,
            }),
          ),
        )
      ).status,
    ).toBe(303);

    expect(
      (
        await createDraftPost(
          request('/api/control-plane/policy-versions/draft', new URLSearchParams({ policyId })),
        )
      ).status,
    ).toBe(303);
    const second = await getPolicyDraft(database, context, organizationId, policyId);
    if (second === null) throw new Error('Second route draft was not created');
    expect(
      (
        await updateDraftPost(
          request(
            '/api/control-plane/policy-versions/update',
            new URLSearchParams({
              document: policyDocument,
              expectedRevision: '1',
              policyId,
              versionId: second.id,
            }),
          ),
        )
      ).status,
    ).toBe(303);
    const secondUpdated = await getPolicyDraft(database, context, organizationId, policyId);
    if (secondUpdated === null) throw new Error('Second route draft update failed');
    expect(
      (
        await publishVersionPost(
          request(
            '/api/control-plane/policy-versions/publish',
            new URLSearchParams({
              expectedRevision: String(secondUpdated.draftRevision),
              policyId,
              versionId: secondUpdated.id,
            }),
          ),
        )
      ).status,
    ).toBe(303);
    expect(
      (
        await activateVersionPost(
          request(
            '/api/control-plane/policy-versions/activate',
            new URLSearchParams({ policyId, versionId: firstVersionId }),
          ),
        )
      ).status,
    ).toBe(303);
    for (const status of ['archived', 'active']) {
      expect(
        (
          await statusPolicyPost(
            request(
              '/api/control-plane/policies/status',
              new URLSearchParams({ policyId, status }),
            ),
          )
        ).status,
      ).toBe(303);
    }
  });

  it.each([
    [500, 'allow'],
    [1000, 'approval_required'],
    [10000, 'deny'],
    [500, 'deny', 'unknown'],
  ] as const)(
    'simulates %s as %s without persistence',
    async (amount, effect, action = 'create') => {
      const before = await auditCount(organizationId);
      const response = await simulatePolicyPost(
        request(
          '/api/control-plane/policies/simulate',
          new URLSearchParams({
            action,
            agentId,
            attributes: JSON.stringify({ amount, sentinel }),
            environmentId,
            resourceType: 'invoice',
            tool: 'invoice_payment',
          }),
        ),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      expect(response.headers.get('set-cookie')).toBeNull();
      expect(response.headers.get('location')).toBeNull();
      await expect(response.json()).resolves.toMatchObject({ effect });
      const after = await auditCount(organizationId);
      expect(after).toBe(before);
      const metadata = await database.pool.query<{ metadata: unknown }>(
        'select metadata from audit_events where organization_id = $1',
        [organizationId],
      );
      expect(JSON.stringify(metadata.rows)).not.toContain(sentinel);
      expect(logs.join('')).not.toContain(sentinel);
    },
  );

  it('enforces the Phase 4 role matrix and current session state in actual handlers', async () => {
    const originalToken = rawSessionToken;
    for (const role of ['admin', 'security_admin', 'operator', 'viewer'] as const) {
      const actor = await createActor(role);
      rawSessionToken = actor.rawToken;
      const updateResponse = await updatePolicyPost(
        request(
          '/api/control-plane/policies/update',
          new URLSearchParams({
            description: 'Updated',
            displayName: 'Updated route policy',
            policyId,
          }),
        ),
      );
      expect(updateResponse.headers.get('location')).toBe(
        role === 'admin' || role === 'security_admin'
          ? `${origin}/app/policies`
          : `${origin}/app/policies?error=request_failed`,
      );

      const simulationResponse = await simulatePolicyPost(
        request(
          '/api/control-plane/policies/simulate',
          new URLSearchParams({
            action: 'create',
            agentId,
            attributes: '{}',
            environmentId,
            tool: 'invoice_payment',
          }),
        ),
      );
      expect(simulationResponse.status).toBe(role === 'viewer' ? 400 : 200);

      if (role === 'operator') {
        await database.pool.query(
          `update organization_memberships
             set status = 'inactive', updated_at = now()
           where organization_id = $1
             and user_id = (select user_id from user_sessions where id = $2)`,
          [organizationId, actor.sessionId],
        );
        expect(
          (
            await simulatePolicyPost(
              request(
                '/api/control-plane/policies/simulate',
                new URLSearchParams({
                  action: 'create',
                  agentId,
                  attributes: '{}',
                  environmentId,
                  tool: 'invoice_payment',
                }),
              ),
            )
          ).status,
        ).toBe(401);
      }
      if (role === 'security_admin') {
        await database.pool.query(
          "update user_sessions set revoked_at = now(), revoked_reason = 'user_revoked' where id = $1",
          [actor.sessionId],
        );
        expect(
          (
            await simulatePolicyPost(
              request(
                '/api/control-plane/policies/simulate',
                new URLSearchParams({
                  action: 'create',
                  agentId,
                  attributes: '{}',
                  environmentId,
                  tool: 'invoice_payment',
                }),
              ),
            )
          ).status,
        ).toBe(401);
      }
    }
    rawSessionToken = originalToken;
  });

  it('fails safely for disabled resources and excludes archived policy state', async () => {
    await disableAgent(database, context, organizationId, agentId, requestId('disable-agent'));
    expect(
      (
        await simulatePolicyPost(
          request(
            '/api/control-plane/policies/simulate',
            new URLSearchParams({
              action: 'create',
              agentId,
              attributes: '{}',
              environmentId,
              tool: 'invoice_payment',
            }),
          ),
        )
      ).status,
    ).toBe(400);
    await reactivateAgent(
      database,
      context,
      organizationId,
      agentId,
      requestId('reactivate-agent'),
    );

    await updateOrganizationEnvironmentStatus(
      database,
      context,
      organizationId,
      { environmentId, status: 'disabled' },
      requestId('disable-environment'),
    );
    expect(
      (
        await simulatePolicyPost(
          request(
            '/api/control-plane/policies/simulate',
            new URLSearchParams({
              action: 'create',
              agentId,
              attributes: '{}',
              environmentId,
              tool: 'invoice_payment',
            }),
          ),
        )
      ).status,
    ).toBe(400);
    await updateOrganizationEnvironmentStatus(
      database,
      context,
      organizationId,
      { environmentId, status: 'active' },
      requestId('reactivate-environment'),
    );

    expect(
      (
        await statusPolicyPost(
          request(
            '/api/control-plane/policies/status',
            new URLSearchParams({ policyId, status: 'archived' }),
          ),
        )
      ).status,
    ).toBe(303);
    const archivedSimulation = await simulatePolicyPost(
      request(
        '/api/control-plane/policies/simulate',
        new URLSearchParams({
          action: 'create',
          agentId,
          attributes: '{}',
          environmentId,
          tool: 'invoice_payment',
        }),
      ),
    );
    expect(archivedSimulation.status).toBe(200);
    await expect(archivedSimulation.json()).resolves.toMatchObject({
      defaulted: true,
      effect: 'deny',
    });
    await statusPolicyPost(
      request(
        '/api/control-plane/policies/status',
        new URLSearchParams({ policyId, status: 'active' }),
      ),
    );
  });

  it('rejects invalid origins, content types, duplicate fields, and streamed overflow in actual handlers', async () => {
    const before = await auditCount(organizationId);
    for (const invalidOrigin of [null, 'not an origin', 'https://attacker.example'] as const) {
      const rejected = await updatePolicyPost(
        request(
          '/api/control-plane/policies/update',
          new URLSearchParams({ description: '', displayName: 'Rejected', policyId }),
          { originHeader: invalidOrigin },
        ),
      );
      expect(rejected.status).toBe(303);
      expect(rejected.headers.get('location')).toBe(
        `${origin}/app/policies?error=request_rejected`,
      );
    }
    const rejectedSimulation = await simulatePolicyPost(
      request(
        '/api/control-plane/policies/simulate',
        new URLSearchParams({
          action: 'create',
          agentId,
          attributes: '{}',
          environmentId,
          tool: 'invoice_payment',
        }),
        { originHeader: null },
      ),
    );
    expect(rejectedSimulation.status).toBe(400);
    await expect(rejectedSimulation.json()).resolves.toEqual({ error: 'request_rejected' });

    const missingContentType = await updatePolicyPost(
      new NextRequest(`${origin}/api/control-plane/policies/update`, {
        body: new URLSearchParams({
          description: '',
          displayName: 'Rejected',
          policyId,
        }).toString(),
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${rawSessionToken}`,
          origin,
          'x-request-id': requestId('missing-content-type'),
        },
        method: 'POST',
      }),
    );
    expect(missingContentType.status).toBe(303);
    expect(missingContentType.headers.get('location')).toContain('error=request_failed');

    for (const contentType of [
      'application/json',
      'multipart/form-data',
      'text/plain',
      'application/x-www-form-urlencoded-malformed',
    ]) {
      const response = await updatePolicyPost(
        request(
          '/api/control-plane/policies/update',
          new URLSearchParams({ description: '', displayName: 'Rejected', policyId }),
          { contentType },
        ),
      );
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toContain('error=request_failed');
    }

    const routeCases = [
      {
        body: new URLSearchParams({
          description: '',
          displayName: 'Rejected create',
          environmentId,
          key: 'rejected-create',
        }),
        duplicateField: 'environmentId',
        path: '/api/control-plane/policies/create',
        post: createPolicyPost,
      },
      {
        body: new URLSearchParams({ description: '', displayName: 'Rejected', policyId }),
        duplicateField: 'policyId',
        path: '/api/control-plane/policies/update',
        post: updatePolicyPost,
      },
      {
        body: new URLSearchParams({ policyId, status: 'active' }),
        duplicateField: 'status',
        path: '/api/control-plane/policies/status',
        post: statusPolicyPost,
      },
      {
        body: new URLSearchParams({ policyId }),
        duplicateField: 'policyId',
        path: '/api/control-plane/policy-versions/draft',
        post: createDraftPost,
      },
      {
        body: new URLSearchParams({
          document: policyDocument,
          expectedRevision: '1',
          policyId,
          versionId: firstVersionId,
        }),
        duplicateField: 'expectedRevision',
        path: '/api/control-plane/policy-versions/update',
        post: updateDraftPost,
      },
      {
        body: new URLSearchParams({
          expectedRevision: '1',
          policyId,
          versionId: firstVersionId,
        }),
        duplicateField: 'versionId',
        path: '/api/control-plane/policy-versions/publish',
        post: publishVersionPost,
      },
      {
        body: new URLSearchParams({ policyId, versionId: firstVersionId }),
        duplicateField: 'versionId',
        path: '/api/control-plane/policy-versions/activate',
        post: activateVersionPost,
      },
      {
        body: new URLSearchParams({
          action: 'create',
          agentId,
          attributes: '{}',
          environmentId,
          tool: 'invoice_payment',
        }),
        duplicateField: 'attributes',
        path: '/api/control-plane/policies/simulate',
        post: simulatePolicyPost,
      },
    ] as const;
    for (const routeCase of routeCases) {
      routeCase.body.append(routeCase.duplicateField, randomUUID());
      const response = await routeCase.post(request(routeCase.path, routeCase.body));
      expect(response.status).toBe(routeCase.post === simulatePolicyPost ? 400 : 303);
      if (routeCase.post !== simulatePolicyPost) {
        expect(response.headers.get('location')).toContain('error=request_failed');
      }
    }

    const oversized = new URLSearchParams({
      document: 'x'.repeat(128 * 1_024),
      expectedRevision: '1',
      policyId,
      versionId: randomUUID(),
    });
    expect(
      (await updateDraftPost(request('/api/control-plane/policy-versions/update', oversized)))
        .status,
    ).toBe(303);
    const encoder = new TextEncoder();
    const streamedBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`attributes=${'x'.repeat(64 * 1_024)}`));
        controller.enqueue(encoder.encode('&tool=invoice_payment'));
        controller.close();
      },
    });
    const misleadingLength = new NextRequest(`${origin}/api/control-plane/policies/simulate`, {
      body: streamedBody,
      duplex: 'half',
      headers: {
        'content-length': '1',
        'content-type': 'application/x-www-form-urlencoded',
        cookie: `${SESSION_COOKIE_NAME}=${rawSessionToken}`,
        origin,
        'x-request-id': requestId('streamed-overflow'),
      },
      method: 'POST',
    } as RequestInit & { duplex: 'half' });
    expect((await simulatePolicyPost(misleadingLength)).status).toBe(400);
    const after = await auditCount(organizationId);
    expect(after).toBe(before);
  });

  it('returns equivalent sanitized behavior for foreign and nonexistent IDs across routes', async () => {
    const foreign = await createTenant('foreign');
    const previousToken = rawSessionToken;
    rawSessionToken = foreign.rawToken;
    const foreignCreate = await createPolicyPost(
      request(
        '/api/control-plane/policies/create',
        new URLSearchParams({
          description: '',
          displayName: 'Foreign policy',
          environmentId: foreign.environmentId,
          key: 'foreign-policy',
        }),
      ),
    );
    expect(foreignCreate.status).toBe(303);
    const foreignPolicyResult = await database.pool.query<{ id: string }>(
      'select id from policies where organization_id = $1',
      [foreign.organizationId],
    );
    const foreignPolicy = foreignPolicyResult.rows[0];
    if (foreignPolicy === undefined) throw new Error('Foreign policy was not created');
    const foreignDraft = await getPolicyDraft(
      database,
      foreign.context,
      foreign.organizationId,
      foreignPolicy.id,
    );
    if (foreignDraft === null) throw new Error('Foreign draft was not created');
    const foreignAgentId = await createAgent(
      database,
      foreign.context,
      foreign.organizationId,
      {
        description: null,
        displayName: 'Foreign route agent',
        environmentId: foreign.environmentId,
        key: 'foreign-route-agent',
      },
      requestId('foreign-agent'),
    );
    rawSessionToken = previousToken;

    const mutationCases = [
      {
        foreignBody: new URLSearchParams({
          description: '',
          displayName: 'Opaque create',
          environmentId: foreign.environmentId,
          key: 'opaque-create',
        }),
        missingBody: new URLSearchParams({
          description: '',
          displayName: 'Opaque create',
          environmentId: randomUUID(),
          key: 'opaque-create',
        }),
        path: '/api/control-plane/policies/create',
        post: createPolicyPost,
      },
      {
        foreignBody: new URLSearchParams({
          description: '',
          displayName: 'Opaque',
          policyId: foreignPolicy.id,
        }),
        missingBody: new URLSearchParams({
          description: '',
          displayName: 'Opaque',
          policyId: randomUUID(),
        }),
        path: '/api/control-plane/policies/update',
        post: updatePolicyPost,
      },
      {
        foreignBody: new URLSearchParams({ policyId: foreignPolicy.id }),
        missingBody: new URLSearchParams({ policyId: randomUUID() }),
        path: '/api/control-plane/policy-versions/draft',
        post: createDraftPost,
      },
      {
        foreignBody: new URLSearchParams({
          document: policyDocument,
          expectedRevision: String(foreignDraft.draftRevision),
          policyId: foreignPolicy.id,
          versionId: foreignDraft.id,
        }),
        missingBody: new URLSearchParams({
          document: policyDocument,
          expectedRevision: String(foreignDraft.draftRevision),
          policyId: randomUUID(),
          versionId: randomUUID(),
        }),
        path: '/api/control-plane/policy-versions/update',
        post: updateDraftPost,
      },
      {
        foreignBody: new URLSearchParams({
          expectedRevision: String(foreignDraft.draftRevision),
          policyId: foreignPolicy.id,
          versionId: foreignDraft.id,
        }),
        missingBody: new URLSearchParams({
          expectedRevision: String(foreignDraft.draftRevision),
          policyId: randomUUID(),
          versionId: randomUUID(),
        }),
        path: '/api/control-plane/policy-versions/publish',
        post: publishVersionPost,
      },
      {
        foreignBody: new URLSearchParams({
          policyId: foreignPolicy.id,
          versionId: foreignDraft.id,
        }),
        missingBody: new URLSearchParams({ policyId: randomUUID(), versionId: randomUUID() }),
        path: '/api/control-plane/policy-versions/activate',
        post: activateVersionPost,
      },
      {
        foreignBody: new URLSearchParams({ policyId: foreignPolicy.id, status: 'archived' }),
        missingBody: new URLSearchParams({ policyId: randomUUID(), status: 'archived' }),
        path: '/api/control-plane/policies/status',
        post: statusPolicyPost,
      },
    ] as const;
    for (const routeCase of mutationCases) {
      const foreignResponse = await routeCase.post(request(routeCase.path, routeCase.foreignBody));
      const missingResponse = await routeCase.post(request(routeCase.path, routeCase.missingBody));
      expect(foreignResponse.status).toBe(missingResponse.status);
      expect(foreignResponse.headers.get('location')).toBe(missingResponse.headers.get('location'));
      expect(foreignResponse.headers.get('location')).toBe(
        `${origin}/app/policies?error=request_failed`,
      );
    }

    const simulateBody = (foreignTarget: boolean) =>
      new URLSearchParams({
        action: 'create',
        agentId: foreignTarget ? foreignAgentId : randomUUID(),
        attributes: '{}',
        environmentId: foreignTarget ? foreign.environmentId : randomUUID(),
        tool: 'invoice_payment',
      });
    const foreignSimulation = await simulatePolicyPost(
      request('/api/control-plane/policies/simulate', simulateBody(true)),
    );
    const missingSimulation = await simulatePolicyPost(
      request('/api/control-plane/policies/simulate', simulateBody(false)),
    );
    expect(foreignSimulation.status).toBe(missingSimulation.status);
    await expect(foreignSimulation.json()).resolves.toEqual({ error: 'request_rejected' });
    await expect(missingSimulation.json()).resolves.toEqual({ error: 'request_rejected' });
  });
});
