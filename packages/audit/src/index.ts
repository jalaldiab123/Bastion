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

export const CHECKPOINT_2B_EVENT_TYPES = [
  'organization.updated',
  'membership.role_changed',
  'membership.deactivated',
  'membership.reactivated',
  'environment.updated',
  'environment.disabled',
  'environment.reactivated',
] as const;

export const PHASE_3_EVENT_TYPES = [
  'agent.created',
  'agent.updated',
  'agent.disabled',
  'agent.reactivated',
  'agent.credential_issued',
  'agent.credential_revoked',
] as const;

export const PHASE_4_EVENT_TYPES = [
  'policy.created',
  'policy.updated',
  'policy.draft_created',
  'policy.draft_updated',
  'policy.version_published',
  'policy.version_activated',
  'policy.archived',
  'policy.reactivated',
] as const;

export const PHASE_8_EVENT_TYPES = [
  'incident.created',
  'incident.note_added',
  'incident.status_changed',
  'incident.severity_changed',
  'incident.action_linked',
  'data_controls.updated',
] as const;

export const PHASE_9_2_EVENT_TYPES = [
  'auth.password_login_succeeded',
  'auth.password_login_failed',
  'auth.password_reset_completed',
  'auth.password_changed',
  'auth.mfa_enabled',
  'auth.mfa_disabled',
  'auth.mfa_recovery_regenerated',
  'auth.recovery_code_used',
  'invitation.created',
  'invitation.resent',
  'invitation.revoked',
  'invitation.accepted',
] as const;

export const ADMINISTRATIVE_EVENT_TYPES = [
  ...PHASE_2A_EVENT_TYPES,
  ...CHECKPOINT_2B_EVENT_TYPES,
  ...PHASE_3_EVENT_TYPES,
  ...PHASE_4_EVENT_TYPES,
  ...PHASE_8_EVENT_TYPES,
  ...PHASE_9_2_EVENT_TYPES,
] as const;
export type AdministrativeAuditEventType = (typeof ADMINISTRATIVE_EVENT_TYPES)[number];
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

const EVENT_METADATA_KEYS = Object.freeze({
  'auth.development_login_succeeded': [],
  'auth.development_login_failed': [],
  'session.revoked': [],
  'user.disabled': [],
  'organization.created': [],
  'organization.updated': ['changedField'],
  'membership.added': ['role'],
  'membership.role_changed': ['currentRole', 'previousRole'],
  'membership.deactivated': ['previousStatus', 'role'],
  'membership.reactivated': ['previousStatus', 'role'],
  'environment.created': ['environmentType'],
  'environment.updated': ['changedField'],
  'environment.disabled': ['environmentType', 'previousStatus'],
  'environment.reactivated': ['environmentType', 'previousStatus'],
  'session.active_organization_changed': [],
  'agent.created': ['environmentId'],
  'agent.updated': ['descriptionChanged', 'displayNameChanged'],
  'agent.disabled': ['previousStatus', 'revokedCount'],
  'agent.reactivated': ['previousStatus'],
  'agent.credential_issued': ['agentId', 'expiresAt', 'publicPrefix'],
  'agent.credential_revoked': ['agentId', 'publicPrefix'],
  'policy.created': ['environmentId', 'policyKey', 'versionNumber', 'draftRevision'],
  'policy.updated': ['descriptionChanged', 'displayNameChanged'],
  'policy.draft_created': ['versionNumber', 'draftRevision'],
  'policy.draft_updated': ['versionNumber', 'draftRevision'],
  'policy.version_published': ['versionNumber', 'draftRevision'],
  'policy.version_activated': ['previousVersionNumber', 'newVersionNumber'],
  'policy.archived': ['previousStatus'],
  'policy.reactivated': ['previousStatus'],
  'incident.created': ['environmentScoped', 'severity'],
  'incident.note_added': ['incidentEventId'],
  'incident.status_changed': ['previousStatus', 'newStatus'],
  'incident.severity_changed': ['previousSeverity', 'newSeverity'],
  'incident.action_linked': ['governedActionId', 'incidentEventId'],
  'data_controls.updated': [
    'environmentId',
    'version',
    'externalReferenceMode',
    'resultMetadataMode',
    'approvalContextMode',
    'resultAllowedCount',
    'resultBlockedCount',
    'approvalAllowedCount',
    'approvalBlockedCount',
  ],
  'auth.password_login_succeeded': ['authenticationMethod'],
  'auth.password_login_failed': [],
  'auth.password_reset_completed': [],
  'auth.password_changed': [],
  'auth.mfa_enabled': [],
  'auth.mfa_disabled': [],
  'auth.mfa_recovery_regenerated': [],
  'auth.recovery_code_used': [],
  'invitation.created': ['role', 'source'],
  'invitation.resent': ['role'],
  'invitation.revoked': ['role'],
  'invitation.accepted': ['role'],
} satisfies Readonly<Record<AdministrativeAuditEventType, readonly string[]>>);

