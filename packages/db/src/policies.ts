import { randomUUID } from 'node:crypto';

import { and, asc, desc, eq, sql } from 'drizzle-orm';

import {
  canonicalizePolicyDocument,
  evaluatePolicyVersions,
  hashPolicyDocument,
  MAX_ACTIVE_POLICY_VERSIONS,
  MAX_SIMULATION_ATTRIBUTES_BYTES,
  parseBoundedPolicyJson,
  validatePolicyDocument,
  verifyPolicyDocumentHash,
  type ActivePolicyVersion,
  type PolicyDocument,
  type PolicyEvaluationResult,
} from '@bastion/policy-engine';
import {
  createPolicyInputSchema,
  DomainError,
  opaqueIdSchema,
  publishPolicyVersionInputSchema,
  simulatePolicyInputSchema,
  updatePolicyDraftInputSchema,
  updatePolicyInputSchema,
  type PolicyStatus,
  type PolicyVersionStatus,
} from '@bastion/shared';

import { auditEventRow, createAuditEvent } from './audit-writer.js';
import type { SessionContext } from './domain.js';
import { hasDatabaseErrorCode } from './domain.js';
import type { DatabaseRuntime } from './index.js';
import { agents, auditEvents, environments, policies, policyVersions } from './schema.js';
import {
  authorizeTenantMutation,
  authorizeTenantRead,
  type TenantTransaction,
} from './tenant-access.js';

const EMPTY_POLICY_DOCUMENT: PolicyDocument = Object.freeze({
  rules: Object.freeze([]),
  schemaVersion: 1,
});

export type OrganizationPolicy = Readonly<{
  activeVersionId: string | null;
  activeVersionNumber: number | null;
  createdAt: Date;
  description: string | null;
  displayName: string;
  environmentId: string;
  environmentKey: string;
  environmentName: string;
  id: string;
  key: string;
  status: PolicyStatus;
  updatedAt: Date;
}>;

export type PolicyVersionMetadata = Readonly<{
  createdAt: Date;
  document?: PolicyDocument;
  draftRevision: number;
  id: string;
  publishedAt: Date | null;
  status: PolicyVersionStatus;
  updatedAt: Date;
  versionNumber: number;
}>;

export type PolicyDraft = Readonly<{
  document: PolicyDocument;
  draftRevision: number;
  id: string;
  updatedAt: Date;
  versionNumber: number;
}>;

type LockedPolicy = Readonly<{
  activeVersionId: string | null;
  description: string | null;
  displayName: string;
  environmentId: string;
  key: string;
  status: PolicyStatus;
}>;

function invalidInput(): never {
  throw new DomainError('invalid_input');
}

function requiredResourceId(value: string): string {
  const parsed = opaqueIdSchema.safeParse(value);
  if (!parsed.success) throw new DomainError('not_found');
  return parsed.data;
}

function normalizedDocument(raw: unknown): PolicyDocument {
  const result = validatePolicyDocument(raw);
  if (!result.success) return invalidInput();
  return JSON.parse(canonicalizePolicyDocument(result.data)) as PolicyDocument;
}

function parseDocument(text: string): PolicyDocument {
  try {
    return normalizedDocument(parseBoundedPolicyJson(text));
  } catch {
    return invalidInput();
  }
}

function documentHash(document: PolicyDocument): Buffer {
  return Buffer.from(hashPolicyDocument(document), 'hex');
}

function assertDocumentIntegrity(
  document: unknown,
  hash: Buffer,
): asserts document is PolicyDocument {
  if (!verifyPolicyDocumentHash(document, hash.toString('hex'))) {
    throw new Error('Policy document integrity check failed');
  }
}

