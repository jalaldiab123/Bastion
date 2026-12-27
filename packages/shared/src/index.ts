import { z } from 'zod';

export * from './phase8.js';

export const USER_STATUSES = ['pending_verification', 'active', 'disabled'] as const;
export const ORGANIZATION_STATUSES = ['pending', 'active', 'disabled'] as const;
export const MEMBERSHIP_ROLES = ['owner', 'admin', 'security_admin', 'operator', 'viewer'] as const;
export const MEMBERSHIP_STATUSES = ['active', 'inactive'] as const;
export const ENVIRONMENT_TYPES = ['sandbox', 'staging', 'production', 'custom'] as const;
export const ENVIRONMENT_STATUSES = ['active', 'disabled'] as const;
export const AGENT_STATUSES = ['active', 'disabled'] as const;
export const POLICY_STATUSES = ['active', 'archived'] as const;
export const POLICY_VERSION_STATUSES = ['draft', 'published'] as const;
export const AUTHORIZATION_DECISION_EFFECTS = ['allow', 'deny', 'approval_required'] as const;
export const APPROVAL_EFFECTIVE_STATUSES = ['pending', 'approved', 'rejected', 'expired'] as const;
export const APPROVAL_RESOLUTION_OUTCOMES = ['approved', 'rejected'] as const;
export const EXECUTION_OUTCOMES = ['succeeded', 'failed'] as const;
export const AGENT_CREDENTIAL_SCOPES = ['agent', 'executor'] as const;
export const EXECUTION_AUTHORIZATION_STATUSES = [
  'issued',
  'redeemed',
  'succeeded',
  'failed',
  'expired',
  'rejected',
] as const;
export const EXECUTION_STATUSES = ['started', ...EXECUTION_OUTCOMES] as const;
export const HUMAN_AUTHENTICATION_METHODS = [
  'development',
  'password',
  'password_mfa',
  'password_recovery',
] as const;
export const HUMAN_TOKEN_STATES = ['active', 'consumed', 'revoked'] as const;
export const HUMAN_INVITATION_SOURCES = ['bootstrap', 'member'] as const;
export const HUMAN_PRE_AUTH_CHALLENGE_TYPES = [
  'mfa_login',
  'invitation_exchange',
  'password_reset_exchange',
  'verification_exchange',
] as const;
export const HUMAN_AUTH_RATE_SCOPES = [
  'login_account',
  'login_network',
  'mfa_challenge',
  'recovery_code',
  'forgot_password_account',
  'forgot_password_network',
  'password_reset',
  'verification_resend',
  'invitation_manage',
  'invitation_accept',
] as const;
export const HUMAN_SESSION_REVOCATION_REASONS = [
  'logout',
  'user_revoked',
  'revoke_all',
  'password_reset',
  'password_change',
  'mfa_change',
  'account_disabled',
  'membership_disabled',
  'rotation',
] as const;

export type UserStatus = (typeof USER_STATUSES)[number];
export type OrganizationStatus = (typeof ORGANIZATION_STATUSES)[number];
export type Role = (typeof MEMBERSHIP_ROLES)[number];
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];
export type EnvironmentType = (typeof ENVIRONMENT_TYPES)[number];
export type EnvironmentStatus = (typeof ENVIRONMENT_STATUSES)[number];
export type AgentStatus = (typeof AGENT_STATUSES)[number];
export type PolicyStatus = (typeof POLICY_STATUSES)[number];
export type PolicyVersionStatus = (typeof POLICY_VERSION_STATUSES)[number];
export type AuthorizationDecisionEffect = (typeof AUTHORIZATION_DECISION_EFFECTS)[number];
export type ApprovalEffectiveStatus = (typeof APPROVAL_EFFECTIVE_STATUSES)[number];
export type ApprovalResolutionOutcome = (typeof APPROVAL_RESOLUTION_OUTCOMES)[number];
export type ExecutionOutcome = (typeof EXECUTION_OUTCOMES)[number];
export type AgentCredentialScope = (typeof AGENT_CREDENTIAL_SCOPES)[number];
export type ExecutionAuthorizationStatus = (typeof EXECUTION_AUTHORIZATION_STATUSES)[number];
export type ExecutionStatus = (typeof EXECUTION_STATUSES)[number];
export type HumanAuthenticationMethod = (typeof HUMAN_AUTHENTICATION_METHODS)[number];
export type HumanAuthRateScope = (typeof HUMAN_AUTH_RATE_SCOPES)[number];
export type HumanInvitationSource = (typeof HUMAN_INVITATION_SOURCES)[number];
export type HumanPreAuthChallengeType = (typeof HUMAN_PRE_AUTH_CHALLENGE_TYPES)[number];
export type HumanSessionRevocationReason = (typeof HUMAN_SESSION_REVOCATION_REASONS)[number];

