import { describe, expect, it } from 'vitest';

import { createAdministrativeAuditMetadata, createSafeAuditMetadata } from '../src/index.js';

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

describe('administrative event metadata', () => {
  it('accepts only the event-specific metadata contract', () => {
    expect(
      createAdministrativeAuditMetadata('membership.role_changed', {
        currentRole: 'operator',
        previousRole: 'viewer',
      }),
    ).toEqual({ currentRole: 'operator', previousRole: 'viewer' });
    expect(() =>
      createAdministrativeAuditMetadata('membership.role_changed', { unexpected: 'value' }),
    ).toThrow('Unexpected audit metadata key');
  });

  it('allows only safe Phase 3 agent and public-prefix metadata', () => {
    expect(
      createAdministrativeAuditMetadata('agent.credential_issued', {
        agentId: '20000000-0000-4000-8000-000000000001',
        expiresAt: null,
        publicPrefix: 'bst_agent_v1.30000000-0000-4000-8000-000000000001',
      }),
    ).toEqual({
      agentId: '20000000-0000-4000-8000-000000000001',
      expiresAt: null,
      publicPrefix: 'bst_agent_v1.30000000-0000-4000-8000-000000000001',
    });
    expect(() =>
      createAdministrativeAuditMetadata('agent.credential_issued', {
        rawToken: 'synthetic-secret',
      }),
    ).toThrow('Unexpected audit metadata key');
  });

  it('allows the non-sensitive agent-disable revocation count', () => {
    expect(
      createAdministrativeAuditMetadata('agent.disabled', {
        previousStatus: 'active',
        revokedCount: 2,
      }),
    ).toEqual({ previousStatus: 'active', revokedCount: 2 });
  });

  it('allows only bounded Phase 4 policy metadata and rejects documents', () => {
    expect(
      createAdministrativeAuditMetadata('policy.version_published', {
        draftRevision: 3,
        versionNumber: 2,
      }),
    ).toEqual({ draftRevision: 3, versionNumber: 2 });
    expect(() =>
      createAdministrativeAuditMetadata('policy.version_published', {
        document: '{"secret":"sentinel"}',
      }),
    ).toThrow('Unexpected audit metadata key');
  });

  it('allows no metadata for organization switching', () => {
    expect(createAdministrativeAuditMetadata('session.active_organization_changed', {})).toEqual(
      {},
    );
    expect(() =>
      createAdministrativeAuditMetadata('session.active_organization_changed', {
        organizationName: 'Hidden',
      }),
    ).toThrow('Unexpected audit metadata key');
  });

  it('does not accept customer-controlled display values for update events', () => {
    expect(
      createAdministrativeAuditMetadata('organization.updated', {
        changedField: 'display_name',
      }),
    ).toEqual({ changedField: 'display_name' });
    expect(() =>
      createAdministrativeAuditMetadata('organization.updated', {
        currentName: 'customer-controlled-value',
      }),
    ).toThrow('Unexpected audit metadata key');
  });

  it('keeps Phase 8 incident text and metadata key lists out of administrative events', () => {
    expect(
      createAdministrativeAuditMetadata('incident.status_changed', {
        newStatus: 'resolved',
        previousStatus: 'investigating',
      }),
    ).toEqual({ newStatus: 'resolved', previousStatus: 'investigating' });
    expect(() =>
      createAdministrativeAuditMetadata('incident.note_added', {
        note: 'sensitive investigation detail',
      }),
    ).toThrow('Unexpected audit metadata key');
    expect(() =>
      createAdministrativeAuditMetadata('data_controls.updated', {
        allowedKeys: 'customer_reference',
      }),
    ).toThrow('Unexpected audit metadata key');
    expect(
      createAdministrativeAuditMetadata('incident.action_linked', {
        governedActionId: '20000000-0000-4000-8000-000000000001',
        incidentEventId: '30000000-0000-4000-8000-000000000001',
      }),
    ).toEqual({
      governedActionId: '20000000-0000-4000-8000-000000000001',
      incidentEventId: '30000000-0000-4000-8000-000000000001',
    });
  });
});
