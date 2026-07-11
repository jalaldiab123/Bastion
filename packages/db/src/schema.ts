import { sql } from 'drizzle-orm';
import {
  check,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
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
  ENVIRONMENT_STATUSES,
  ENVIRONMENT_TYPES,
  MEMBERSHIP_ROLES,
  MEMBERSHIP_STATUSES,
  ORGANIZATION_STATUSES,
  USER_STATUSES,
  AGENT_STATUSES,
  POLICY_STATUSES,
  POLICY_VERSION_STATUSES,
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