async function lockPolicy(
  transaction: TenantTransaction,
  organizationId: string,
  policyId: string,
): Promise<LockedPolicy> {
  const candidate = await transaction.execute<{ environmentId: string }>(
    sql`select ${policies.environmentId} as "environmentId" from ${policies} where ${policies.organizationId} = ${organizationId} and ${policies.id} = ${policyId}`,
  );
  const environmentId = candidate.rows[0]?.environmentId;
  if (environmentId === undefined) throw new DomainError('not_found');
  const environment = await transaction.execute<{ id: string }>(
    sql`select ${environments.id} as "id" from ${environments} where ${environments.organizationId} = ${organizationId} and ${environments.id} = ${environmentId} for update`,
  );
  if (environment.rows.length !== 1) throw new DomainError('not_found');
  const result = await transaction.execute<LockedPolicy>(
    sql`select ${policies.activeVersionId} as "activeVersionId", ${policies.description} as "description", ${policies.displayName} as "displayName", ${policies.environmentId} as "environmentId", ${policies.key} as "key", ${policies.status} as "status" from ${policies} where ${policies.organizationId} = ${organizationId} and ${policies.id} = ${policyId} for update`,
  );
  const policy = result.rows[0];
  if (policy === undefined) throw new DomainError('not_found');
  return policy;
}

async function activeVersionNumber(
  transaction: TenantTransaction,
  organizationId: string,
  policyId: string,
  activeVersionId: string | null,
): Promise<number | null> {
  if (activeVersionId === null) return null;
  const row = await transaction.execute<{ versionNumber: number }>(
    sql`select ${policyVersions.versionNumber} as "versionNumber" from ${policyVersions} where ${policyVersions.organizationId} = ${organizationId} and ${policyVersions.policyId} = ${policyId} and ${policyVersions.id} = ${activeVersionId}`,
  );
  return row.rows[0]?.versionNumber ?? null;
}

export async function listPolicies(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
): Promise<readonly OrganizationPolicy[]> {
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'policies:view');
    return transaction
      .select({
        activeVersionId: policies.activeVersionId,
        activeVersionNumber: policyVersions.versionNumber,
        createdAt: policies.createdAt,
        description: policies.description,
        displayName: policies.displayName,
        environmentId: policies.environmentId,
        environmentKey: environments.key,
        environmentName: environments.name,
        id: policies.id,
        key: policies.key,
        status: policies.status,
        updatedAt: policies.updatedAt,
      })
      .from(policies)
      .innerJoin(
        environments,
        and(
          eq(environments.organizationId, organizationId),
          eq(environments.id, policies.environmentId),
        ),
      )
      .leftJoin(
        policyVersions,
        and(
          eq(policyVersions.organizationId, organizationId),
          eq(policyVersions.policyId, policies.id),
          eq(policyVersions.id, policies.activeVersionId),
        ),
      )
      .where(eq(policies.organizationId, organizationId))
      .orderBy(asc(environments.name), asc(policies.displayName), asc(policies.id));
  });
}

export async function getPolicy(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  policyId: string,
): Promise<OrganizationPolicy> {
  policyId = requiredResourceId(policyId);
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'policies:view');
    const [policy] = await transaction
      .select({
        activeVersionId: policies.activeVersionId,
        activeVersionNumber: policyVersions.versionNumber,
        createdAt: policies.createdAt,
        description: policies.description,
        displayName: policies.displayName,
        environmentId: policies.environmentId,
        environmentKey: environments.key,
        environmentName: environments.name,
        id: policies.id,
        key: policies.key,
        status: policies.status,
        updatedAt: policies.updatedAt,
      })
      .from(policies)
      .innerJoin(
        environments,
        and(
          eq(environments.organizationId, organizationId),
          eq(environments.id, policies.environmentId),
        ),
      )
      .leftJoin(
        policyVersions,
        and(
          eq(policyVersions.organizationId, organizationId),
          eq(policyVersions.policyId, policyId),
          eq(policyVersions.id, policies.activeVersionId),
        ),
      )
      .where(and(eq(policies.organizationId, organizationId), eq(policies.id, policyId)))
      .limit(1);
    if (policy === undefined) throw new DomainError('not_found');
    return policy;
  });
}

