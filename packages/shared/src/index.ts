import { z } from 'zod';

export const USER_STATUSES = ['active', 'disabled'] as const;
export const ORGANIZATION_STATUSES = ['active', 'disabled'] as const;
export const MEMBERSHIP_ROLES = ['owner', 'admin', 'security_admin', 'operator', 'viewer'] as const;
export const MEMBERSHIP_STATUSES = ['active', 'inactive'] as const;
export const ENVIRONMENT_TYPES = ['sandbox', 'staging', 'production', 'custom'] as const;
export const ENVIRONMENT_STATUSES = ['active', 'disabled'] as const;
export const AGENT_STATUSES = ['active', 'disabled'] as const;
export const POLICY_STATUSES = ['active', 'archived'] as const;
export const POLICY_VERSION_STATUSES = ['draft', 'published'] as const;
export const AUTHORIZATION_DECISION_EFFECTS = ['allow', 'deny', 'approval_required'] as const;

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
export const authorizationRequestSchema = z.strictObject({
  action: authorizationIdentifierSchema,
  attributes: z.record(z.string(), z.unknown()).default({}),
  resourceType: authorizationIdentifierSchema.optional(),
  schemaVersion: z.literal(1),
  tool: authorizationIdentifierSchema,
});
export const authorizationDecisionPageSchema = z.coerce.number().int().min(1).max(100).default(1);

export type AuthorizationRequestInput = z.infer<typeof authorizationRequestSchema>;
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
export type AuthorizationDecisionResponse = Readonly<{
  decidedAt: string;
  decisionId: string;
  defaulted: boolean;
  effect: AuthorizationDecisionEffect;
  engineVersion: string;
  idempotentReplay: boolean;
  matchedRules: readonly AuthorizationMatchedRule[];
  policySnapshotHash: string;
  reasonCode: string;
  requestId: string;
  schemaVersion: 1;
  systemFailure: boolean;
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
