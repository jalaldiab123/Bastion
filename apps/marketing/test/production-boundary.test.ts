import { describe, expect, it } from 'vitest';

import { GET as live } from '../src/app/api/health/live/route';
import { GET as ready } from '../src/app/api/health/ready/route';
import { validateMarketingProductionConfig } from '../src/lib/production-config';

describe('marketing production boundary', () => {
  it('validates distinct HTTPS production origins without exposing rejected values', () => {
    expect(
      validateMarketingProductionConfig({
        MARKETING_ORIGIN: 'https://bastion.example',
        NEXT_PUBLIC_BASTION_APP_URL: 'https://app.bastion.example',
        NODE_ENV: 'production',
      }),
    ).toEqual({
      appOrigin: 'https://app.bastion.example',
      marketingOrigin: 'https://bastion.example',
    });
    const sentinel = 'http://localhost:3002/marketing-origin-sentinel';
    try {
      validateMarketingProductionConfig({
        MARKETING_ORIGIN: sentinel,
        NEXT_PUBLIC_BASTION_APP_URL: 'https://app.bastion.example',
        NODE_ENV: 'production',
      });
      throw new Error('expected production configuration rejection');
    } catch (error) {
      expect(String(error)).toContain('MARKETING_ORIGIN');
      expect(String(error)).not.toContain(sentinel);
    }
    for (const marketingOrigin of [
      'https://127.0.0.1',
      'https://[::1]',
      'https://tenant.localhost',
    ]) {
      expect(() =>
        validateMarketingProductionConfig({
          MARKETING_ORIGIN: marketingOrigin,
          NEXT_PUBLIC_BASTION_APP_URL: 'https://app.bastion.example',
          NODE_ENV: 'production',
        }),
      ).toThrow('Invalid configuration for: MARKETING_ORIGIN');
    }
  });

  it('serves minimal no-store liveness and readiness responses', async () => {
    for (const response of [live(), ready()]) {
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toBe('no-store');
      const body = (await response.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(['service', 'status', 'timestamp']);
      expect(JSON.stringify(body)).not.toMatch(/database|environment|version|secret/iu);
    }
  });
});