export async function listPolicyVersions(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  policyId: string,
): Promise<readonly PolicyVersionMetadata[]> {
  policyId = requiredResourceId(policyId);
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'policy_versions:view');
    const policy = await transaction.execute<{ id: string }>(
      sql`select ${policies.id} as "id" from ${policies} where ${policies.organizationId} = ${organizationId} and ${policies.id} = ${policyId}`,
    );
    if (policy.rows.length !== 1) throw new DomainError('not_found');
    const versions = await transaction
      .select({
        createdAt: policyVersions.createdAt,
        document: sql<PolicyDocument | null>`case when ${policyVersions.status} = 'published' then ${policyVersions.document} else null end`,
        documentHash: sql<Buffer | null>`case when ${policyVersions.status} = 'published' then ${policyVersions.documentHash} else null end`,
        draftRevision: policyVersions.draftRevision,
        id: policyVersions.id,
        publishedAt: policyVersions.publishedAt,
        status: policyVersions.status,
        updatedAt: policyVersions.updatedAt,
        versionNumber: policyVersions.versionNumber,
      })
      .from(policyVersions)
      .where(
        and(
          eq(policyVersions.organizationId, organizationId),
          eq(policyVersions.policyId, policyId),
        ),
      )
      .orderBy(desc(policyVersions.versionNumber), desc(policyVersions.id));
    return versions.map(({ documentHash: hash, ...version }) => {
      if (version.status === 'draft') {
        return {
          createdAt: version.createdAt,
          draftRevision: version.draftRevision,
          id: version.id,
          publishedAt: version.publishedAt,
          status: version.status,
          updatedAt: version.updatedAt,
          versionNumber: version.versionNumber,
        };
      }
      if (version.document === null || hash === null) {
        throw new Error('Published policy document is unavailable');
      }
      assertDocumentIntegrity(version.document, hash);
      return {
        createdAt: version.createdAt,
        document: version.document,
        draftRevision: version.draftRevision,
        id: version.id,
        publishedAt: version.publishedAt,
        status: version.status,
        updatedAt: version.updatedAt,
        versionNumber: version.versionNumber,
      };
    });
  });
}

export async function getPolicyDraft(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  policyId: string,
): Promise<PolicyDraft | null> {
  policyId = requiredResourceId(policyId);
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'policy_drafts:manage');
    const policy = await transaction.execute<{ id: string }>(
      sql`select ${policies.id} as "id" from ${policies} where ${policies.organizationId} = ${organizationId} and ${policies.id} = ${policyId}`,
    );
    if (policy.rows.length !== 1) throw new DomainError('not_found');
    const [draft] = await transaction
      .select({
        document: policyVersions.document,
        documentHash: policyVersions.documentHash,
        draftRevision: policyVersions.draftRevision,
        id: policyVersions.id,
        updatedAt: policyVersions.updatedAt,
        versionNumber: policyVersions.versionNumber,
      })
      .from(policyVersions)
      .where(
        and(
          eq(policyVersions.organizationId, organizationId),
          eq(policyVersions.policyId, policyId),
          eq(policyVersions.status, 'draft'),
        ),
      )
      .limit(1);
    if (draft === undefined) return null;
    const { documentHash: hash, ...result } = draft;
    assertDocumentIntegrity(result.document, hash);
    return result;
  });
}

export async function createPolicy(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  rawInput: Readonly<{
    description: string | null;
    displayName: string;
    environmentId: string;
    key: string;
  }>,
  requestId: string,
  now: Date = new Date(),
): Promise<string> {
  const parsed = createPolicyInputSchema.safeParse(rawInput);
  if (!parsed.success) return invalidInput();
  const input = parsed.data;
  try {
    return await database.db.transaction(async (transaction) => {
      await authorizeTenantMutation(transaction, context, organizationId, 'policies:create', now);
      const environment = await transaction.execute<{ id: string }>(
        sql`select ${environments.id} as "id" from ${environments} where ${environments.organizationId} = ${organizationId} and ${environments.id} = ${input.environmentId} and ${environments.status} = 'active' for update`,
      );
      if (environment.rows.length !== 1) throw new DomainError('not_found');
      const policyId = randomUUID();
      const versionId = randomUUID();
      await transaction.insert(policies).values({
        activeVersionId: null,
        createdAt: now,
        createdByUserId: context.userId,
        description: input.description,
        displayName: input.displayName,
        environmentId: input.environmentId,
        id: policyId,
        key: input.key,
        organizationId,
        status: 'active',
        updatedAt: now,
      });
      await transaction.insert(policyVersions).values({
        createdAt: now,
        createdByUserId: context.userId,
        document: EMPTY_POLICY_DOCUMENT,
        documentHash: documentHash(EMPTY_POLICY_DOCUMENT),
        draftRevision: 1,
        id: versionId,
        organizationId,
        policyId,
        publishedAt: null,
        publishedByUserId: null,
        status: 'draft',
        updatedAt: now,
        versionNumber: 1,
      });
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'policy.created',
            metadata: {
              draftRevision: 1,
              environmentId: input.environmentId,
              policyKey: input.key,
              versionNumber: 1,
            },
            now,
            organizationId,
            requestId,
            targetId: policyId,
            targetType: 'policy',
          }),
        ),
      );
      return policyId;
    });
  } catch (error) {
    if (hasDatabaseErrorCode(error, '23505')) throw new DomainError('conflict');
    throw error;
  }
}

