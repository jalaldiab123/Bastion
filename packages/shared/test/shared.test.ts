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
  BUILT_IN_PROTECTED_TELEMETRY_KEYS,
  createIncidentInputSchema,
  encodeHistoryCursor,
  historyCursorSchema,
  isProtectedTelemetryKey,
  normalizeTelemetryKey,
  updateTelemetryDataControlsInputSchema,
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

describe('Phase 8 bounded incident and telemetry contracts', () => {
  it('normalizes safe metadata keys and rejects Unicode-confusable or prototype keys', () => {
    expect(normalizeTelemetryKey(' Customer.Reference ')).toBe('customer_reference');
    expect(normalizeTelemetryKey('constructor')).toBeNull();
    expect(normalizeTelemetryKey('tоken')).toBeNull();
    expect(isProtectedTelemetryKey('Authorization Header')).toBe(true);
    expect(isProtectedTelemetryKey('oauth_token_value')).toBe(true);
    expect(BUILT_IN_PROTECTED_TELEMETRY_KEYS).toContain('api_key');
  });

  it('enforces bounded, non-overlapping data-control key collections', () => {
    const base = {
      approvalContextAllowedKeys: [],
      approvalContextBlockedKeys: [],
      approvalContextMode: 'allow_safe',
      environmentId: randomUUID(),
      expectedVersion: 0,
      externalReferenceMode: 'allow_safe',
      resultMetadataAllowedKeys: ['customer.reference'],
      resultMetadataBlockedKeys: ['internal.note'],
      resultMetadataMode: 'allowlist',
    } as const;
    expect(updateTelemetryDataControlsInputSchema.parse(base)).toMatchObject({
      resultMetadataAllowedKeys: ['customer_reference'],
      resultMetadataBlockedKeys: ['internal_note'],
    });
    expect(() =>
      updateTelemetryDataControlsInputSchema.parse({
        ...base,
        resultMetadataAllowedKeys: ['token'],
      }),
    ).toThrow();
    expect(() =>
      updateTelemetryDataControlsInputSchema.parse({
        ...base,
        resultMetadataAllowedKeys: ['oauth_token_value'],
      }),
    ).toThrow();
    expect(
      updateTelemetryDataControlsInputSchema.parse({
        ...base,
        resultMetadataAllowedKeys: Array.from({ length: 32 }, (_, index) => `field_${index}`),
      }).resultMetadataAllowedKeys,
    ).toHaveLength(32);
    expect(() =>
      updateTelemetryDataControlsInputSchema.parse({
        ...base,
        resultMetadataAllowedKeys: Array.from({ length: 33 }, (_, index) => `field_${index}`),
      }),
    ).toThrow();
    expect(() =>
      updateTelemetryDataControlsInputSchema.parse({
        ...base,
        resultMetadataAllowedKeys: ['same'],
        resultMetadataBlockedKeys: ['same'],
      }),
    ).toThrow();
  });

  it('accepts escaped plain incident text and rejects controls and oversize input', () => {
    expect(
      createIncidentInputSchema.parse({
        environmentId: '',
        severity: 'high',
        summary: '<script>alert(1)</script>',
        title: 'Review payment action',
      }).environmentId,
    ).toBeNull();
    expect(() =>
      createIncidentInputSchema.parse({
        environmentId: '',
        severity: 'high',
        summary: 'bad\u0000summary',
        title: 'Review payment action',
      }),
    ).toThrow();
    expect(() =>
      createIncidentInputSchema.parse({
        environmentId: '',
        severity: 'high',
        summary: 's'.repeat(4_000),
        title: 't'.repeat(160),
      }),
    ).not.toThrow();
    expect(() =>
      createIncidentInputSchema.parse({
        environmentId: '',
        severity: 'high',
        summary: 's'.repeat(4_001),
        title: 't'.repeat(161),
      }),
    ).toThrow();
  });

  it('round-trips a bounded opaque history cursor and rejects malformed cursors', () => {
    const cursor = encodeHistoryCursor({
      id: randomUUID(),
      receivedAt: new Date('2026-07-15T10:00:00.000Z'),
    });
    expect(historyCursorSchema.parse(cursor).receivedAt.toISOString()).toBe(
      '2026-07-15T10:00:00.000Z',
    );
    expect(() => historyCursorSchema.parse('not-a-cursor')).toThrow();
    expect(() => historyCursorSchema.parse('x'.repeat(257))).toThrow();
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
