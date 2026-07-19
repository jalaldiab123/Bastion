import { DomainError, MEMBERSHIP_ROLES, type Role } from '@bastion/shared';

export const CONTROL_PLANE_PERMISSIONS = [
  'organization:switch',
  'organization:view',
  'organization:update',
  'members:view',
  'members:add',
  'members:change_role',
  'members:change_status',
  'invitations:view',
  'invitations:create',
  'invitations:revoke',
  'invitations:resend',
  'environments:view',
  'environments:create',
  'environments:update',
  'environments:change_status',
  'activity:view',
  'agents:view',
  'agents:create',
  'agents:update',
  'agents:disable',
  'agents:reactivate',
  'agent_credentials:view',
  'agent_credentials:issue',
  'agent_credentials:revoke',
  'policies:view',
  'policy_versions:view',
  'policies:create',
  'policies:update',
  'policy_drafts:manage',
  'policy_versions:manage',
  'policies:change_status',
  'policies:simulate',
  'authorization_decisions:view',
  'executions:view',
  'approvals:view',
  'approvals:decide',
  'history:view',
  'observability:view',
  'incidents:view',
  'incidents:manage',
  'data_controls:view',
  'data_controls:manage',
  'sensitive_telemetry:view',
] as const;

export type ControlPlanePermission = (typeof CONTROL_PLANE_PERMISSIONS)[number];

const BASIC_READ_PERMISSIONS = [
  'organization:switch',
  'organization:view',
  'members:view',
  'environments:view',
  'agents:view',
  'policies:view',
  'policy_versions:view',
  'authorization_decisions:view',
  'executions:view',
  'approvals:view',
  'history:view',
  'observability:view',
  'incidents:view',
] as const satisfies readonly ControlPlanePermission[];

export const ROLE_PERMISSIONS = Object.freeze({
  owner: CONTROL_PLANE_PERMISSIONS,
  admin: [
    ...BASIC_READ_PERMISSIONS,
    'organization:update',
    'members:add',
    'members:change_role',
    'members:change_status',
    'invitations:view',
    'invitations:create',
    'invitations:revoke',
    'invitations:resend',
    'environments:create',
    'environments:update',
    'environments:change_status',
    'activity:view',
    'agents:create',
    'agents:update',
    'agents:disable',
    'agents:reactivate',
    'agent_credentials:view',
    'agent_credentials:issue',
    'agent_credentials:revoke',
    'policies:create',
    'policies:update',
    'policy_drafts:manage',
    'policy_versions:manage',
    'policies:change_status',
    'policies:simulate',
    'approvals:decide',
    'incidents:manage',
    'data_controls:view',
    'data_controls:manage',
    'sensitive_telemetry:view',
  ],
  security_admin: [
    ...BASIC_READ_PERMISSIONS,
    'activity:view',
    'agents:disable',
    'agent_credentials:view',
    'agent_credentials:revoke',
    'policies:create',
    'policies:update',
    'policy_drafts:manage',
    'policy_versions:manage',
    'policies:change_status',
    'policies:simulate',
    'approvals:decide',
    'incidents:manage',
    'data_controls:view',
    'data_controls:manage',
    'sensitive_telemetry:view',
  ],
  operator: [
    ...BASIC_READ_PERMISSIONS,
    'policies:simulate',
    'approvals:decide',
    'incidents:manage',
  ],
  viewer: BASIC_READ_PERMISSIONS,
} satisfies Readonly<Record<Role, readonly ControlPlanePermission[]>>);

const ROLE_AUTHORITY = Object.freeze({
  owner: 5,
  admin: 4,
  security_admin: 3,
  operator: 2,
  viewer: 1,
} satisfies Readonly<Record<Role, number>>);

export function isRole(value: string): value is Role {
  return (MEMBERSHIP_ROLES as readonly string[]).includes(value);
}

export function hasPermission(role: Role, permission: ControlPlanePermission): boolean {
  return (ROLE_PERMISSIONS[role] as readonly ControlPlanePermission[]).includes(permission);
}

export function requirePermission(role: Role, permission: ControlPlanePermission): void {
  if (!hasPermission(role, permission)) throw new DomainError('forbidden');
}

export function canManageRole(actorRole: Role, targetRole: Role): boolean {
  return ROLE_AUTHORITY[actorRole] >= ROLE_AUTHORITY[targetRole];
}

export function canGrantRole(actorRole: Role, proposedRole: Role): boolean {
  return ROLE_AUTHORITY[actorRole] >= ROLE_AUTHORITY[proposedRole];
}

export function assignableRoles(actorRole: Role): readonly Role[] {
  return MEMBERSHIP_ROLES.filter((role) => canGrantRole(actorRole, role));
}
