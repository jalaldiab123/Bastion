import { describe, expect, it, vi } from 'vitest';

import type { GatewayConfig } from '@bastion/config';
import { issueAgentCredentialToken } from '@bastion/auth';
import type { AgentAuthenticationResult } from '@bastion/db';
import { createLogger } from '@bastion/observability';

import { buildServer, MAX_URL_CHARACTERS } from '../src/app.js';

const config: GatewayConfig = Object.freeze({
  environment: 'test',
  host: '127.0.0.1',
  logLevel: 'silent',
  port: 3001,
});

function makeServer(
  checkDatabase: () => Promise<void>,
  authenticateAgent: (rawToken: string) => Promise<AgentAuthenticationResult> = vi
    .fn()
    .mockResolvedValue({ authenticated: false, reason: 'invalid_credential' }),
) {
  return buildServer({
    authenticateAgent,
    checkDatabase,
    config,
    logger: createLogger({ environment: 'test', level: 'silent', service: 'gateway-test' }),
  });
}

describe('gateway server', () => {
  it('constructs without opening a listening port and reports liveness', async () => {
    const server = makeServer(vi.fn().mockResolvedValue(undefined));
    const response = await server.inject({ method: 'GET', url: '/health/live' });

    expect(server.server.listening).toBe(false);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ service: 'bastion-gateway', status: 'live' });
    expect(new Date(response.json().timestamp).toISOString()).toBe(response.json().timestamp);
    await server.close();
  });

  it('reports readiness when PostgreSQL is available', async () => {
    const server = makeServer(vi.fn().mockResolvedValue(undefined));
    const response = await server.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      dependencies: { postgres: 'up' },
      service: 'bastion-gateway',
      status: 'ready',
    });
    await server.close();
  });

  it('fails readiness safely without leaking database errors', async () => {
    const server = makeServer(vi.fn().mockRejectedValue(new Error('database-password-sentinel')));
    const response = await server.inject({ method: 'GET', url: '/health/ready' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      dependencies: { postgres: 'down' },
      service: 'bastion-gateway',
      status: 'not_ready',
    });
    expect(response.body).not.toContain('database-password-sentinel');
    await server.close();
  });

  it('propagates only valid request IDs and generates replacements otherwise', async () => {
    const server = makeServer(vi.fn().mockResolvedValue(undefined));
    const propagated = await server.inject({
      headers: { 'x-request-id': 'safe-request-id_123' },
      method: 'GET',
      url: '/health/live',
    });
    const replaced = await server.inject({
      headers: { 'x-request-id': 'unsafe request id' },
      method: 'GET',
      url: '/health/live',
    });

    expect(propagated.headers['x-request-id']).toBe('safe-request-id_123');
    expect(replaced.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/u);
    await server.close();
  });

  it('rejects URLs over the initial limit', async () => {
    const server = makeServer(vi.fn().mockResolvedValue(undefined));
    const response = await server.inject({
      method: 'GET',
      url: `/${'a'.repeat(MAX_URL_CHARACTERS)}`,
    });

    expect(response.statusCode).toBe(414);
    expect(response.json()).toMatchObject({ service: 'bastion-gateway', status: 'error' });
    await server.close();
  });

  it('returns a generic not-found response', async () => {
    const server = makeServer(vi.fn().mockResolvedValue(undefined));
    const response = await server.inject({ method: 'GET', url: '/not-a-business-endpoint' });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ service: 'bastion-gateway', status: 'not_found' });
    await server.close();
  });

  it('does not expose a Phase 5 authorization endpoint', async () => {
    const server = makeServer(vi.fn().mockResolvedValue(undefined));
    const response = await server.inject({
      method: 'POST',
      payload: { action: 'synthetic' },
      url: '/v1/authorize',
    });
    expect(response.statusCode).toBe(404);
    expect(response.body).not.toContain('allow');
    expect(response.body).not.toContain('decision');
    await server.close();
  });

  it('returns safe authenticated agent identity from the injected verifier', async () => {
    const issued = issueAgentCredentialToken();
    const authenticateAgent = vi.fn().mockResolvedValue({
      authenticated: true,
      context: {
        agentDisplayName: 'Synthetic agent',
        agentId: '20000000-0000-4000-8000-000000000001',
        agentStatus: 'active',
        credentialId: issued.credentialId,
        credentialPublicPrefix: issued.publicPrefix,
        environmentId: '30000000-0000-4000-8000-000000000001',
        organizationId: '40000000-0000-4000-8000-000000000001',
      },
    } satisfies AgentAuthenticationResult);
    const server = makeServer(vi.fn().mockResolvedValue(undefined), authenticateAgent);
    const response = await server.inject({
      headers: { authorization: `Bearer ${issued.rawToken}` },
      method: 'GET',
      url: '/v1/agent/whoami',
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toMatchObject({
      identity: {
        agentId: '20000000-0000-4000-8000-000000000001',
        credentialPublicPrefix: issued.publicPrefix,
      },
      status: 'authenticated',
    });
    expect(response.body).not.toContain(issued.rawToken);
    expect(authenticateAgent).toHaveBeenCalledWith(issued.rawToken);
    await server.close();
  });

  it.each([{}, { authorization: 'Basic synthetic' }, { authorization: 'Bearer malformed' }])(
    'returns one generic 401 for malformed authentication',
    async (headers) => {
      const server = makeServer(vi.fn().mockResolvedValue(undefined));
      const response = await server.inject({ headers, method: 'GET', url: '/v1/agent/whoami' });

      expect(response.statusCode).toBe(401);
      expect(response.json()).toMatchObject({ service: 'bastion-gateway', status: 'unauthorized' });
      expect(response.body).not.toContain('credential');
      await server.close();
    },
  );
});
