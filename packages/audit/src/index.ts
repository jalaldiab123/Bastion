export const PHASE_2A_EVENT_TYPES = [
  'auth.development_login_succeeded',
  'auth.development_login_failed',
  'session.revoked',
  'user.disabled',
  'organization.created',
  'membership.added',
  'environment.created',
  'session.active_organization_changed',
] as const;

export type Phase2AAuditEventType = (typeof PHASE_2A_EVENT_TYPES)[number];
export type AuditActorType = 'anonymous' | 'system' | 'user';
export type AuditOutcome = 'failure' | 'success';
export type SafeAuditMetadata = Readonly<Record<string, boolean | number | string | null>>;

const FORBIDDEN_METADATA_KEY =
  /(api.?key|authorization|body|connection.?string|cookie|credential|database.?url|email|header|password|private.?key|secret|session|token)/iu;

export function createSafeAuditMetadata(
  values: Record<string, boolean | number | string | null>,
): SafeAuditMetadata {
  for (const [key, value] of Object.entries(values)) {
    if (FORBIDDEN_METADATA_KEY.test(key)) throw new Error('Forbidden audit metadata key');
    if (typeof value === 'string' && value.length > 128) throw new Error('Audit metadata too long');
  }
  return Object.freeze({ ...values });
}

export type AuditEventInput = Readonly<{
  actorType: AuditActorType;
  actorUserId?: string;
  eventType: Phase2AAuditEventType;
  eventId: string;
  metadata: SafeAuditMetadata;
  occurredAt: Date;
  organizationId?: string;
  outcome: AuditOutcome;
  reasonCode?: string;
  requestId?: string;
  targetId?: string;
  targetType: string;
}>;
