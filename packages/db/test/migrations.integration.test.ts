import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { describe, expect, it } from 'vitest';

import { parseDatabaseConfig } from '@bastion/config';

import { assertLocalDatabaseUrl } from '../src/index.js';

async function waitForDatabaseConnectionsToClose(admin: Pool, databaseName: string): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const result = await admin.query<{ connection_count: number }>(
      `select count(*)::int as "connection_count" from pg_stat_activity where datname = $1`,
      [databaseName],
    );
    if (result.rows[0]?.connection_count === 0) return;
    await delay(25);
  }
  throw new Error('Disposable database connections did not close');
}

describe('reviewed migration chain', () => {
  it('applies 0000 through 0011 to a disposable local database and cleans it up', async () => {
    const sourceUrl = parseDatabaseConfig(process.env).databaseUrl;
    assertLocalDatabaseUrl(sourceUrl, 'Migration integration test');
    const databaseName = `bastion_phase8_${randomUUID().replaceAll('-', '_')}`;
    if (!/^bastion_phase8_[a-z0-9_]+$/u.test(databaseName)) {
      throw new Error('Unsafe temporary database name');
    }
    const adminUrl = new URL(sourceUrl);
    adminUrl.pathname = '/postgres';
    const targetUrl = new URL(sourceUrl);
    targetUrl.pathname = `/${databaseName}`;
    const admin = new Pool({ connectionString: adminUrl.toString() });
    let databaseCreated = false;
    let target: Pool | undefined;

    try {
      await admin.query(`create database "${databaseName}"`);
      databaseCreated = true;
      target = new Pool({ connectionString: targetUrl.toString() });
      await migrate(drizzle(target), {
        migrationsFolder: resolve(process.cwd(), 'packages/db/drizzle'),
      });
      const tables = await target.query<{ table_name: string }>(
        `select table_name from information_schema.tables where table_schema = 'public' order by table_name`,
      );
      expect(tables.rows.map((row) => row.table_name)).toEqual([
        'agent_approval_status_rate_limits',
        'agent_authorization_rate_limits',
        'agent_credentials',
        'agent_execution_redeem_rate_limits',
        'agent_execution_status_rate_limits',
        'agent_execution_write_rate_limits',
        'agents',
        'approval_requests',
        'approval_resolutions',
        'audit_events',
        'authorization_decisions',
        'authorization_requests',
        'email_verification_tokens',
        'environments',
        'execution_authorizations',
        'execution_results',
        'executions',
        'human_authentication_rate_limits',
        'human_mfa_credentials',
        'human_mfa_recovery_codes',
        'human_password_credentials',
        'human_pre_authentication_challenges',
        'incident_action_links',
        'incident_events',
        'incidents',
        'organization_invitations',
        'organization_memberships',
        'organizations',
        'password_reset_tokens',
        'policies',
        'policy_versions',
        'system_migration_probe',
        'telemetry_data_control_keys',
        'telemetry_data_controls',
        'user_sessions',
        'users',
      ]);
      const constraints = await target.query<{ constraint_name: string }>(
        `select constraint_name from information_schema.table_constraints where table_schema = 'public' and table_name in ('agents', 'agent_credentials', 'policies', 'policy_versions', 'authorization_requests', 'authorization_decisions', 'agent_authorization_rate_limits', 'agent_approval_status_rate_limits', 'approval_requests', 'approval_resolutions', 'executions', 'execution_results', 'agent_execution_write_rate_limits', 'agent_execution_status_rate_limits', 'incidents', 'incident_events', 'incident_action_links', 'telemetry_data_controls', 'telemetry_data_control_keys', 'email_verification_tokens', 'human_authentication_rate_limits', 'human_mfa_credentials', 'human_mfa_recovery_codes', 'human_password_credentials', 'human_pre_authentication_challenges', 'organization_invitations', 'password_reset_tokens', 'user_sessions', 'users')`,
      );
      const names = new Set(constraints.rows.map((row) => row.constraint_name));
      expect(names).toContain('agents_environment_tenant_fk');
      expect(names).toContain('agent_credentials_agent_tenant_fk');
      expect(names).toContain('agent_credentials_verifier_length_check');
      expect(names).toContain('policies_environment_tenant_fk');
      expect(names).toContain('policies_active_version_tenant_fk');
      expect(names).toContain('policy_versions_policy_tenant_fk');
      expect(names).toContain('policy_versions_document_hash_length_check');
      expect(names).toContain('authorization_requests_org_agent_idempotency_unique');
      expect(names).toContain('authorization_requests_credential_tenant_fk');
      expect(names).toContain('authorization_decisions_request_tenant_fk');
      expect(names).toContain('authorization_decisions_allow_start_validity_check');
      expect(names).toContain('human_password_credentials_hash_check');
      expect(names).toContain('human_mfa_credentials_nonce_length_check');
      expect(names).toContain('human_mfa_credentials_tag_length_check');
      expect(names).toContain('human_mfa_recovery_codes_verifier_length_check');
      expect(names).toContain('organization_invitations_terminal_state_check');
      expect(names).toContain('organization_invitations_organization_id_organizations_id_fk');
      expect(names).toContain('human_pre_authentication_challenges_verifier_length_check');
      expect(names).toContain('user_sessions_time_check');
      expect(names).toContain('authorization_decisions_snapshot_hash_length_check');
      expect(names).toContain('agent_authorization_rate_limits_credential_tenant_fk');
      expect(names).toContain('approval_requests_decision_unique');
      expect(names).toContain('approval_requests_decision_tenant_fk');
      expect(names).toContain('approval_requests_effect_check');
      expect(names).toContain('approval_resolutions_request_unique');
      expect(names).toContain('approval_resolutions_validity_check');
      expect(names).toContain('agent_approval_status_rate_limits_credential_tenant_fk');
      expect(names).toContain('executions_decision_unique');
      expect(names).toContain('executions_decision_tenant_fk');
      expect(names).toContain('executions_approval_request_tenant_fk');
      expect(names).toContain('executions_approval_resolution_tenant_fk');
      expect(names).toContain('execution_results_execution_unique');
      expect(names).toContain('execution_results_execution_tenant_fk');
      expect(names).toContain('agent_execution_write_rate_limits_credential_tenant_fk');
      expect(names).toContain('agent_execution_status_rate_limits_credential_tenant_fk');
      expect(names).toContain('incidents_environment_tenant_fk');
      expect(names).toContain('incident_events_incident_tenant_fk');
      expect(names).toContain('incident_events_action_tenant_fk');
      expect(names).toContain('incident_action_links_action_tenant_fk');
      expect(names).toContain('telemetry_data_controls_environment_tenant_fk');
      expect(names).toContain('telemetry_data_control_keys_settings_fk');
      const destructive = await target.query<{ delete_rule: string }>(
        `select rc.delete_rule
           from information_schema.referential_constraints rc
          where rc.constraint_schema = 'public'
            and rc.constraint_name like 'approval_%'`,
      );
      expect(destructive.rows.length).toBeGreaterThan(0);
      expect(destructive.rows.every((row) => row.delete_rule === 'RESTRICT')).toBe(true);
      const executionForeignKeys = await target.query<{ delete_rule: string }>(
        `select rc.delete_rule
           from information_schema.referential_constraints rc
          where rc.constraint_schema = 'public'
            and (rc.constraint_name like 'executions_%' or rc.constraint_name like 'execution_results_%' or rc.constraint_name like 'agent_execution_%')`,
      );
      expect(executionForeignKeys.rows.length).toBeGreaterThan(0);
      expect(executionForeignKeys.rows.every((row) => row.delete_rule === 'RESTRICT')).toBe(true);
      const phase8ForeignKeys = await target.query<{ delete_rule: string }>(
        `select rc.delete_rule
           from information_schema.referential_constraints rc
          where rc.constraint_schema = 'public'
            and (rc.constraint_name like 'incidents_%' or rc.constraint_name like 'incident_%' or rc.constraint_name like 'telemetry_data_%')`,
      );
      expect(phase8ForeignKeys.rows.length).toBeGreaterThan(0);
      expect(phase8ForeignKeys.rows.every((row) => row.delete_rule === 'RESTRICT')).toBe(true);
    } finally {
      try {
        await target?.end();
        if (databaseCreated) {
          await waitForDatabaseConnectionsToClose(admin, databaseName);
          await admin.query(`drop database "${databaseName}"`);
        }
      } finally {
        await admin.end();
      }
    }
  });
});