function containsAsciiControlCharacter(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint !== undefined && (codePoint <= 31 || codePoint === 127)) return true;
  }
  return false;
}

const safeDisplayText = z
  .string()
  .trim()
  .min(1)
  .refine((value) => !containsAsciiControlCharacter(value), 'must not contain control characters');

export const opaqueIdSchema = z.uuid();
export const normalizedEmailSchema = z.string().trim().toLowerCase().email().max(320);
export const displayNameSchema = safeDisplayText.max(120);
export const organizationNameSchema = safeDisplayText.min(2).max(120);
export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(63)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u);
export const environmentNameSchema = safeDisplayText.max(120);
export const environmentKeySchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(2)
  .max(63)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u);

export const roleSchema = z.enum(MEMBERSHIP_ROLES);
export const membershipStatusSchema = z.enum(MEMBERSHIP_STATUSES);
export const environmentTypeSchema = z.enum(ENVIRONMENT_TYPES);
export const environmentStatusSchema = z.enum(ENVIRONMENT_STATUSES);
export const agentStatusSchema = z.enum(AGENT_STATUSES);
export const agentKeySchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(63)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u);
export const agentDisplayNameSchema = safeDisplayText.max(120);
export const agentDescriptionSchema = z.union([
  z.null(),
  z
    .string()
    .trim()
    .max(500)
    .refine((value) => !containsAsciiControlCharacter(value), 'must not contain control characters')
    .transform((value) => (value.length === 0 ? null : value)),
]);
export const agentCredentialLabelSchema = safeDisplayText.max(120);
export const agentCredentialExpirationSchema = z.union([
  z.literal('').transform(() => null),
  z.null(),
  z.date(),
  z.iso.datetime({ offset: true }).transform((value) => new Date(value)),
]);
export const policyKeySchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3)
  .max(63)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])$/u);
export const policyDisplayNameSchema = safeDisplayText.max(120);
export const policyDescriptionSchema = z.union([
  z.null(),
  z
    .string()
    .trim()
    .max(500)
    .refine((value) => !containsAsciiControlCharacter(value), 'must not contain control characters')
    .transform((value) => (value.length === 0 ? null : value)),
]);

