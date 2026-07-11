import { describe, expect, it } from 'vitest';

import { createSafeAuditMetadata } from '../src/index.js';

describe('Phase 2A audit metadata', () => {
  it('accepts small allowlisted scalar values', () => {
    expect(createSafeAuditMetadata({ role: 'owner', synthetic: true })).toEqual({
      role: 'owner',
      synthetic: true,
    });
  });

  it.each([
    'apiKey',
    'authorization',
    'cookie',
    'databaseUrl',
    'email',
    'password',
    'privateKey',
    'requestBody',
    'requestHeaders',
    'sessionId',
    'token',
  ])('rejects forbidden metadata key %s', (key) => {
    expect(() => createSafeAuditMetadata({ [key]: 'sentinel' })).toThrow(
      'Forbidden audit metadata key',
    );
  });
});
