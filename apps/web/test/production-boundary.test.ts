import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';

import { clearedSessionCookieOptions, sessionCookieOptions } from '@bastion/auth';

import { proxy } from '../src/proxy';
import { createWebReadinessResponse } from '../src/server/health';

describe('private web production boundary', () => {
  it('keeps production session cookies secure with matching clear attributes', () => {
    expect(sessionCookieOptions('production')).toEqual({
      httpOnly: true,
      maxAge: 28_800,
      path: '/',
      sameSite: 'lax',
      secure: true,
    });
    expect(clearedSessionCookieOptions('production')).toEqual({
      ...sessionCookieOptions('production'),
      maxAge: 0,
    });
  });

  it('removes readiness before shutdown without exposing dependency details', async () => {
    const response = await createWebReadinessResponse(
      async () => undefined,
      new Date('2026-07-17T00:00:00.000Z'),
      () => false,
    );
    expect(response).toEqual({
      dependencies: { postgres: 'down' },
      service: 'bastion-web',
      status: 'not_ready',
      timestamp: '2026-07-17T00:00:00.000Z',
    });
  });

  it('rejects an unexpected production Host without echoing it', async () => {
    const previousNodeEnvironment = process.env.NODE_ENV;
    const previousOrigin = process.env.WEB_ORIGIN;
    process.env.NODE_ENV = 'production';
    process.env.WEB_ORIGIN = 'https://app.bastion.example';
    try {
      const rejected = proxy(
        new NextRequest('https://app.bastion.example/app', {
          headers: { host: 'attacker.example' },
        }),
      );
      expect(rejected.status).toBe(400);
      expect(await rejected.text()).not.toContain('attacker.example');
    } finally {
      if (previousNodeEnvironment === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnvironment;
      if (previousOrigin === undefined) delete process.env.WEB_ORIGIN;
      else process.env.WEB_ORIGIN = previousOrigin;
    }
  });
});