export const developmentLoginInputSchema = z.object({ email: normalizedEmailSchema });
export const createOrganizationInputSchema = z.object({
  name: organizationNameSchema,
  slug: slugSchema,
});
export const switchOrganizationInputSchema = z.object({ organizationId: opaqueIdSchema });
export const updateOrganizationInputSchema = z.object({ name: organizationNameSchema });
export const addMembershipInputSchema = z.object({
  role: roleSchema,
  userId: opaqueIdSchema,
});
export const updateMembershipRoleInputSchema = z.object({
  membershipId: opaqueIdSchema,
  role: roleSchema,
});
export const updateMembershipStatusInputSchema = z.object({
  membershipId: opaqueIdSchema,
  status: membershipStatusSchema,
});
export const createEnvironmentInputSchema = z.object({
  key: environmentKeySchema,
  name: environmentNameSchema,
  type: environmentTypeSchema,
});
export const updateEnvironmentInputSchema = z.object({
  environmentId: opaqueIdSchema,
  name: environmentNameSchema,
});
export const updateEnvironmentStatusInputSchema = z.object({
  environmentId: opaqueIdSchema,
  status: environmentStatusSchema,
});
export const createAgentInputSchema = z.object({
  description: agentDescriptionSchema,
  displayName: agentDisplayNameSchema,
  environmentId: opaqueIdSchema,
  key: agentKeySchema,
});
export const updateAgentInputSchema = z.object({
  agentId: opaqueIdSchema,
  description: agentDescriptionSchema,
  displayName: agentDisplayNameSchema,
});
export const updateAgentStatusInputSchema = z.object({
  agentId: opaqueIdSchema,
  status: agentStatusSchema,
});
export const issueAgentCredentialInputSchema = z.object({
  agentId: opaqueIdSchema,
  credentialScope: z.enum(AGENT_CREDENTIAL_SCOPES).default('agent'),
  expiresAt: agentCredentialExpirationSchema,
  label: agentCredentialLabelSchema,
});
export const revokeAgentCredentialInputSchema = z.object({
  agentId: opaqueIdSchema,
  credentialId: opaqueIdSchema,
});
export const createPolicyInputSchema = z.object({
  description: policyDescriptionSchema,
  displayName: policyDisplayNameSchema,
  environmentId: opaqueIdSchema,
  key: policyKeySchema,
});
export const updatePolicyInputSchema = z.object({
  description: policyDescriptionSchema,
  displayName: policyDisplayNameSchema,
  policyId: opaqueIdSchema,
});
export const policyIdInputSchema = z.object({ policyId: opaqueIdSchema });
export const policyVersionInputSchema = z.object({
  policyId: opaqueIdSchema,
  versionId: opaqueIdSchema,
});
export const updatePolicyDraftInputSchema = z.object({
  document: z.string().min(1).max(131_072),
  expectedRevision: z.coerce.number().int().min(1).max(2_147_483_647),
  policyId: opaqueIdSchema,
  versionId: opaqueIdSchema,
});
export const publishPolicyVersionInputSchema = z.object({
  expectedRevision: z.coerce.number().int().min(1).max(2_147_483_647),
  policyId: opaqueIdSchema,
  versionId: opaqueIdSchema,
});
export const simulatePolicyInputSchema = z.object({
  action: z.string().min(1).max(64),
  agentId: opaqueIdSchema,
  attributes: z.string().min(1).max(65_536),
  environmentId: opaqueIdSchema,
  resourceType: z.string().max(64).optional(),
  tool: z.string().min(1).max(64),
});
export const authorizationIdentifierSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9._-]*$/u);
export const approvalContextSchema = z
  .record(
    z
      .string()
      .min(1)
      .max(64)
      .refine(
        (value) =>
          !containsAsciiControlCharacter(value) &&
          value !== '__proto__' &&
          value !== 'constructor' &&
          value !== 'prototype',
        'invalid approval context key',
      ),
    z.union([
      z
        .string()
        .max(256)
        .refine((value) => !containsAsciiControlCharacter(value), 'invalid approval context value'),
      z.boolean(),
      z.number().finite().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
      z.null(),
    ]),
  )
  .superRefine((value, context) => {
    const keys = Object.keys(value);
    if (keys.length > 16) {
      context.addIssue({ code: 'custom', message: 'approval context has too many properties' });
    }
    const canonical = `{${keys
      .sort()
      .map((key) => `${JSON.stringify(key)}:${JSON.stringify(value[key])}`)
      .join(',')}}`;
    if (Buffer.byteLength(canonical, 'utf8') > 4 * 1_024) {
      context.addIssue({ code: 'custom', message: 'approval context is oversized' });
    }
  });

export const authorizationRequestSchema = z.strictObject({
  action: authorizationIdentifierSchema,
  approvalContext: approvalContextSchema.optional(),
  attributes: z.record(z.string(), z.unknown()).default({}),
  resourceType: authorizationIdentifierSchema.optional(),
  schemaVersion: z.literal(1),
  tool: authorizationIdentifierSchema,
});
export const authorizationDecisionPageSchema = z.coerce.number().int().min(1).max(100).default(1);

export type AuthorizationRequestInput = z.infer<typeof authorizationRequestSchema>;
export type ApprovalContext = NonNullable<AuthorizationRequestInput['approvalContext']>;
const authorizationEvidenceHashSchema = z.string().regex(/^[a-f0-9]{64}$/u);
const authorizationReasonCodeSchema = z.string().regex(/^[A-Z][A-Z0-9_]{2,63}$/u);
export const authorizationPolicySnapshotItemSchema = z.strictObject({
  documentHash: authorizationEvidenceHashSchema,
  policyId: opaqueIdSchema,
  policyKey: policyKeySchema,
  policyVersion: z.number().int().positive(),
  policyVersionId: opaqueIdSchema,
});
export const authorizationMatchedRuleSchema = z.strictObject({
  effect: z.enum(AUTHORIZATION_DECISION_EFFECTS),
  policyId: opaqueIdSchema,
  policyKey: policyKeySchema,
  policyVersion: z.number().int().positive(),
  policyVersionId: opaqueIdSchema,
  reasonCode: authorizationReasonCodeSchema,
  ruleKey: policyKeySchema,
});
export const authorizationPolicySnapshotSchema = z
  .array(authorizationPolicySnapshotItemSchema)
  .max(32);
