import { z } from 'zod';

export const USER_STATUSES = ['active', 'disabled'] as const;
export const ORGANIZATION_STATUSES = ['active', 'disabled'] as const;
export const MEMBERSHIP_ROLES = ['owner', 'admin', 'security_admin', 'operator', 'viewer'] as const;
export const MEMBERSHIP_STATUSES = ['active', 'inactive'] as const;
export const ENVIRONMENT_TYPES = ['sandbox', 'staging', 'production', 'custom'] as const;
export const ENVIRONMENT_STATUSES = ['active', 'disabled'] as const;

export type UserStatus = (typeof USER_STATUSES)[number];
export type OrganizationStatus = (typeof ORGANIZATION_STATUSES)[number];
export type Role = (typeof MEMBERSHIP_ROLES)[number];
export type MembershipStatus = (typeof MEMBERSHIP_STATUSES)[number];
export type EnvironmentType = (typeof ENVIRONMENT_TYPES)[number];
export type EnvironmentStatus = (typeof ENVIRONMENT_STATUSES)[number];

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
] as const;
export type DomainErrorCode = (typeof DOMAIN_ERROR_CODES)[number];

export class DomainError extends Error {
  constructor(readonly code: DomainErrorCode) {
    super(code);
    this.name = 'DomainError';
  }
}