export async function updatePolicy(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  rawInput: Readonly<{
    description: string | null;
    displayName: string;
    policyId: string;
  }>,
  requestId: string,
  now: Date = new Date(),
): Promise<void> {
  const parsed = updatePolicyInputSchema.safeParse(rawInput);
  if (!parsed.success) return invalidInput();
  const input = parsed.data;
  await database.db.transaction(async (transaction) => {
    await authorizeTenantMutation(transaction, context, organizationId, 'policies:update', now);
    const current = await lockPolicy(transaction, organizationId, input.policyId);
    const displayNameChanged = current.displayName !== input.displayName;
    const descriptionChanged = current.description !== input.description;
    if (!displayNameChanged && !descriptionChanged) return;
    await transaction
      .update(policies)
      .set({ description: input.description, displayName: input.displayName, updatedAt: now })
      .where(and(eq(policies.organizationId, organizationId), eq(policies.id, input.policyId)));
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'policy.updated',
          metadata: { descriptionChanged, displayNameChanged },
          now,
          organizationId,
          requestId,
          targetId: input.policyId,
          targetType: 'policy',
        }),
      ),
    );
  });
}

export async function createPolicyDraft(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  policyId: string,
  requestId: string,
  now: Date = new Date(),
): Promise<string> {
  policyId = requiredResourceId(policyId);
  try {
    return await database.db.transaction(async (transaction) => {
      await authorizeTenantMutation(
        transaction,
        context,
        organizationId,
        'policy_drafts:manage',
        now,
      );
      const policy = await lockPolicy(transaction, organizationId, policyId);
      if (policy.status !== 'active') throw new DomainError('not_found');
      const existing = await transaction.execute<{ id: string }>(
        sql`select ${policyVersions.id} as "id" from ${policyVersions} where ${policyVersions.organizationId} = ${organizationId} and ${policyVersions.policyId} = ${policyId} and ${policyVersions.status} = 'draft' for update`,
      );
      if (existing.rows[0] !== undefined) throw new DomainError('conflict');
      const source =
        policy.activeVersionId === null
          ? { document: EMPTY_POLICY_DOCUMENT, versionNumber: 0 }
          : (
              await transaction.execute<{
                document: PolicyDocument;
                documentHash: Buffer;
                versionNumber: number;
              }>(
                sql`select ${policyVersions.document} as "document", ${policyVersions.documentHash} as "documentHash", ${policyVersions.versionNumber} as "versionNumber" from ${policyVersions} where ${policyVersions.organizationId} = ${organizationId} and ${policyVersions.policyId} = ${policyId} and ${policyVersions.id} = ${policy.activeVersionId} and ${policyVersions.status} = 'published' for update`,
              )
            ).rows[0];
      if (source === undefined) throw new DomainError('not_found');
      if ('documentHash' in source) assertDocumentIntegrity(source.document, source.documentHash);
      const maximum = await transaction.execute<{ value: number }>(
        sql`select coalesce(max(${policyVersions.versionNumber}), 0)::int as "value" from ${policyVersions} where ${policyVersions.organizationId} = ${organizationId} and ${policyVersions.policyId} = ${policyId}`,
      );
      const versionNumber = (maximum.rows[0]?.value ?? 0) + 1;
      const versionId = randomUUID();
      await transaction.insert(policyVersions).values({
        createdAt: now,
        createdByUserId: context.userId,
        document: source.document,
        documentHash: documentHash(source.document),
        draftRevision: 1,
        id: versionId,
        organizationId,
        policyId,
        publishedAt: null,
        publishedByUserId: null,
        status: 'draft',
        updatedAt: now,
        versionNumber,
      });
      await transaction.insert(auditEvents).values(
        auditEventRow(
          createAuditEvent({
            actorType: 'user',
            actorUserId: context.userId,
            eventType: 'policy.draft_created',
            metadata: { draftRevision: 1, versionNumber },
            now,
            organizationId,
            requestId,
            targetId: versionId,
            targetType: 'policy_version',
          }),
        ),
      );
      return versionId;
    });
  } catch (error) {
    if (hasDatabaseErrorCode(error, '23505')) throw new DomainError('conflict');
    throw error;
  }
}