export const authorizationMatchedRulesSchema = z.array(authorizationMatchedRuleSchema).max(1_024);

export type AuthorizationPolicySnapshotItem = z.infer<typeof authorizationPolicySnapshotItemSchema>;
export type AuthorizationMatchedRule = z.infer<typeof authorizationMatchedRuleSchema>;
export type AuthorizationResponseApproval = Readonly<{
  approvalRequestId: string;
  expiresAt: string | null;
  status: ApprovalEffectiveStatus;
  statusPath: string;
}>;

export type AuthorizationDecisionResponse = Readonly<{
  approval?: AuthorizationResponseApproval;
  decidedAt: string;
  decisionId: string;
  defaulted: boolean;
  effect: AuthorizationDecisionEffect;
  engineVersion: string;
  idempotentReplay: boolean;
  matchedRules: readonly AuthorizationMatchedRule[];
  reasonCode: string;
  requestId: string;
  schemaVersion: 2;
  systemFailure: boolean;
}>;
export type ApprovalStatusResponse = Readonly<{
  approvalRequestId: string;
  authorizationDecisionId: string;
  authorizationRequestId: string;
  createdAt: string;
  pendingExpiresAt: string;
  reasonCode?: 'REJECTED_BY_HUMAN';
  resolvedAt: string | null;
  schemaVersion: 1;
  status: ApprovalEffectiveStatus;
  validUntil: string | null;
}>;
export const approvalPageSchema = z.coerce.number().int().min(1).max(100).default(1);
export const approvalStatusFilterSchema = z.enum(APPROVAL_EFFECTIVE_STATUSES).optional();
export const approvalResolutionNoteSchema = z.union([
  z.null(),
  z
    .string()
    .trim()
    .max(500)
    .refine((value) => !containsAsciiControlCharacter(value), 'must not contain control characters')
    .transform((value) => (value.length === 0 ? null : value)),
]);
export const executionOutcomeSchema = z.enum(EXECUTION_OUTCOMES);
export const executionStatusSchema = z.enum(EXECUTION_STATUSES);
export const executionExternalReferenceSchema = z
  .string()
  .transform((value) => value.normalize('NFC').trim())
  .pipe(
    z
      .string()
      .min(1)
      .max(128)
      .refine(
        (value) => !containsAsciiControlCharacter(value),
        'must not contain control characters',
      ),
  );
export const executionResultCodeSchema = z
  .string()
  .min(3)
  .max(64)
  .regex(/^[A-Z][A-Z0-9_]{2,63}$/u);
const executionMetadataKeySchema = z
  .string()
  .min(1)
  .max(64)
  .refine(
    (value) =>
      !containsAsciiControlCharacter(value) &&
      value !== '__proto__' &&
      value !== 'constructor' &&
      value !== 'prototype',
    'invalid result metadata key',
  );
const executionMetadataValueSchema = z.union([
  z
    .string()
    .max(256)
    .refine((value) => !containsAsciiControlCharacter(value), 'invalid result metadata value'),
  z.boolean(),
  z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
  z.null(),
]);
export const executionResultMetadataSchema = z
  .record(executionMetadataKeySchema, executionMetadataValueSchema)
  .superRefine((value, context) => {
    const keys = Object.keys(value);
    if (keys.length > 16) {
      context.addIssue({ code: 'custom', message: 'result metadata has too many properties' });
    }
    const canonical = `{${keys
      .sort()
      .map((key) => `${JSON.stringify(key)}:${JSON.stringify(value[key])}`)
      .join(',')}}`;
    if (Buffer.byteLength(canonical, 'utf8') > 4 * 1_024) {
      context.addIssue({ code: 'custom', message: 'result metadata is oversized' });
    }
  });
export const executionStartRequestSchema = z.strictObject({
  authorizationDecisionId: opaqueIdSchema,
  externalReference: executionExternalReferenceSchema.optional(),
  schemaVersion: z.literal(1),
});
export const executionResultRequestSchema = z.strictObject({
  outcome: executionOutcomeSchema,
  resultCode: executionResultCodeSchema.optional(),
  resultMetadata: executionResultMetadataSchema.optional(),
  schemaVersion: z.literal(1),
});
export const executionPageSchema = z.coerce.number().int().min(1).max(100).default(1);

