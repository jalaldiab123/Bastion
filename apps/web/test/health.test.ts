import { describe, expect, it, vi } from 'vitest';

import { createWebLivenessResponse, createWebReadinessResponse } from '../src/server/health.js';

describe('web health responses', () => {
  const now = new Date('2026-07-10T12:00:00.000Z');

  it('creates a structured liveness response', () => {
    expect(createWebLivenessResponse(now)).toEqual({
      service: 'bastion-web',
      status: 'live',
      timestamp: '2026-07-10T12:00:00.000Z',
    });
  });

  it('reports readiness when PostgreSQL is available', async () => {
    await expect(
      createWebReadinessResponse(vi.fn().mockResolvedValue(undefined), now),
    ).resolves.toEqual({
      dependencies: { postgres: 'up' },
      service: 'bastion-web',
      status: 'ready',
      timestamp: '2026-07-10T12:00:00.000Z',
    });
  });

  it('reports a safe readiness failure', async () => {
    const response = await createWebReadinessResponse(
      vi.fn().mockRejectedValue(new Error('database-credential-sentinel')),
      now,
    );

    expect(response).toEqual({
      dependencies: { postgres: 'down' },
      service: 'bastion-web',
      status: 'not_ready',
      timestamp: '2026-07-10T12:00:00.000Z',
    });
    expect(JSON.stringify(response)).not.toContain('database-credential-sentinel');
  });
});