export async function updatePolicyDraft(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  rawInput: Readonly<{
    document: string;
    expectedRevision: number;
    policyId: string;
    versionId: string;
  }>,
  requestId: string,
  now: Date = new Date(),
): Promise<number> {
  const parsed = updatePolicyDraftInputSchema.safeParse(rawInput);
  if (!parsed.success) return invalidInput();
  const input = parsed.data;
  const document = parseDocument(input.document);
  return database.db.transaction(async (transaction) => {
    await authorizeTenantMutation(
      transaction,
      context,
      organizationId,
      'policy_drafts:manage',
      now,
    );
    const policy = await lockPolicy(transaction, organizationId, input.policyId);
    if (policy.status !== 'active') throw new DomainError('not_found');
    const current = await transaction.execute<{
      draftRevision: number;
      status: PolicyVersionStatus;
      versionNumber: number;
    }>(
      sql`select ${policyVersions.draftRevision} as "draftRevision", ${policyVersions.status} as "status", ${policyVersions.versionNumber} as "versionNumber" from ${policyVersions} where ${policyVersions.organizationId} = ${organizationId} and ${policyVersions.policyId} = ${input.policyId} and ${policyVersions.id} = ${input.versionId} for update`,
    );
    const version = current.rows[0];
    if (version === undefined || version.status !== 'draft') throw new DomainError('not_found');
    if (version.draftRevision !== input.expectedRevision) throw new DomainError('stale_revision');
    const nextRevision = version.draftRevision + 1;
    await transaction
      .update(policyVersions)
      .set({
        document,
        documentHash: documentHash(document),
        draftRevision: nextRevision,
        updatedAt: now,
      })
      .where(
        and(
          eq(policyVersions.organizationId, organizationId),
          eq(policyVersions.policyId, input.policyId),
          eq(policyVersions.id, input.versionId),
        ),
      );
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'policy.draft_updated',
          metadata: { draftRevision: nextRevision, versionNumber: version.versionNumber },
          now,
          organizationId,
          requestId,
          targetId: input.versionId,
          targetType: 'policy_version',
        }),
      ),
    );
    return nextRevision;
  });
}

