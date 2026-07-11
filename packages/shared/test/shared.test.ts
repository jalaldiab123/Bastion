import { describe, expect, it } from 'vitest';

import {
  createOrganizationInputSchema,
  developmentLoginInputSchema,
  environmentKeySchema,
} from '../src/index.js';

describe('shared Phase 2A validation', () => {
  it('normalizes development email and organization slugs', () => {
    expect(developmentLoginInputSchema.parse({ email: ' OWNER@BASTION.LOCAL ' }).email).toBe(
      'owner@bastion.local',
    );
    expect(createOrganizationInputSchema.parse({ name: ' Example ', slug: 'Example-Org' })).toEqual(
      {
        name: 'Example',
        slug: 'example-org',
      },
    );
  });

  it('rejects unsafe names and keys', () => {
    expect(() =>
      createOrganizationInputSchema.parse({ name: 'bad\nname', slug: 'valid-org' }),
    ).toThrow();
    expect(() => environmentKeySchema.parse('../escape')).toThrow();
  });
});
