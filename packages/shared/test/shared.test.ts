import { randomUUID } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  activityPageSchema,
  addMembershipInputSchema,
  createOrganizationInputSchema,
  developmentLoginInputSchema,
  environmentKeySchema,
  createAgentInputSchema,
  issueAgentCredentialInputSchema,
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

describe('shared Phase 3 validation', () => {
  it('normalizes agent keys and bounded optional descriptions', () => {
    expect(
      createAgentInputSchema.parse({
        description: '  Synthetic agent  ',
        displayName: 'Invoice simulator',
        environmentId: randomUUID(),
        key: ' Invoice-Agent ',
      }),
    ).toMatchObject({ description: 'Synthetic agent', key: 'invoice-agent' });
    expect(
      createAgentInputSchema.parse({
        description: '',
        displayName: 'Invoice simulator',
        environmentId: randomUUID(),
        key: 'invoice-agent',
      }).description,
    ).toBeNull();
  });

  it('rejects unsafe agent fields and parses optional RFC3339 expiration', () => {
    expect(() =>
      createAgentInputSchema.parse({
        description: 'bad\nvalue',
        displayName: 'Agent',
        environmentId: randomUUID(),
        key: 'valid-agent',
      }),
    ).toThrow();
    expect(
      issueAgentCredentialInputSchema.parse({
        agentId: randomUUID(),
        expiresAt: '2027-01-01T00:00:00.000Z',
        label: 'Primary credential',
      }).expiresAt,
    ).toBeInstanceOf(Date);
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
