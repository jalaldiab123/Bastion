import { sql } from 'drizzle-orm';
import {
  check,
  boolean,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import type { PgTableExtraConfigValue } from 'drizzle-orm/pg-core';

import type { SafeAuditMetadata } from '@bastion/audit';
import type { PolicyDocument } from '@bastion/policy-engine';
import {
  AUTHORIZATION_DECISION_EFFECTS,
  APPROVAL_RESOLUTION_OUTCOMES,
  ENVIRONMENT_STATUSES,
  ENVIRONMENT_TYPES,
  EXECUTION_OUTCOMES,
  MEMBERSHIP_ROLES,
  MEMBERSHIP_STATUSES,
  ORGANIZATION_STATUSES,
  USER_STATUSES,
  AGENT_STATUSES,
  POLICY_STATUSES,
  POLICY_VERSION_STATUSES,
  INCIDENT_EVENT_TYPES,
  INCIDENT_SEVERITIES,
  INCIDENT_STATUSES,
  TELEMETRY_CAPTURE_MODES,
  TELEMETRY_KEY_DISPOSITIONS,
  TELEMETRY_METADATA_CATEGORIES,
  type AuthorizationMatchedRule,
  type AuthorizationPolicySnapshotItem,
  type ApprovalContext,
  type ExecutionResultMetadata,
} from '@bastion/shared';

export const userStatusEnum = pgEnum('user_status', USER_STATUSES);
export const organizationStatusEnum = pgEnum('organization_status', ORGANIZATION_STATUSES);
export const membershipRoleEnum = pgEnum('membership_role', MEMBERSHIP_ROLES);
export const membershipStatusEnum = pgEnum('membership_status', MEMBERSHIP_STATUSES);
export const environmentTypeEnum = pgEnum('environment_type', ENVIRONMENT_TYPES);
export const environmentStatusEnum = pgEnum('environment_status', ENVIRONMENT_STATUSES);
export const auditActorTypeEnum = pgEnum('audit_actor_type', ['anonymous', 'system', 'user']);
export const auditOutcomeEnum = pgEnum('audit_outcome', ['failure', 'success']);
export const agentStatusEnum = pgEnum('agent_status', AGENT_STATUSES);
export const policyStatusEnum = pgEnum('policy_status', POLICY_STATUSES);
export const policyVersionStatusEnum = pgEnum('policy_version_status', POLICY_VERSION_STATUSES);
export const authorizationDecisionEffectEnum = pgEnum(
  'authorization_decision_effect',
  AUTHORIZATION_DECISION_EFFECTS,
);
export const approvalResolutionOutcomeEnum = pgEnum(
  'approval_resolution_outcome',
  APPROVAL_RESOLUTION_OUTCOMES,
);
export const executionOutcomeEnum = pgEnum('execution_outcome', EXECUTION_OUTCOMES);
export const incidentStatusEnum = pgEnum('incident_status', INCIDENT_STATUSES);
export const incidentSeverityEnum = pgEnum('incident_severity', INCIDENT_SEVERITIES);
export const incidentEventTypeEnum = pgEnum('incident_event_type', INCIDENT_EVENT_TYPES);
export const telemetryCaptureModeEnum = pgEnum('telemetry_capture_mode', TELEMETRY_CAPTURE_MODES);
export const telemetryMetadataCategoryEnum = pgEnum(
  'telemetry_metadata_category',
  TELEMETRY_METADATA_CATEGORIES,
);
export const telemetryKeyDispositionEnum = pgEnum(
  'telemetry_key_disposition',
  TELEMETRY_KEY_DISPOSITIONS,
);

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

export const systemMigrationProbe = pgTable('system_migration_probe', {
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
});

export const users = pgTable(
  'users',
  {
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    displayName: varchar('display_name', { length: 120 }).notNull(),
    id: uuid('id').primaryKey(),
    identityProvider: varchar('identity_provider', { length: 32 }).notNull(),
    identitySubject: varchar('identity_subject', { length: 128 }).notNull(),
    normalizedEmail: varchar('normalized_email', { length: 320 }).notNull(),
    status: userStatusEnum('status').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('users_normalized_email_unique').on(table.normalizedEmail),
    uniqueIndex('users_identity_unique').on(table.identityProvider, table.identitySubject),
    check(
      'users_normalized_email_check',
      sql`${table.normalizedEmail} = lower(btrim(${table.normalizedEmail}))`,
    ),
  ],
);

export const organizations = pgTable(
  'organizations',
  {
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    id: uuid('id').primaryKey(),
    name: varchar('name', { length: 120 }).notNull(),
    slug: varchar('slug', { length: 63 }).notNull(),
    status: organizationStatusEnum('status').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('organizations_slug_unique').on(table.slug),
    check('organizations_slug_check', sql`${table.slug} ~ '^[a-z0-9][a-z0-9-]*[a-z0-9]$'`),
  ],
);

export const organizationMemberships = pgTable(
  'organization_memberships',
  {
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    role: membershipRoleEnum('role').notNull(),
    status: membershipStatusEnum('status').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
  },
  (table) => [
    unique('organization_memberships_org_user_unique').on(table.organizationId, table.userId),
    unique('organization_memberships_org_id_unique').on(table.organizationId, table.id),
    index('organization_memberships_user_lookup_idx').on(
      table.userId,
      table.status,
      table.organizationId,
    ),
    index('organization_memberships_org_role_idx').on(
      table.organizationId,
      table.status,
      table.role,
    ),
  ],
);

export const environments = pgTable(
  'environments',
  {
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    id: uuid('id').primaryKey(),
    key: varchar('key', { length: 63 }).notNull(),
    name: varchar('name', { length: 120 }).notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    status: environmentStatusEnum('status').notNull(),
    type: environmentTypeEnum('type').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    unique('environments_org_key_unique').on(table.organizationId, table.key),
    uniqueIndex('environments_org_name_lower_unique').on(
      table.organizationId,
      sql`lower(${table.name})`,
    ),
    unique('environments_org_id_unique').on(table.organizationId, table.id),
    index('environments_org_status_idx').on(table.organizationId, table.status),
    index('environments_org_type_idx').on(table.organizationId, table.type),
  ],
);

export const agents = pgTable(
  'agents',
  {
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    description: varchar('description', { length: 500 }),
    disabledAt: timestamp('disabled_at', { withTimezone: true }),
    displayName: varchar('display_name', { length: 120 }).notNull(),
    environmentId: uuid('environment_id').notNull(),
    id: uuid('id').primaryKey(),
    key: varchar('key', { length: 63 }).notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    status: agentStatusEnum('status').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    unique('agents_org_id_unique').on(table.organizationId, table.id),
    unique('agents_org_environment_key_unique').on(
      table.organizationId,
      table.environmentId,
      table.key,
    ),
    foreignKey({
      columns: [table.organizationId, table.environmentId],
      foreignColumns: [environments.organizationId, environments.id],
      name: 'agents_environment_tenant_fk',
    }).onDelete('restrict'),
    index('agents_org_environment_status_idx').on(
      table.organizationId,
      table.environmentId,
      table.status,
    ),
    check(
      'agents_key_check',
      sql`char_length(${table.key}) between 3 and 63 and ${table.key} = lower(btrim(${table.key})) and ${table.key} ~ '^[a-z0-9][a-z0-9-]*[a-z0-9]$'`,
    ),
    check(
      'agents_status_disabled_at_check',
      sql`(${table.status} = 'active' and ${table.disabledAt} is null) or (${table.status} = 'disabled' and ${table.disabledAt} is not null)`,
    ),
  ],
);

export const policies = pgTable(
  'policies',
  {
    activeVersionId: uuid('active_version_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    description: varchar('description', { length: 500 }),
    displayName: varchar('display_name', { length: 120 }).notNull(),
    environmentId: uuid('environment_id').notNull(),
    id: uuid('id').primaryKey(),
    key: varchar('key', { length: 63 }).notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    status: policyStatusEnum('status').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table): PgTableExtraConfigValue[] => [
    unique('policies_org_id_unique').on(table.organizationId, table.id),
    unique('policies_org_environment_key_unique').on(
      table.organizationId,
      table.environmentId,
      table.key,
    ),
    foreignKey({
      columns: [table.organizationId, table.environmentId],
      foreignColumns: [environments.organizationId, environments.id],
      name: 'policies_environment_tenant_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.organizationId, table.id, table.activeVersionId],
      foreignColumns: [policyVersions.organizationId, policyVersions.policyId, policyVersions.id],
      name: 'policies_active_version_tenant_fk',
    }).onDelete('restrict'),
    index('policies_org_environment_status_idx').on(
      table.organizationId,
      table.environmentId,
      table.status,
    ),
    check(
      'policies_key_check',
      sql`char_length(${table.key}) between 3 and 63 and ${table.key} = lower(btrim(${table.key})) and ${table.key} ~ '^[a-z0-9][a-z0-9-]*[a-z0-9]$'`,
    ),
  ],
);

export const policyVersions = pgTable(
  'policy_versions',
  {
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    document: jsonb('document').$type<PolicyDocument>().notNull(),
    documentHash: bytea('document_hash').notNull(),
    draftRevision: integer('draft_revision').notNull(),
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    policyId: uuid('policy_id').notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    publishedByUserId: uuid('published_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    status: policyVersionStatusEnum('status').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    versionNumber: integer('version_number').notNull(),
  },
  (table): PgTableExtraConfigValue[] => [
    unique('policy_versions_org_policy_id_unique').on(
      table.organizationId,
      table.policyId,
      table.id,
    ),
    unique('policy_versions_org_policy_number_unique').on(
      table.organizationId,
      table.policyId,
      table.versionNumber,
    ),
    uniqueIndex('policy_versions_one_draft_unique')
      .on(table.organizationId, table.policyId)
      .where(sql`${table.status} = 'draft'`),
    foreignKey({
      columns: [table.organizationId, table.policyId],
      foreignColumns: [policies.organizationId, policies.id],
      name: 'policy_versions_policy_tenant_fk',
    }).onDelete('restrict'),
    index('policy_versions_org_policy_status_idx').on(
      table.organizationId,
      table.policyId,
      table.status,
      table.versionNumber,
    ),
    check(
      'policy_versions_document_hash_length_check',
      sql`octet_length(${table.documentHash}) = 32`,
    ),
    check('policy_versions_draft_revision_check', sql`${table.draftRevision} > 0`),
    check('policy_versions_version_number_check', sql`${table.versionNumber} > 0`),
    check(
      'policy_versions_publication_state_check',
      sql`(${table.status} = 'draft' and ${table.publishedAt} is null and ${table.publishedByUserId} is null) or (${table.status} = 'published' and ${table.publishedAt} is not null and ${table.publishedByUserId} is not null)`,
    ),
  ],
);

export const agentCredentials = pgTable(
  'agent_credentials',
  {
    agentId: uuid('agent_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    id: uuid('id').primaryKey(),
    label: varchar('label', { length: 120 }).notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    publicPrefix: varchar('public_prefix', { length: 64 }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedByUserId: uuid('revoked_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    verifier: bytea('verifier').notNull(),
    verifierVersion: smallint('verifier_version').notNull(),
  },
  (table) => [
    unique('agent_credentials_org_agent_id_unique').on(
      table.organizationId,
      table.agentId,
      table.id,
    ),
    foreignKey({
      columns: [table.organizationId, table.agentId],
      foreignColumns: [agents.organizationId, agents.id],
      name: 'agent_credentials_agent_tenant_fk',
    }).onDelete('restrict'),
    uniqueIndex('agent_credentials_verifier_unique').on(table.verifier),
    uniqueIndex('agent_credentials_public_prefix_unique').on(table.publicPrefix),
    index('agent_credentials_org_agent_state_idx').on(
      table.organizationId,
      table.agentId,
      table.revokedAt,
      table.expiresAt,
    ),
    check('agent_credentials_verifier_length_check', sql`octet_length(${table.verifier}) = 32`),
    check('agent_credentials_verifier_version_check', sql`${table.verifierVersion} = 1`),
    check(
      'agent_credentials_expiration_check',
      sql`${table.expiresAt} is null or ${table.expiresAt} > ${table.createdAt}`,
    ),
    check(
      'agent_credentials_revocation_check',
      sql`(${table.revokedAt} is null) = (${table.revokedByUserId} is null)`,
    ),
  ],
);

export const authorizationRequests = pgTable(
  'authorization_requests',
  {
    action: varchar('action', { length: 64 }).notNull(),
    agentId: uuid('agent_id').notNull(),
    attributesHash: bytea('attributes_hash').notNull(),
    credentialId: uuid('credential_id').notNull(),
    environmentId: uuid('environment_id').notNull(),
    id: uuid('id').primaryKey(),
    idempotencyKeyHash: bytea('idempotency_key_hash').notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    requestHash: bytea('request_hash').notNull(),
    resourceType: varchar('resource_type', { length: 64 }),
    schemaVersion: smallint('schema_version').notNull(),
    tool: varchar('tool', { length: 64 }).notNull(),
  },
  (table) => [
    unique('authorization_requests_org_id_unique').on(table.organizationId, table.id),
    unique('authorization_requests_org_scope_id_unique').on(
      table.organizationId,
      table.environmentId,
      table.agentId,
      table.id,
    ),
    unique('authorization_requests_org_agent_idempotency_unique').on(
      table.organizationId,
      table.agentId,
      table.idempotencyKeyHash,
    ),
    foreignKey({
      columns: [table.organizationId, table.environmentId],
      foreignColumns: [environments.organizationId, environments.id],
      name: 'authorization_requests_environment_tenant_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.organizationId, table.agentId],
      foreignColumns: [agents.organizationId, agents.id],
      name: 'authorization_requests_agent_tenant_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.organizationId, table.agentId, table.credentialId],
      foreignColumns: [
        agentCredentials.organizationId,
        agentCredentials.agentId,
        agentCredentials.id,
      ],
      name: 'authorization_requests_credential_tenant_fk',
    }).onDelete('restrict'),
    index('authorization_requests_org_received_idx').on(
      table.organizationId,
      table.receivedAt,
      table.id,
    ),
    index('authorization_requests_org_agent_received_idx').on(
      table.organizationId,
      table.agentId,
      table.receivedAt,
    ),
    index('authorization_requests_org_environment_received_idx').on(
      table.organizationId,
      table.environmentId,
      table.receivedAt,
      table.id,
    ),
    index('authorization_requests_org_tool_action_received_idx').on(
      table.organizationId,
      table.tool,
      table.action,
      table.receivedAt,
      table.id,
    ),
    check('authorization_requests_schema_version_check', sql`${table.schemaVersion} = 1`),
    check(
      'authorization_requests_hash_lengths_check',
      sql`octet_length(${table.idempotencyKeyHash}) = 32 and octet_length(${table.requestHash}) = 32 and octet_length(${table.attributesHash}) = 32`,
    ),
    check(
      'authorization_requests_identifiers_check',
      sql`${table.tool} ~ '^[a-z][a-z0-9._-]*$' and ${table.action} ~ '^[a-z][a-z0-9._-]*$' and (${table.resourceType} is null or ${table.resourceType} ~ '^[a-z][a-z0-9._-]*$')`,
    ),
  ],
);

export const authorizationDecisions = pgTable(
  'authorization_decisions',
  {
    agentId: uuid('agent_id').notNull(),
    allowStartValidUntil: timestamp('allow_start_valid_until', { withTimezone: true }),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull(),
    defaulted: boolean('defaulted').notNull(),
    effect: authorizationDecisionEffectEnum('effect').notNull(),
    engineVersion: varchar('engine_version', { length: 32 }).notNull(),
    environmentId: uuid('environment_id').notNull(),
    evaluatedPolicyCount: smallint('evaluated_policy_count').notNull(),
    evaluationDurationMicroseconds: integer('evaluation_duration_microseconds').notNull(),
    id: uuid('id').primaryKey(),
    matchedRuleCount: smallint('matched_rule_count').notNull(),
    matchedRules: jsonb('matched_rules').$type<readonly AuthorizationMatchedRule[]>().notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    policySnapshot: jsonb('policy_snapshot')
      .$type<readonly AuthorizationPolicySnapshotItem[]>()
      .notNull(),
    policySnapshotHash: bytea('policy_snapshot_hash').notNull(),
    reasonCode: varchar('reason_code', { length: 64 }).notNull(),
    requestId: uuid('request_id').notNull(),
    systemFailure: boolean('system_failure').notNull(),
  },
  (table) => [
    unique('authorization_decisions_request_unique').on(table.requestId),
    unique('authorization_decisions_approval_reference_unique').on(
      table.organizationId,
      table.environmentId,
      table.agentId,
      table.requestId,
      table.id,
      table.effect,
    ),
    foreignKey({
      columns: [table.organizationId, table.environmentId, table.agentId, table.requestId],
      foreignColumns: [
        authorizationRequests.organizationId,
        authorizationRequests.environmentId,
        authorizationRequests.agentId,
        authorizationRequests.id,
      ],
      name: 'authorization_decisions_request_tenant_fk',
    }).onDelete('restrict'),
    index('authorization_decisions_org_decided_idx').on(
      table.organizationId,
      table.decidedAt,
      table.id,
    ),
    index('authorization_decisions_org_effect_decided_idx').on(
      table.organizationId,
      table.effect,
      table.decidedAt,
      table.id,
    ),
    index('authorization_decisions_policy_snapshot_gin_idx').using(
      'gin',
      sql`${table.policySnapshot} jsonb_path_ops`,
    ),
    check(
      'authorization_decisions_snapshot_hash_length_check',
      sql`octet_length(${table.policySnapshotHash}) = 32`,
    ),
    check(
      'authorization_decisions_counts_check',
      sql`${table.evaluatedPolicyCount} between 0 and 32 and ${table.matchedRuleCount} between 0 and 1024 and ${table.evaluationDurationMicroseconds} between 0 and 2147483647`,
    ),
    check(
      'authorization_decisions_evidence_arrays_check',
      sql`jsonb_typeof(${table.policySnapshot}) = 'array' and jsonb_array_length(${table.policySnapshot}) = ${table.evaluatedPolicyCount} and jsonb_typeof(${table.matchedRules}) = 'array' and jsonb_array_length(${table.matchedRules}) = ${table.matchedRuleCount}`,
    ),
    check(
      'authorization_decisions_failure_effect_check',
      sql`(not ${table.systemFailure} or ${table.effect} = 'deny') and (not ${table.defaulted} or (${table.effect} = 'deny' and not ${table.systemFailure}))`,
    ),
    check(
      'authorization_decisions_allow_start_validity_check',
      sql`(${table.effect} = 'allow' and (${table.allowStartValidUntil} is null or ${table.allowStartValidUntil} > ${table.decidedAt})) or (${table.effect} <> 'allow' and ${table.allowStartValidUntil} is null)`,
    ),
    check(
      'authorization_decisions_reason_code_check',
      sql`${table.reasonCode} ~ '^[A-Z][A-Z0-9_]{2,63}$'`,
    ),
  ],
);

export const approvalRequests = pgTable(
  'approval_requests',
  {
    agentId: uuid('agent_id').notNull(),
    approvalContext: jsonb('approval_context').$type<ApprovalContext>(),
    authorizationDecisionId: uuid('authorization_decision_id').notNull(),
    authorizationRequestId: uuid('authorization_request_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    decisionEffect: authorizationDecisionEffectEnum('decision_effect').notNull(),
    environmentId: uuid('environment_id').notNull(),
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    pendingExpiresAt: timestamp('pending_expires_at', { withTimezone: true }).notNull(),
    schemaVersion: smallint('schema_version').notNull(),
  },
  (table) => [
    unique('approval_requests_decision_unique').on(table.authorizationDecisionId),
    unique('approval_requests_org_id_unique').on(table.organizationId, table.id),
    unique('approval_requests_execution_reference_unique').on(
      table.organizationId,
      table.environmentId,
      table.agentId,
      table.authorizationRequestId,
      table.authorizationDecisionId,
      table.id,
    ),
    foreignKey({
      columns: [
        table.organizationId,
        table.environmentId,
        table.agentId,
        table.authorizationRequestId,
        table.authorizationDecisionId,
        table.decisionEffect,
      ],
      foreignColumns: [
        authorizationDecisions.organizationId,
        authorizationDecisions.environmentId,
        authorizationDecisions.agentId,
        authorizationDecisions.requestId,
        authorizationDecisions.id,
        authorizationDecisions.effect,
      ],
      name: 'approval_requests_decision_tenant_fk',
    }).onDelete('restrict'),
    index('approval_requests_org_created_idx').on(table.organizationId, table.createdAt, table.id),
    index('approval_requests_agent_lookup_idx').on(
      table.organizationId,
      table.environmentId,
      table.agentId,
      table.id,
    ),
    index('approval_requests_org_expiry_idx').on(table.organizationId, table.pendingExpiresAt),
    check('approval_requests_schema_version_check', sql`${table.schemaVersion} = 1`),
    check('approval_requests_effect_check', sql`${table.decisionEffect} = 'approval_required'`),
    check('approval_requests_expiry_check', sql`${table.pendingExpiresAt} > ${table.createdAt}`),
    check(
      'approval_requests_context_check',
      sql`${table.approvalContext} is null or (jsonb_typeof(${table.approvalContext}) = 'object' and jsonb_array_length(jsonb_path_query_array(${table.approvalContext}, '$.keyvalue()')) <= 16 and octet_length(convert_to(${table.approvalContext}::text, 'UTF8')) <= 4112 and not jsonb_path_exists(${table.approvalContext}, '$.* ? (@.type() == "object" || @.type() == "array")'))`,
    ),
  ],
);

export const approvalResolutions = pgTable(
  'approval_resolutions',
  {
    approvalRequestId: uuid('approval_request_id').notNull(),
    approvedValidUntil: timestamp('approved_valid_until', { withTimezone: true }),
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    outcome: approvalResolutionOutcomeEnum('outcome').notNull(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }).notNull(),
    resolvedByRole: membershipRoleEnum('resolving_role_snapshot').notNull(),
    resolvedByUserId: uuid('resolved_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    reviewerNote: varchar('reviewer_note', { length: 500 }),
    schemaVersion: smallint('schema_version').notNull(),
  },
  (table) => [
    unique('approval_resolutions_request_unique').on(table.approvalRequestId),
    unique('approval_resolutions_execution_reference_unique').on(
      table.organizationId,
      table.approvalRequestId,
      table.id,
      table.outcome,
    ),
    foreignKey({
      columns: [table.organizationId, table.approvalRequestId],
      foreignColumns: [approvalRequests.organizationId, approvalRequests.id],
      name: 'approval_resolutions_request_tenant_fk',
    }).onDelete('restrict'),
    index('approval_resolutions_org_resolved_idx').on(
      table.organizationId,
      table.resolvedAt,
      table.id,
    ),
    check('approval_resolutions_schema_version_check', sql`${table.schemaVersion} = 1`),
    check(
      'approval_resolutions_validity_check',
      sql`(${table.outcome} = 'approved' and ${table.approvedValidUntil} is not null and ${table.approvedValidUntil} > ${table.resolvedAt}) or (${table.outcome} = 'rejected' and ${table.approvedValidUntil} is null)`,
    ),
  ],
);

export const executions = pgTable(
  'executions',
  {
    agentId: uuid('agent_id').notNull(),
    approvalOutcome: approvalResolutionOutcomeEnum('approval_outcome'),
    approvalRequestId: uuid('approval_request_id'),
    approvalResolutionId: uuid('approval_resolution_id'),
    authorizationDecisionId: uuid('authorization_decision_id').notNull(),
    authorizationRequestId: uuid('authorization_request_id').notNull(),
    decisionEffect: authorizationDecisionEffectEnum('decision_effect').notNull(),
    environmentId: uuid('environment_id').notNull(),
    externalReference: varchar('external_reference', { length: 128 }),
    id: uuid('id').primaryKey(),
    idempotencyKeyHash: bytea('idempotency_key_hash').notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    reportingCredentialId: uuid('reporting_credential_id').notNull(),
    requestHash: bytea('request_hash').notNull(),
    schemaVersion: smallint('schema_version').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    unique('executions_decision_unique').on(table.authorizationDecisionId),
    unique('executions_org_scope_id_unique').on(
      table.organizationId,
      table.environmentId,
      table.agentId,
      table.id,
    ),
    unique('executions_org_agent_idempotency_unique').on(
      table.organizationId,
      table.agentId,
      table.idempotencyKeyHash,
    ),
    foreignKey({
      columns: [
        table.organizationId,
        table.environmentId,
        table.agentId,
        table.authorizationRequestId,
        table.authorizationDecisionId,
        table.decisionEffect,
      ],
      foreignColumns: [
        authorizationDecisions.organizationId,
        authorizationDecisions.environmentId,
        authorizationDecisions.agentId,
        authorizationDecisions.requestId,
        authorizationDecisions.id,
        authorizationDecisions.effect,
      ],
      name: 'executions_decision_tenant_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.organizationId, table.agentId, table.reportingCredentialId],
      foreignColumns: [
        agentCredentials.organizationId,
        agentCredentials.agentId,
        agentCredentials.id,
      ],
      name: 'executions_reporting_credential_tenant_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [
        table.organizationId,
        table.environmentId,
        table.agentId,
        table.authorizationRequestId,
        table.authorizationDecisionId,
        table.approvalRequestId,
      ],
      foreignColumns: [
        approvalRequests.organizationId,
        approvalRequests.environmentId,
        approvalRequests.agentId,
        approvalRequests.authorizationRequestId,
        approvalRequests.authorizationDecisionId,
        approvalRequests.id,
      ],
      name: 'executions_approval_request_tenant_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [
        table.organizationId,
        table.approvalRequestId,
        table.approvalResolutionId,
        table.approvalOutcome,
      ],
      foreignColumns: [
        approvalResolutions.organizationId,
        approvalResolutions.approvalRequestId,
        approvalResolutions.id,
        approvalResolutions.outcome,
      ],
      name: 'executions_approval_resolution_tenant_fk',
    }).onDelete('restrict'),
    index('executions_org_started_idx').on(table.organizationId, table.startedAt, table.id),
    index('executions_agent_started_idx').on(table.organizationId, table.agentId, table.startedAt),
    check('executions_schema_version_check', sql`${table.schemaVersion} = 1`),
    check(
      'executions_hash_lengths_check',
      sql`octet_length(${table.idempotencyKeyHash}) = 32 and octet_length(${table.requestHash}) = 32`,
    ),
    check(
      'executions_effect_approval_check',
      sql`(${table.decisionEffect} = 'allow' and ${table.approvalRequestId} is null and ${table.approvalResolutionId} is null and ${table.approvalOutcome} is null) or (${table.decisionEffect} = 'approval_required' and ${table.approvalRequestId} is not null and ${table.approvalResolutionId} is not null and ${table.approvalOutcome} = 'approved')`,
    ),
    check(
      'executions_external_reference_check',
      sql`${table.externalReference} is null or (char_length(${table.externalReference}) between 1 and 128 and ${table.externalReference} = btrim(${table.externalReference}) and ${table.externalReference} !~ '[[:cntrl:]]')`,
    ),
  ],
);

export const executionResults = pgTable(
  'execution_results',
  {
    agentId: uuid('agent_id').notNull(),
    executionId: uuid('execution_id').notNull(),
    id: uuid('id').primaryKey(),
    idempotencyKeyHash: bytea('idempotency_key_hash').notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    outcome: executionOutcomeEnum('outcome').notNull(),
    reportedAt: timestamp('reported_at', { withTimezone: true }).notNull(),
    reportingCredentialId: uuid('reporting_credential_id').notNull(),
    requestHash: bytea('request_hash').notNull(),
    resultCode: varchar('result_code', { length: 64 }),
    resultMetadata: jsonb('result_metadata').$type<ExecutionResultMetadata>(),
    schemaVersion: smallint('schema_version').notNull(),
    environmentId: uuid('environment_id').notNull(),
  },
  (table) => [
    unique('execution_results_execution_unique').on(table.executionId),
    unique('execution_results_org_agent_idempotency_unique').on(
      table.organizationId,
      table.agentId,
      table.idempotencyKeyHash,
    ),
    foreignKey({
      columns: [table.organizationId, table.environmentId, table.agentId, table.executionId],
      foreignColumns: [
        executions.organizationId,
        executions.environmentId,
        executions.agentId,
        executions.id,
      ],
      name: 'execution_results_execution_tenant_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.organizationId, table.agentId, table.reportingCredentialId],
      foreignColumns: [
        agentCredentials.organizationId,
        agentCredentials.agentId,
        agentCredentials.id,
      ],
      name: 'execution_results_reporting_credential_tenant_fk',
    }).onDelete('restrict'),
    index('execution_results_org_reported_idx').on(
      table.organizationId,
      table.reportedAt,
      table.id,
    ),
    check('execution_results_schema_version_check', sql`${table.schemaVersion} = 1`),
    check(
      'execution_results_hash_lengths_check',
      sql`octet_length(${table.idempotencyKeyHash}) = 32 and octet_length(${table.requestHash}) = 32`,
    ),
    check(
      'execution_results_result_code_check',
      sql`${table.resultCode} is null or ${table.resultCode} ~ '^[A-Z][A-Z0-9_]{2,63}$'`,
    ),
    check(
      'execution_results_metadata_check',
      sql`${table.resultMetadata} is null or (jsonb_typeof(${table.resultMetadata}) = 'object' and jsonb_array_length(jsonb_path_query_array(${table.resultMetadata}, '$.keyvalue()')) <= 16 and octet_length(convert_to(${table.resultMetadata}::text, 'UTF8')) <= 4112 and not jsonb_path_exists(${table.resultMetadata}, '$.* ? (@.type() == "object" || @.type() == "array")'))`,
    ),
  ],
);

function executionRateLimitTable(name: string, credentialForeignKeyName: string) {
  return pgTable(
    name,
    {
      agentId: uuid('agent_id').notNull(),
      credentialId: uuid('credential_id').notNull(),
      organizationId: uuid('organization_id')
        .notNull()
        .references(() => organizations.id, { onDelete: 'restrict' }),
      requestCount: smallint('request_count').notNull(),
      updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
      windowStartedAt: timestamp('window_started_at', { withTimezone: true }).notNull(),
    },
    (table) => [
      primaryKey({ columns: [table.organizationId, table.credentialId] }),
      foreignKey({
        columns: [table.organizationId, table.agentId, table.credentialId],
        foreignColumns: [
          agentCredentials.organizationId,
          agentCredentials.agentId,
          agentCredentials.id,
        ],
        name: credentialForeignKeyName,
      }).onDelete('restrict'),
      check(`${name}_request_count_check`, sql`${table.requestCount} between 1 and 1000`),
    ],
  );
}

export const agentExecutionWriteRateLimits = executionRateLimitTable(
  'agent_execution_write_rate_limits',
  'agent_execution_write_rate_limits_credential_tenant_fk',
);

export const agentExecutionStatusRateLimits = executionRateLimitTable(
  'agent_execution_status_rate_limits',
  'agent_execution_status_rate_limits_credential_tenant_fk',
);

export const agentApprovalStatusRateLimits = pgTable(
  'agent_approval_status_rate_limits',
  {
    agentId: uuid('agent_id').notNull(),
    credentialId: uuid('credential_id').notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    requestCount: smallint('request_count').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    windowStartedAt: timestamp('window_started_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.credentialId] }),
    foreignKey({
      columns: [table.organizationId, table.agentId, table.credentialId],
      foreignColumns: [
        agentCredentials.organizationId,
        agentCredentials.agentId,
        agentCredentials.id,
      ],
      name: 'agent_approval_status_rate_limits_credential_tenant_fk',
    }).onDelete('restrict'),
    check(
      'agent_approval_status_rate_limits_request_count_check',
      sql`${table.requestCount} between 1 and 1000`,
    ),
  ],
);

export const agentAuthorizationRateLimits = pgTable(
  'agent_authorization_rate_limits',
  {
    agentId: uuid('agent_id').notNull(),
    credentialId: uuid('credential_id').notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    requestCount: smallint('request_count').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    windowStartedAt: timestamp('window_started_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.credentialId] }),
    foreignKey({
      columns: [table.organizationId, table.agentId, table.credentialId],
      foreignColumns: [
        agentCredentials.organizationId,
        agentCredentials.agentId,
        agentCredentials.id,
      ],
      name: 'agent_authorization_rate_limits_credential_tenant_fk',
    }).onDelete('restrict'),
    check(
      'agent_authorization_rate_limits_request_count_check',
      sql`${table.requestCount} between 1 and 1000`,
    ),
  ],
);

export const incidents = pgTable(
  'incidents',
  {
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    createdByUserId: uuid('created_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    environmentId: uuid('environment_id'),
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    severity: incidentSeverityEnum('severity').notNull(),
    status: incidentStatusEnum('status').notNull(),
    summary: varchar('summary', { length: 4_000 }).notNull(),
    title: varchar('title', { length: 160 }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    version: integer('version').notNull(),
  },
  (table) => [
    unique('incidents_org_id_unique').on(table.organizationId, table.id),
    foreignKey({
      columns: [table.organizationId, table.environmentId],
      foreignColumns: [environments.organizationId, environments.id],
      name: 'incidents_environment_tenant_fk',
    }).onDelete('restrict'),
    index('incidents_org_status_updated_idx').on(
      table.organizationId,
      table.status,
      table.updatedAt,
      table.id,
    ),
    index('incidents_org_severity_updated_idx').on(
      table.organizationId,
      table.severity,
      table.updatedAt,
      table.id,
    ),
    check('incidents_version_check', sql`${table.version} > 0`),
    check(
      'incidents_resolution_state_check',
      sql`(${table.status} = 'resolved' and ${table.resolvedAt} is not null) or (${table.status} <> 'resolved' and ${table.resolvedAt} is null)`,
    ),
    check(
      'incidents_text_check',
      sql`char_length(${table.title}) between 3 and 160 and char_length(${table.summary}) between 1 and 4000`,
    ),
  ],
);

export const incidentEvents = pgTable(
  'incident_events',
  {
    actorUserId: uuid('actor_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    authorizationRequestId: uuid('authorization_request_id'),
    eventType: incidentEventTypeEnum('event_type').notNull(),
    id: uuid('id').primaryKey(),
    incidentId: uuid('incident_id').notNull(),
    newSeverity: incidentSeverityEnum('new_severity'),
    newStatus: incidentStatusEnum('new_status'),
    note: varchar('note', { length: 2_000 }),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    previousSeverity: incidentSeverityEnum('previous_severity'),
    previousStatus: incidentStatusEnum('previous_status'),
  },
  (table) => [
    foreignKey({
      columns: [table.organizationId, table.incidentId],
      foreignColumns: [incidents.organizationId, incidents.id],
      name: 'incident_events_incident_tenant_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.organizationId, table.authorizationRequestId],
      foreignColumns: [authorizationRequests.organizationId, authorizationRequests.id],
      name: 'incident_events_action_tenant_fk',
    }).onDelete('restrict'),
    index('incident_events_org_incident_time_idx').on(
      table.organizationId,
      table.incidentId,
      table.occurredAt,
      table.id,
    ),
    check(
      'incident_events_payload_check',
      sql`(${table.eventType} = 'created' and ${table.note} is null and ${table.previousStatus} is null and ${table.newStatus} is null and ${table.previousSeverity} is null and ${table.newSeverity} is null and ${table.authorizationRequestId} is null) or (${table.eventType} = 'note_added' and ${table.note} is not null and ${table.previousStatus} is null and ${table.newStatus} is null and ${table.previousSeverity} is null and ${table.newSeverity} is null and ${table.authorizationRequestId} is null) or (${table.eventType} = 'status_changed' and ${table.note} is null and ${table.previousStatus} is not null and ${table.newStatus} is not null and ${table.previousStatus} <> ${table.newStatus} and ${table.previousSeverity} is null and ${table.newSeverity} is null and ${table.authorizationRequestId} is null) or (${table.eventType} = 'severity_changed' and ${table.note} is null and ${table.previousStatus} is null and ${table.newStatus} is null and ${table.previousSeverity} is not null and ${table.newSeverity} is not null and ${table.previousSeverity} <> ${table.newSeverity} and ${table.authorizationRequestId} is null) or (${table.eventType} = 'action_linked' and ${table.note} is null and ${table.previousStatus} is null and ${table.newStatus} is null and ${table.previousSeverity} is null and ${table.newSeverity} is null and ${table.authorizationRequestId} is not null)`,
    ),
    check(
      'incident_events_note_check',
      sql`${table.note} is null or char_length(${table.note}) between 1 and 2000`,
    ),
  ],
);

export const incidentActionLinks = pgTable(
  'incident_action_links',
  {
    authorizationRequestId: uuid('authorization_request_id').notNull(),
    incidentId: uuid('incident_id').notNull(),
    linkedAt: timestamp('linked_at', { withTimezone: true }).notNull(),
    linkedByUserId: uuid('linked_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.incidentId, table.authorizationRequestId] }),
    foreignKey({
      columns: [table.organizationId, table.incidentId],
      foreignColumns: [incidents.organizationId, incidents.id],
      name: 'incident_action_links_incident_tenant_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.organizationId, table.authorizationRequestId],
      foreignColumns: [authorizationRequests.organizationId, authorizationRequests.id],
      name: 'incident_action_links_action_tenant_fk',
    }).onDelete('restrict'),
    index('incident_action_links_org_action_time_idx').on(
      table.organizationId,
      table.authorizationRequestId,
      table.linkedAt,
    ),
  ],
);

export const telemetryDataControls = pgTable(
  'telemetry_data_controls',
  {
    approvalContextMode: telemetryCaptureModeEnum('approval_context_mode').notNull(),
    environmentId: uuid('environment_id').notNull(),
    externalReferenceMode: telemetryCaptureModeEnum('external_reference_mode').notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    resultMetadataMode: telemetryCaptureModeEnum('result_metadata_mode').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    updatedByUserId: uuid('updated_by_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    version: integer('version').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.environmentId] }),
    foreignKey({
      columns: [table.organizationId, table.environmentId],
      foreignColumns: [environments.organizationId, environments.id],
      name: 'telemetry_data_controls_environment_tenant_fk',
    }).onDelete('restrict'),
    check('telemetry_data_controls_version_check', sql`${table.version} > 0`),
    check(
      'telemetry_data_controls_external_reference_mode_check',
      sql`${table.externalReferenceMode} in ('reject', 'allow_safe')`,
    ),
  ],
);

export const telemetryDataControlKeys = pgTable(
  'telemetry_data_control_keys',
  {
    category: telemetryMetadataCategoryEnum('category').notNull(),
    disposition: telemetryKeyDispositionEnum('disposition').notNull(),
    environmentId: uuid('environment_id').notNull(),
    normalizedKey: varchar('normalized_key', { length: 64 }).notNull(),
    organizationId: uuid('organization_id').notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.organizationId,
        table.environmentId,
        table.category,
        table.disposition,
        table.normalizedKey,
      ],
    }),
    foreignKey({
      columns: [table.organizationId, table.environmentId],
      foreignColumns: [telemetryDataControls.organizationId, telemetryDataControls.environmentId],
      name: 'telemetry_data_control_keys_settings_fk',
    }).onDelete('restrict'),
    check(
      'telemetry_data_control_keys_normalized_check',
      sql`${table.normalizedKey} ~ '^[a-z][a-z0-9_]{0,63}$'`,
    ),
  ],
);

export const userSessions = pgTable(
  'user_sessions',
  {
    activeOrganizationId: uuid('active_organization_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    id: uuid('id').primaryKey(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    tokenVerifier: varchar('token_verifier', { length: 64 }).notNull(),
    verifierVersion: smallint('verifier_version').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
  },
  (table) => [
    uniqueIndex('user_sessions_verifier_unique').on(table.tokenVerifier),
    index('user_sessions_user_state_idx').on(table.userId, table.revokedAt, table.expiresAt),
    index('user_sessions_expires_idx').on(table.expiresAt),
    index('user_sessions_active_org_idx').on(table.activeOrganizationId),
    check('user_sessions_verifier_length_check', sql`char_length(${table.tokenVerifier}) = 64`),
    check('user_sessions_verifier_version_check', sql`${table.verifierVersion} = 1`),
    foreignKey({
      columns: [table.activeOrganizationId, table.userId],
      foreignColumns: [organizationMemberships.organizationId, organizationMemberships.userId],
      name: 'user_sessions_active_membership_fk',
    }).onDelete('restrict'),
  ],
);

export const auditEvents = pgTable(
  'audit_events',
  {
    actorType: auditActorTypeEnum('actor_type').notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'restrict' }),
    eventId: uuid('event_id').primaryKey(),
    eventType: varchar('event_type', { length: 96 }).notNull(),
    metadata: jsonb('metadata').$type<SafeAuditMetadata>().notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    organizationId: uuid('organization_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    outcome: auditOutcomeEnum('outcome').notNull(),
    reasonCode: varchar('reason_code', { length: 64 }),
    requestId: varchar('request_id', { length: 128 }),
    schemaVersion: smallint('schema_version').notNull(),
    targetId: uuid('target_id'),
    targetType: varchar('target_type', { length: 64 }).notNull(),
  },
  (table) => [
    index('audit_events_org_time_idx').on(table.organizationId, table.occurredAt),
    index('audit_events_actor_time_idx').on(table.actorUserId, table.occurredAt),
    index('audit_events_type_time_idx').on(table.eventType, table.occurredAt),
    check('audit_events_schema_version_check', sql`${table.schemaVersion} > 0`),
  ],
);