export function createAdministrativeAuditMetadata(
  eventType: AdministrativeAuditEventType,
  values: Record<string, boolean | number | string | null>,
): SafeAuditMetadata {
  const allowedKeys = EVENT_METADATA_KEYS[eventType] as readonly string[];
  for (const key of Object.keys(values)) {
    if (!allowedKeys.includes(key)) throw new Error('Unexpected audit metadata key');
  }
  return createSafeAuditMetadata(values);
}

export const ADMINISTRATIVE_EVENT_LABELS = Object.freeze({
  'auth.development_login_succeeded': 'Signed in',
  'auth.development_login_failed': 'Sign-in failed',
  'session.revoked': 'Session revoked',
  'user.disabled': 'User disabled',
  'organization.created': 'Organization created',
  'organization.updated': 'Organization updated',
  'membership.added': 'Member added',
  'membership.role_changed': 'Member role changed',
  'membership.deactivated': 'Membership disabled',
  'membership.reactivated': 'Membership reactivated',
  'environment.created': 'Environment created',
  'environment.updated': 'Environment updated',
  'environment.disabled': 'Environment disabled',
  'environment.reactivated': 'Environment reactivated',
  'session.active_organization_changed': 'Active organization changed',
  'agent.created': 'Agent registered',
  'agent.updated': 'Agent metadata updated',
  'agent.disabled': 'Agent disabled',
  'agent.reactivated': 'Agent reactivated',
  'agent.credential_issued': 'Agent credential issued',
  'agent.credential_revoked': 'Agent credential revoked',
  'policy.created': 'Policy created',
  'policy.updated': 'Policy metadata updated',
  'policy.draft_created': 'Policy draft created',
  'policy.draft_updated': 'Policy draft updated',
  'policy.version_published': 'Policy version published',
  'policy.version_activated': 'Policy version activated',
  'policy.archived': 'Policy archived',
  'policy.reactivated': 'Policy reactivated',
  'incident.created': 'Incident created',
  'incident.note_added': 'Incident note added',
  'incident.status_changed': 'Incident status changed',
  'incident.severity_changed': 'Incident severity changed',
  'incident.action_linked': 'Governed action linked to incident',
  'data_controls.updated': 'Telemetry data controls updated',
  'auth.password_login_succeeded': 'Signed in with password',
  'auth.password_login_failed': 'Password sign-in failed',
  'auth.password_reset_completed': 'Password reset completed',
  'auth.password_changed': 'Password changed',
  'auth.mfa_enabled': 'MFA enabled',
  'auth.mfa_disabled': 'MFA disabled',
  'auth.mfa_recovery_regenerated': 'MFA recovery codes regenerated',
  'auth.recovery_code_used': 'Recovery code used',
  'invitation.created': 'Invitation created',
  'invitation.resent': 'Invitation resent',
  'invitation.revoked': 'Invitation revoked',
  'invitation.accepted': 'Invitation accepted',
} satisfies Readonly<Record<AdministrativeAuditEventType, string>>);

export function isAdministrativeEventType(value: string): value is AdministrativeAuditEventType {
  return (ADMINISTRATIVE_EVENT_TYPES as readonly string[]).includes(value);
}

export type AuditEventInput = Readonly<{
  actorType: AuditActorType;
  actorUserId?: string;
  eventType: AdministrativeAuditEventType;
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