export async function publishPolicyVersion(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  policyId: string,
  versionId: string,
  expectedRevision: number,
  requestId: string,
  now: Date = new Date(),
): Promise<void> {
  const parsed = publishPolicyVersionInputSchema.safeParse({
    expectedRevision,
    policyId,
    versionId,
  });
  if (!parsed.success) return invalidInput();
  ({ expectedRevision, policyId, versionId } = parsed.data);
  await database.db.transaction(async (transaction) => {
    await authorizeTenantMutation(
      transaction,
      context,
      organizationId,
      'policy_versions:manage',
      now,
    );
    const policy = await lockPolicy(transaction, organizationId, policyId);
    if (policy.status !== 'active') throw new DomainError('not_found');
    const current = await transaction.execute<{
      document: PolicyDocument;
      documentHash: Buffer;
      draftRevision: number;
      status: PolicyVersionStatus;
      versionNumber: number;
    }>(
      sql`select ${policyVersions.document} as "document", ${policyVersions.documentHash} as "documentHash", ${policyVersions.draftRevision} as "draftRevision", ${policyVersions.status} as "status", ${policyVersions.versionNumber} as "versionNumber" from ${policyVersions} where ${policyVersions.organizationId} = ${organizationId} and ${policyVersions.policyId} = ${policyId} and ${policyVersions.id} = ${versionId} for update`,
    );
    const version = current.rows[0];
    if (version === undefined || version.status !== 'draft') throw new DomainError('not_found');
    if (version.draftRevision !== expectedRevision) throw new DomainError('stale_revision');
    assertDocumentIntegrity(version.document, version.documentHash);
    normalizedDocument(version.document);
    const previousVersionNumber = await activeVersionNumber(
      transaction,
      organizationId,
      policyId,
      policy.activeVersionId,
    );
    await transaction
      .update(policyVersions)
      .set({
        publishedAt: now,
        publishedByUserId: context.userId,
        status: 'published',
        updatedAt: now,
      })
      .where(
        and(
          eq(policyVersions.organizationId, organizationId),
          eq(policyVersions.policyId, policyId),
          eq(policyVersions.id, versionId),
        ),
      );
    await transaction
      .update(policies)
      .set({ activeVersionId: versionId, updatedAt: now })
      .where(and(eq(policies.organizationId, organizationId), eq(policies.id, policyId)));
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'policy.version_published',
          metadata: { draftRevision: version.draftRevision, versionNumber: version.versionNumber },
          now,
          organizationId,
          requestId,
          targetId: versionId,
          targetType: 'policy_version',
        }),
      ),
    );
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'policy.version_activated',
          metadata: {
            newVersionNumber: version.versionNumber,
            previousVersionNumber,
          },
          now,
          organizationId,
          requestId,
          targetId: versionId,
          targetType: 'policy_version',
        }),
      ),
    );
  });
}

export async function activatePolicyVersion(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  policyId: string,
  versionId: string,
  requestId: string,
  now: Date = new Date(),
): Promise<void> {
  policyId = requiredResourceId(policyId);
  versionId = requiredResourceId(versionId);
  await database.db.transaction(async (transaction) => {
    await authorizeTenantMutation(
      transaction,
      context,
      organizationId,
      'policy_versions:manage',
      now,
    );
    const policy = await lockPolicy(transaction, organizationId, policyId);
    if (policy.status !== 'active') throw new DomainError('not_found');
    const version = await transaction.execute<{
      document: PolicyDocument;
      documentHash: Buffer;
      versionNumber: number;
    }>(
      sql`select ${policyVersions.document} as "document", ${policyVersions.documentHash} as "documentHash", ${policyVersions.versionNumber} as "versionNumber" from ${policyVersions} where ${policyVersions.organizationId} = ${organizationId} and ${policyVersions.policyId} = ${policyId} and ${policyVersions.id} = ${versionId} and ${policyVersions.status} = 'published' for update`,
    );
    const selected = version.rows[0];
    if (selected === undefined) throw new DomainError('not_found');
    assertDocumentIntegrity(selected.document, selected.documentHash);
    if (policy.activeVersionId === versionId) return;
    const previousVersionNumber = await activeVersionNumber(
      transaction,
      organizationId,
      policyId,
      policy.activeVersionId,
    );
    await transaction
      .update(policies)
      .set({ activeVersionId: versionId, updatedAt: now })
      .where(and(eq(policies.organizationId, organizationId), eq(policies.id, policyId)));
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'policy.version_activated',
          metadata: { newVersionNumber: selected.versionNumber, previousVersionNumber },
          now,
          organizationId,
          requestId,
          targetId: versionId,
          targetType: 'policy_version',
        }),
      ),
    );
  });
}

async function changePolicyStatus(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  policyId: string,
  nextStatus: PolicyStatus,
  requestId: string,
  now: Date,
): Promise<void> {
  policyId = requiredResourceId(policyId);
  await database.db.transaction(async (transaction) => {
    await authorizeTenantMutation(
      transaction,
      context,
      organizationId,
      'policies:change_status',
      now,
    );
    const current = await lockPolicy(transaction, organizationId, policyId);
    if (current.status === nextStatus) return;
    if (nextStatus === 'active') {
      const environment = await transaction.execute<{ id: string }>(
        sql`select ${environments.id} as "id" from ${environments} where ${environments.organizationId} = ${organizationId} and ${environments.id} = ${current.environmentId} and ${environments.status} = 'active' for update`,
      );
      if (environment.rows.length !== 1) throw new DomainError('not_found');
    }
    await transaction
      .update(policies)
      .set({ status: nextStatus, updatedAt: now })
      .where(and(eq(policies.organizationId, organizationId), eq(policies.id, policyId)));
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: nextStatus === 'active' ? 'policy.reactivated' : 'policy.archived',
          metadata: { previousStatus: current.status },
          now,
          organizationId,
          requestId,
          targetId: policyId,
          targetType: 'policy',
        }),
      ),
    );
  });
}

