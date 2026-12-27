import { sql } from 'drizzle-orm';
import {
  check,
  boolean,
  bigint,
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
  EXECUTION_AUTHORIZATION_STATUSES,
  EXECUTION_OUTCOMES,
  MEMBERSHIP_ROLES,
  MEMBERSHIP_STATUSES,
  ORGANIZATION_STATUSES,
  USER_STATUSES,
  AGENT_CREDENTIAL_SCOPES,
  AGENT_STATUSES,
  POLICY_STATUSES,
  POLICY_VERSION_STATUSES,
  INCIDENT_EVENT_TYPES,
  INCIDENT_SEVERITIES,
  INCIDENT_STATUSES,
  HUMAN_AUTHENTICATION_METHODS,
  HUMAN_AUTH_RATE_SCOPES,
  HUMAN_INVITATION_SOURCES,
  HUMAN_PRE_AUTH_CHALLENGE_TYPES,
  HUMAN_SESSION_REVOCATION_REASONS,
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
export const agentCredentialScopeEnum = pgEnum('agent_credential_scope', AGENT_CREDENTIAL_SCOPES);
export const executionAuthorizationStatusEnum = pgEnum(
  'execution_authorization_status',
  EXECUTION_AUTHORIZATION_STATUSES,
);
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
export const humanAuthenticationMethodEnum = pgEnum(
  'human_authentication_method',
  HUMAN_AUTHENTICATION_METHODS,
);
export const humanAuthRateScopeEnum = pgEnum('human_auth_rate_scope', HUMAN_AUTH_RATE_SCOPES);
export const humanInvitationSourceEnum = pgEnum(
  'human_invitation_source',
  HUMAN_INVITATION_SOURCES,
);
export const humanPreAuthChallengeTypeEnum = pgEnum(
  'human_pre_auth_challenge_type',
  HUMAN_PRE_AUTH_CHALLENGE_TYPES,
);
export const humanSessionRevocationReasonEnum = pgEnum(
  'human_session_revocation_reason',
  HUMAN_SESSION_REVOCATION_REASONS,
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
    displayEmail: varchar('display_email', { length: 320 }),
    displayName: varchar('display_name', { length: 120 }).notNull(),
    id: uuid('id').primaryKey(),
    identityProvider: varchar('identity_provider', { length: 32 }).notNull(),
    identitySubject: varchar('identity_subject', { length: 128 }).notNull(),
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    normalizedEmail: varchar('normalized_email', { length: 320 }).notNull(),
    status: userStatusEnum('status').notNull(),
    securityUpdatedAt: timestamp('security_updated_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    uniqueIndex('users_normalized_email_unique').on(table.normalizedEmail),
    uniqueIndex('users_identity_unique').on(table.identityProvider, table.identitySubject),
    check(
      'users_normalized_email_check',
      sql`${table.normalizedEmail} = lower(btrim(${table.normalizedEmail}))`,
    ),
    check(
      'users_display_email_check',
      sql`${table.displayEmail} is null or ${table.displayEmail} = btrim(${table.displayEmail})`,
    ),
    check(
      'users_local_password_state_check',
      sql`${table.identityProvider} <> 'local_password' or (${table.displayEmail} is not null and ${table.securityUpdatedAt} is not null)`,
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
    credentialScope: agentCredentialScopeEnum('credential_scope').notNull().default('agent'),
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
      'agent_credentials_scope_check',
      sql`${table.credentialScope}::text in ('agent', 'executor')`,
    ),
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

export const executionAuthorizations = pgTable(
  'execution_authorizations',
  {
    agentId: uuid('agent_id').notNull(),
    approvalOutcome: approvalResolutionOutcomeEnum('approval_outcome'),
    approvalRequestId: uuid('approval_request_id'),
    approvalResolutionId: uuid('approval_resolution_id'),
    authorizationDecisionId: uuid('authorization_decision_id').notNull(),
    authorizationRequestId: uuid('authorization_request_id').notNull(),
    completeIdempotencyKeyHash: bytea('complete_idempotency_key_hash'),
    completeRequestHash: bytea('complete_request_hash'),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    decisionEffect: authorizationDecisionEffectEnum('decision_effect').notNull(),
    environmentId: uuid('environment_id').notNull(),
    executorCredentialId: uuid('executor_credential_id'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    externalReference: varchar('external_reference', { length: 128 }),
    id: uuid('id').primaryKey(),
    idempotencyKeyHash: bytea('idempotency_key_hash').notNull(),
    issuedByCredentialId: uuid('issued_by_credential_id').notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    presentedDigest: bytea('presented_digest'),
    redeemIdempotencyKeyHash: bytea('redeem_idempotency_key_hash'),
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
    referenceHash: bytea('reference_hash').notNull(),
    requestDigest: bytea('request_digest').notNull(),
    resultCode: varchar('result_code', { length: 64 }),
    resultMetadata: jsonb('result_metadata').$type<ExecutionResultMetadata>(),
    resultOutcome: executionOutcomeEnum('result_outcome'),
    schemaVersion: smallint('schema_version').notNull(),
    status: executionAuthorizationStatusEnum('status').notNull().default('issued'),
  },
  (table) => [
    unique('execution_authorizations_reference_unique').on(table.referenceHash),
    unique('execution_authorizations_decision_unique').on(table.authorizationDecisionId),
    unique('execution_authorizations_org_scope_id_unique').on(
      table.organizationId,
      table.environmentId,
      table.agentId,
      table.authorizationRequestId,
      table.authorizationDecisionId,
      table.decisionEffect,
      table.id,
    ),
    unique('execution_authorizations_org_agent_idempotency_unique').on(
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
      name: 'execution_authorizations_decision_tenant_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.organizationId, table.agentId, table.issuedByCredentialId],
      foreignColumns: [
        agentCredentials.organizationId,
        agentCredentials.agentId,
        agentCredentials.id,
      ],
      name: 'execution_authorizations_issued_by_tenant_fk',
    }).onDelete('restrict'),
    foreignKey({
      columns: [table.organizationId, table.agentId, table.executorCredentialId],
      foreignColumns: [
        agentCredentials.organizationId,
        agentCredentials.agentId,
        agentCredentials.id,
      ],
      name: 'execution_authorizations_executor_tenant_fk',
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
      name: 'execution_authorizations_approval_request_tenant_fk',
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
      name: 'execution_authorizations_approval_resolution_tenant_fk',
    }).onDelete('restrict'),
    index('execution_authorizations_org_created_idx').on(
      table.organizationId,
      table.createdAt,
      table.id,
    ),
    index('execution_authorizations_org_expiry_idx').on(table.organizationId, table.expiresAt),
    check('execution_authorizations_schema_version_check', sql`${table.schemaVersion} = 1`),
    check(
      'execution_authorizations_hash_lengths_check',
      sql`octet_length(${table.referenceHash}) = 32 and octet_length(${table.requestDigest}) = 32 and octet_length(${table.idempotencyKeyHash}) = 32 and (${table.presentedDigest} is null or octet_length(${table.presentedDigest}) = 32) and (${table.redeemIdempotencyKeyHash} is null or octet_length(${table.redeemIdempotencyKeyHash}) = 32) and (${table.completeIdempotencyKeyHash} is null or octet_length(${table.completeIdempotencyKeyHash}) = 32) and (${table.completeRequestHash} is null or octet_length(${table.completeRequestHash}) = 32)`,
    ),
    check('execution_authorizations_expiry_check', sql`${table.expiresAt} > ${table.createdAt}`),
    check(
      'execution_authorizations_effect_approval_check',
      sql`(${table.decisionEffect} = 'allow' and ${table.approvalRequestId} is null and ${table.approvalResolutionId} is null and ${table.approvalOutcome} is null) or (${table.decisionEffect} = 'approval_required' and ${table.approvalRequestId} is not null and ${table.approvalResolutionId} is not null and ${table.approvalOutcome} = 'approved')`,
    ),
    check(
      'execution_authorizations_lifecycle_check',
      sql`(${table.status}::text = 'issued' and ${table.redeemedAt} is null and ${table.completedAt} is null and ${table.executorCredentialId} is null and ${table.resultOutcome} is null and ${table.presentedDigest} is null) or (${table.status}::text = 'redeemed' and ${table.redeemedAt} is not null and ${table.completedAt} is null and ${table.executorCredentialId} is not null and ${table.resultOutcome} is null and ${table.presentedDigest} is not null and ${table.redeemIdempotencyKeyHash} is not null) or (${table.status}::text in ('succeeded', 'failed') and ${table.redeemedAt} is not null and ${table.completedAt} is not null and ${table.executorCredentialId} is not null and ${table.resultOutcome}::text = ${table.status}::text and ${table.presentedDigest} is not null and ${table.completeIdempotencyKeyHash} is not null and ${table.completeRequestHash} is not null) or (${table.status}::text = 'expired' and ${table.redeemedAt} is null and ${table.completedAt} is null and ${table.executorCredentialId} is null and ${table.resultOutcome} is null) or (${table.status}::text = 'rejected' and ${table.redeemedAt} is null and ${table.completedAt} is null and ${table.resultOutcome} is null and ${table.presentedDigest} is not null)`,
    ),
    check(
      'execution_authorizations_result_code_check',
      sql`${table.resultCode} is null or ${table.resultCode} ~ '^[A-Z][A-Z0-9_]{2,63}$'`,
    ),
    check(
      'execution_authorizations_external_reference_check',
      sql`${table.externalReference} is null or (char_length(${table.externalReference}) between 1 and 128 and ${table.externalReference} = btrim(${table.externalReference}) and ${table.externalReference} !~ '[[:cntrl:]]')`,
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

export const agentExecutionRedeemRateLimits = executionRateLimitTable(
  'agent_execution_redeem_rate_limits',
  'agent_execution_redeem_rate_limits_credential_tenant_fk',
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

export const humanPasswordCredentials = pgTable(
  'human_password_credentials',
  {
    changedAt: timestamp('changed_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    passwordHash: varchar('password_hash', { length: 512 }).notNull(),
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'restrict' }),
  },
  (table) => [
    check(
      'human_password_credentials_hash_check',
      sql`char_length(${table.passwordHash}) between 80 and 512 and ${table.passwordHash} like '$argon2id$%'`,
    ),
  ],
);

function humanOneTimeTokenTable(name: string, userForeignKeyName: string) {
  return pgTable(
    name,
    {
      consumedAt: timestamp('consumed_at', { withTimezone: true }),
      createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
      expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
      id: uuid('id').primaryKey(),
      revokedAt: timestamp('revoked_at', { withTimezone: true }),
      tokenVerifier: bytea('token_verifier').notNull(),
      userId: uuid('user_id').notNull(),
    },
    (table) => [
      foreignKey({
        columns: [table.userId],
        foreignColumns: [users.id],
        name: userForeignKeyName,
      }).onDelete('restrict'),
      uniqueIndex(`${name}_verifier_unique`).on(table.tokenVerifier),
      index(`${name}_user_state_idx`).on(table.userId, table.consumedAt, table.revokedAt),
      check(`${name}_verifier_length_check`, sql`octet_length(${table.tokenVerifier}) = 32`),
      check(`${name}_expiry_check`, sql`${table.expiresAt} > ${table.createdAt}`),
      check(
        `${name}_terminal_state_check`,
        sql`not (${table.consumedAt} is not null and ${table.revokedAt} is not null)`,
      ),
    ],
  );
}

export const emailVerificationTokens = humanOneTimeTokenTable(
  'email_verification_tokens',
  'email_verification_tokens_user_fk',
);

export const passwordResetTokens = humanOneTimeTokenTable(
  'password_reset_tokens',
  'password_reset_tokens_user_fk',
);

export const organizationInvitations = pgTable(
  'organization_invitations',
  {
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedByUserId: uuid('accepted_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    id: uuid('id').primaryKey(),
    invitedByUserId: uuid('invited_by_user_id').references(() => users.id, {
      onDelete: 'restrict',
    }),
    normalizedEmail: varchar('normalized_email', { length: 320 }).notNull(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'restrict' }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    role: membershipRoleEnum('role').notNull(),
    source: humanInvitationSourceEnum('source').notNull(),
    tokenVerifier: bytea('token_verifier').notNull(),
    tokenVersion: integer('token_version').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    unique('organization_invitations_org_id_unique').on(table.organizationId, table.id),
    foreignKey({
      columns: [table.organizationId, table.acceptedByUserId],
      foreignColumns: [organizationMemberships.organizationId, organizationMemberships.userId],
      name: 'organization_invitations_accepted_membership_fk',
    }).onDelete('restrict'),
    uniqueIndex('organization_invitations_verifier_unique').on(table.tokenVerifier),
    uniqueIndex('organization_invitations_one_pending_email_unique')
      .on(table.organizationId, table.normalizedEmail)
      .where(sql`${table.acceptedAt} is null and ${table.revokedAt} is null`),
    index('organization_invitations_org_state_idx').on(
      table.organizationId,
      table.acceptedAt,
      table.revokedAt,
      table.expiresAt,
    ),
    check(
      'organization_invitations_email_check',
      sql`${table.normalizedEmail} = lower(btrim(${table.normalizedEmail}))`,
    ),
    check(
      'organization_invitations_source_check',
      sql`(${table.source} = 'bootstrap' and ${table.invitedByUserId} is null and ${table.role} = 'owner') or (${table.source} = 'member' and ${table.invitedByUserId} is not null)`,
    ),
    check(
      'organization_invitations_acceptance_check',
      sql`(${table.acceptedAt} is null and ${table.acceptedByUserId} is null) or (${table.acceptedAt} is not null and ${table.acceptedByUserId} is not null)`,
    ),
    check(
      'organization_invitations_terminal_state_check',
      sql`not (${table.acceptedAt} is not null and ${table.revokedAt} is not null)`,
    ),
    check(
      'organization_invitations_verifier_length_check',
      sql`octet_length(${table.tokenVerifier}) = 32`,
    ),
    check('organization_invitations_expiry_check', sql`${table.expiresAt} > ${table.createdAt}`),
    check('organization_invitations_version_check', sql`${table.tokenVersion} > 0`),
  ],
);

export const humanMfaCredentials = pgTable(
  'human_mfa_credentials',
  {
    authenticationTag: bytea('authentication_tag').notNull(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    encryptedSecret: bytea('encrypted_secret').notNull(),
    envelopeVersion: smallint('envelope_version').notNull(),
    keyId: varchar('key_id', { length: 32 }).notNull(),
    lastAcceptedStep: bigint('last_accepted_step', { mode: 'number' }),
    nonce: bytea('nonce').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    userId: uuid('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'restrict' }),
  },
  (table) => [
    check('human_mfa_credentials_envelope_version_check', sql`${table.envelopeVersion} = 1`),
    check('human_mfa_credentials_nonce_length_check', sql`octet_length(${table.nonce}) = 12`),
    check(
      'human_mfa_credentials_tag_length_check',
      sql`octet_length(${table.authenticationTag}) = 16`,
    ),
    check(
      'human_mfa_credentials_secret_length_check',
      sql`octet_length(${table.encryptedSecret}) between 20 and 128`,
    ),
    check('human_mfa_credentials_key_id_check', sql`${table.keyId} ~ '^[a-z][a-z0-9_-]{0,31}$'`),
  ],
);

export const humanMfaRecoveryCodes = pgTable(
  'human_mfa_recovery_codes',
  {
    batchId: uuid('batch_id').notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    id: uuid('id').primaryKey(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    verifier: bytea('verifier').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
  },
  (table) => [
    unique('human_mfa_recovery_codes_user_verifier_unique').on(table.userId, table.verifier),
    index('human_mfa_recovery_codes_user_batch_idx').on(table.userId, table.batchId),
    check(
      'human_mfa_recovery_codes_verifier_length_check',
      sql`octet_length(${table.verifier}) = 32`,
    ),
    check(
      'human_mfa_recovery_codes_terminal_state_check',
      sql`not (${table.consumedAt} is not null and ${table.revokedAt} is not null)`,
    ),
  ],
);

export const humanPreAuthenticationChallenges = pgTable(
  'human_pre_authentication_challenges',
  {
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    failureCount: smallint('failure_count').notNull(),
    id: uuid('id').primaryKey(),
    invitationId: uuid('invitation_id').references(() => organizationInvitations.id, {
      onDelete: 'restrict',
    }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    tokenVerifier: bytea('token_verifier').notNull(),
    type: humanPreAuthChallengeTypeEnum('type').notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'restrict' }),
  },
  (table) => [
    uniqueIndex('human_pre_authentication_challenges_verifier_unique').on(table.tokenVerifier),
    index('human_pre_authentication_challenges_user_state_idx').on(
      table.userId,
      table.type,
      table.consumedAt,
      table.revokedAt,
    ),
    check(
      'human_pre_authentication_challenges_subject_check',
      sql`(${table.type} = 'invitation_exchange' and ${table.invitationId} is not null and ${table.userId} is null) or (${table.type} <> 'invitation_exchange' and ${table.userId} is not null and ${table.invitationId} is null)`,
    ),
    check(
      'human_pre_authentication_challenges_verifier_length_check',
      sql`octet_length(${table.tokenVerifier}) = 32`,
    ),
    check(
      'human_pre_authentication_challenges_terminal_state_check',
      sql`not (${table.consumedAt} is not null and ${table.revokedAt} is not null)`,
    ),
    check(
      'human_pre_authentication_challenges_failure_count_check',
      sql`${table.failureCount} between 0 and 20`,
    ),
    check(
      'human_pre_authentication_challenges_expiry_check',
      sql`${table.expiresAt} > ${table.createdAt}`,
    ),
  ],
);

export const humanAuthenticationRateLimits = pgTable(
  'human_authentication_rate_limits',
  {
    keyDigest: bytea('key_digest').notNull(),
    requestCount: smallint('request_count').notNull(),
    scope: humanAuthRateScopeEnum('scope').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    windowStartedAt: timestamp('window_started_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.scope, table.keyDigest] }),
    check(
      'human_authentication_rate_limits_digest_length_check',
      sql`octet_length(${table.keyDigest}) = 32`,
    ),
    check(
      'human_authentication_rate_limits_count_check',
      sql`${table.requestCount} between 1 and 1000`,
    ),
  ],
);

export const userSessions = pgTable(
  'user_sessions',
  {
    activeOrganizationId: uuid('active_organization_id').references(() => organizations.id, {
      onDelete: 'restrict',
    }),
    authenticatedAt: timestamp('authenticated_at', { withTimezone: true }).notNull(),
    authenticationMethod: humanAuthenticationMethodEnum('authentication_method').notNull(),
    clientLabel: varchar('client_label', { length: 80 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    id: uuid('id').primaryKey(),
    idleExpiresAt: timestamp('idle_expires_at', { withTimezone: true }).notNull(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull(),
    mfaVerifiedAt: timestamp('mfa_verified_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    revokedReason: humanSessionRevocationReasonEnum('revoked_reason'),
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
    check(
      'user_sessions_revocation_state_check',
      sql`(${table.revokedAt} is null and ${table.revokedReason} is null) or (${table.revokedAt} is not null and ${table.revokedReason} is not null)`,
    ),
    check(
      'user_sessions_time_check',
      sql`${table.expiresAt} > ${table.createdAt} and ${table.idleExpiresAt} > ${table.createdAt} and ${table.authenticatedAt} >= ${table.createdAt}`,
    ),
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
