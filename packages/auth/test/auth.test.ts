import { describe, expect, it } from 'vitest';

import {
  assignableRoles,
  canGrantRole,
  canManageRole,
  clearedSessionCookieOptions,
  CONTROL_PLANE_PERMISSIONS,
  hasPermission,
  hashSessionToken,
  isAllowedMutationOrigin,
  issueSessionToken,
  parseSessionToken,
  SESSION_COOKIE_NAME,
  SESSION_TOUCH_INTERVAL_MILLISECONDS,
  SESSION_TTL_MILLISECONDS,
  sessionCookieOptions,
  verifySessionToken,
} from '../src/index.js';

describe('control-plane permissions', () => {
  const expected = {
    owner: CONTROL_PLANE_PERMISSIONS,
    admin: CONTROL_PLANE_PERMISSIONS,
    security_admin: [
      'organization:switch',
      'organization:view',
      'members:view',
      'environments:view',
      'agents:view',
      'activity:view',
      'agents:disable',
      'agent_credentials:view',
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
    ],
    operator: [
      'organization:switch',
      'organization:view',
      'members:view',
      'environments:view',
      'agents:view',
      'policies:view',
      'policy_versions:view',
      'policies:simulate',
      'authorization_decisions:view',
      'executions:view',
      'approvals:view',
      'approvals:decide',
      'history:view',
      'observability:view',
      'incidents:view',
      'incidents:manage',
    ],
    viewer: [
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
    ],
  } as const;

  it.each(['owner', 'admin', 'security_admin', 'operator', 'viewer'] as const)(
    'evaluates every capability for %s from the central matrix',
    (role) => {
      for (const permission of CONTROL_PLANE_PERMISSIONS) {
        expect(hasPermission(role, permission), permission).toBe(
          (expected[role] as readonly string[]).includes(permission),
        );
      }
    },
  );

  it('prevents privilege escalation through role assignment or mutation', () => {
    expect(canGrantRole('admin', 'owner')).toBe(false);
    expect(canManageRole('admin', 'owner')).toBe(false);
    expect(canGrantRole('admin', 'admin')).toBe(true);
    expect(canManageRole('admin', 'admin')).toBe(true);
    expect(assignableRoles('security_admin')).toEqual(['security_admin', 'operator', 'viewer']);
  });
});

describe('Phase 2A session primitives', () => {
  it('issues an opaque bounded token and verifies only its digest', () => {
    const issued = issueSessionToken();
    expect(issued.rawToken).toMatch(/^bst_s1\.[0-9a-f-]{36}\.[A-Za-z0-9_-]{43}$/u);
    expect(parseSessionToken(issued.rawToken)?.sessionId).toBe(issued.sessionId);
    expect(issued.verifier).toBe(hashSessionToken(issued.rawToken));
    expect(verifySessionToken(issued.rawToken, issued.verifier)).toBe(true);
    expect(verifySessionToken(`${issued.rawToken}x`, issued.verifier)).toBe(false);
    expect(verifySessionToken(issued.rawToken)).toBe(false);
  });

  it('rejects malformed and oversized tokens', () => {
    expect(parseSessionToken('invalid')).toBeNull();
    expect(parseSessionToken('x'.repeat(129))).toBeNull();
  });

  it('uses bounded session and touch intervals', () => {
    expect(SESSION_TTL_MILLISECONDS).toBe(8 * 60 * 60 * 1_000);
    expect(SESSION_TOUCH_INTERVAL_MILLISECONDS).toBe(5 * 60 * 1_000);
  });

  it('configures and clears the safe session cookie', () => {
    expect(SESSION_COOKIE_NAME).toBe('bastion_session');
    expect(sessionCookieOptions('development')).toEqual({
      httpOnly: true,
      maxAge: 28_800,
      path: '/',
      sameSite: 'lax',
      secure: false,
    });
    expect(sessionCookieOptions('production').secure).toBe(true);
    expect(clearedSessionCookieOptions('production').maxAge).toBe(0);
  });

  it('requires an exact configured mutation origin', () => {
    expect(isAllowedMutationOrigin('http://127.0.0.1:3000', 'http://127.0.0.1:3000')).toBe(true);
    expect(isAllowedMutationOrigin(null, 'http://127.0.0.1:3000')).toBe(false);
    expect(isAllowedMutationOrigin('https://attacker.example', 'http://127.0.0.1:3000')).toBe(
      false,
    );
    expect(isAllowedMutationOrigin('http://127.0.0.1:3000/', 'http://127.0.0.1:3000')).toBe(false);
  });
});