export async function archivePolicy(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  policyId: string,
  requestId: string,
  now: Date = new Date(),
): Promise<void> {
  return changePolicyStatus(
    database,
    context,
    organizationId,
    policyId,
    'archived',
    requestId,
    now,
  );
}

export async function reactivatePolicy(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  policyId: string,
  requestId: string,
  now: Date = new Date(),
): Promise<void> {
  return changePolicyStatus(database, context, organizationId, policyId, 'active', requestId, now);
}

export async function simulatePolicies(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  rawInput: Readonly<{
    action: string;
    agentId: string;
    attributes: string;
    environmentId: string;
    resourceType?: string;
    tool: string;
  }>,
): Promise<PolicyEvaluationResult> {
  const parsed = simulatePolicyInputSchema.safeParse(rawInput);
  if (!parsed.success) return invalidInput();
  let attributes: unknown;
  try {
    attributes = parseBoundedPolicyJson(parsed.data.attributes, MAX_SIMULATION_ATTRIBUTES_BYTES);
  } catch {
    return invalidInput();
  }
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'policies:simulate');
    const environment = await transaction.execute<{ id: string }>(
      sql`select ${environments.id} as "id" from ${environments} where ${environments.organizationId} = ${organizationId} and ${environments.id} = ${parsed.data.environmentId} and ${environments.status} = 'active' for share`,
    );
    if (environment.rows.length !== 1) throw new DomainError('not_found');
    const agent = await transaction.execute<{ id: string }>(
      sql`select ${agents.id} as "id" from ${agents} where ${agents.organizationId} = ${organizationId} and ${agents.environmentId} = ${parsed.data.environmentId} and ${agents.id} = ${parsed.data.agentId} and ${agents.status} = 'active' for share`,
    );
    if (agent.rows.length !== 1) throw new DomainError('not_found');
    const rows = await transaction
      .select({
        document: policyVersions.document,
        documentHash: policyVersions.documentHash,
        environmentId: policies.environmentId,
        organizationId: policies.organizationId,
        policyId: policies.id,
        policyKey: policies.key,
        versionNumber: policyVersions.versionNumber,
      })
      .from(policies)
      .innerJoin(
        policyVersions,
        and(
          eq(policyVersions.organizationId, organizationId),
          eq(policyVersions.policyId, policies.id),
          eq(policyVersions.id, policies.activeVersionId),
          eq(policyVersions.status, 'published'),
        ),
      )
      .where(
        and(
          eq(policies.organizationId, organizationId),
          eq(policies.environmentId, parsed.data.environmentId),
          eq(policies.status, 'active'),
        ),
      )
      .orderBy(asc(policies.key), asc(policies.id))
      .limit(MAX_ACTIVE_POLICY_VERSIONS + 1);
    if (rows.length > MAX_ACTIVE_POLICY_VERSIONS) return invalidInput();
    const versions: ActivePolicyVersion[] = rows.map(({ documentHash: hash, ...row }) => {
      assertDocumentIntegrity(row.document, hash);
      return row;
    });
    if (typeof attributes !== 'object' || attributes === null || Array.isArray(attributes)) {
      return invalidInput();
    }
    return evaluatePolicyVersions(
      {
        action: parsed.data.action,
        agentId: parsed.data.agentId,
        attributes,
        environmentId: parsed.data.environmentId,
        organizationId,
        ...(parsed.data.resourceType === undefined || parsed.data.resourceType === ''
          ? {}
          : { resourceType: parsed.data.resourceType }),
        tool: parsed.data.tool,
      },
      versions,
    );
  });
}
