import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  activityPageSchema,
  addMembershipInputSchema,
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

describe('shared Checkpoint 2B validation', () => {
  it('accepts only bounded administrative activity pages', () => {
    expect(activityPageSchema.parse(undefined)).toBe(1);
    expect(activityPageSchema.parse('100')).toBe(100);
    expect(() => activityPageSchema.parse('0')).toThrow();
    expect(() => activityPageSchema.parse('101')).toThrow();
  });

  it('rejects unknown roles and non-opaque member identifiers', () => {
    expect(() =>
      addMembershipInputSchema.parse({ role: 'super_admin', userId: randomUUID() }),
    ).toThrow();
    expect(() =>
      addMembershipInputSchema.parse({ role: 'viewer', userId: 'other-tenant' }),
    ).toThrow();
  });
});