/**
 * Phase C enforced-execution (PEP) contracts.
 * Authorization (PDP) and approval (human) remain distinct from
 * execution authorization: a short-lived opaque reference is issued
 * for an allowed/approved decision, redeemed single-use by an
 * executor-scoped credential after digest re-verification, then
 * completed by the same executor with the simulated outcome.
 */
export const executionAuthorizationIssueRequestSchema = z.strictObject({
  authorizationDecisionId: opaqueIdSchema,
  externalReference: executionExternalReferenceSchema.optional(),
  schemaVersion: z.literal(1),
});
export const executionAuthorizationRedeemRequestSchema = z.strictObject({
  action: authorizationIdentifierSchema,
  approvalContext: approvalContextSchema.optional(),
  attributes: z.record(z.string(), z.unknown()),
  reference: z
    .string()
    .min(32)
    .max(256)
    .regex(/^[A-Za-z0-9_-]+$/u),
  resourceType: authorizationIdentifierSchema.optional(),
  schemaVersion: z.literal(1),
  tool: authorizationIdentifierSchema,
});
export const executionAuthorizationCompleteRequestSchema = z.strictObject({
  outcome: executionOutcomeSchema,
  resultCode: executionResultCodeSchema.optional(),
  resultMetadata: executionResultMetadataSchema.optional(),
  schemaVersion: z.literal(1),
});
export type ExecutionAuthorizationIssueRequest = z.infer<
  typeof executionAuthorizationIssueRequestSchema
>;
export type ExecutionAuthorizationRedeemRequest = z.infer<
  typeof executionAuthorizationRedeemRequestSchema
>;
export type ExecutionAuthorizationCompleteRequest = z.infer<
  typeof executionAuthorizationCompleteRequestSchema
>;
export type ExecutionAuthorizationIssueResponse = Readonly<{
  authorizationDecisionId: string;
  authorizationRequestId: string;
  expiresAt: string;
  executionAuthorizationId: string;
  externalReference: string | null;
  reference: string;
  schemaVersion: 1;
  status: 'issued';
}>;
export type ExecutionAuthorizationRedeemResponse = Readonly<{
  authorizationDecisionId: string;
  authorizationRequestId: string;
  canonicalRequestDigest: string;
  executionAuthorizationId: string;
  externalReference: string | null;
  presentedParams: Readonly<{
    action: string;
    approvalContext: Readonly<Record<string, unknown>> | null;
    attributes: Readonly<Record<string, unknown>>;
    resourceType: string | null;
    tool: string;
  }>;
  schemaVersion: 1;
  status: 'redeemed';
}>;
export type ExecutionAuthorizationCompleteResponse = Readonly<{
  completedAt: string;
  executionAuthorizationId: string;
  idempotentReplay: boolean;
  resultCode: string | null;
  schemaVersion: 1;
  status: ExecutionOutcome;
}>;
export type ExecutionResultMetadata = z.infer<typeof executionResultMetadataSchema>;
export type ExecutionStartRequest = z.infer<typeof executionStartRequestSchema>;
export type ExecutionResultRequest = z.infer<typeof executionResultRequestSchema>;
export type ExecutionStartResponse = Readonly<{
  authorizationDecisionId: string;
  authorizationRequestId: string;
  executionId: string;
  idempotentReplay: boolean;
  schemaVersion: 1;
  startedAt: string;
  status: 'started';
}>;
export type ExecutionResultResponse = Readonly<{
  executionId: string;
  idempotentReplay: boolean;
  reportedAt: string;
  resultCode: string | null;
  schemaVersion: 1;
  startedAt: string;
  status: ExecutionOutcome;
}>;
export type ExecutionStatusResponse = Readonly<{
  authorizationDecisionId: string;
  authorizationRequestId: string;
  executionId: string;
  reportedAt: string | null;
  resultCode: string | null;
  schemaVersion: 1;
  startedAt: string;
  status: ExecutionStatus;
}>;
export const activityPageSchema = z.coerce.number().int().min(1).max(100).default(1);

export const DOMAIN_ERROR_CODES = [
  'invalid_input',
  'unauthenticated',
  'forbidden',
  'not_found',
  'conflict',
  'development_auth_unavailable',
  'csrf_rejected',
  'last_owner',
  'stale_revision',
] as const;
export type DomainErrorCode = (typeof DOMAIN_ERROR_CODES)[number];

export class DomainError extends Error {
  constructor(readonly code: DomainErrorCode) {
    super(code);
    this.name = 'DomainError';
  }
}
