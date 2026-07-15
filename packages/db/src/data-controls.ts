import { and, asc, eq, sql } from 'drizzle-orm';

import {
  DomainError,
  isProtectedTelemetryKey,
  normalizeTelemetryKey,
  type TelemetryCaptureMode,
  type TelemetryMetadataCategory,
  type UpdateTelemetryDataControlsInput,
} from '@bastion/shared';

import { auditEventRow, createAuditEvent } from './audit-writer.js';
import type { SessionContext } from './domain.js';
import type { DatabaseRuntime } from './index.js';
import {
  auditEvents,
  environments,
  telemetryDataControlKeys,
  telemetryDataControls,
} from './schema.js';
import {
  authorizeTenantMutation,
  authorizeTenantRead,
  type TenantTransaction,
} from './tenant-access.js';

export type TelemetryDataControl = Readonly<{
  approvalContextAllowedKeys: readonly string[];
  approvalContextBlockedKeys: readonly string[];
  approvalContextMode: TelemetryCaptureMode;
  environmentId: string;
  environmentName: string;
  externalReferenceMode: 'reject' | 'allow_safe';
  resultMetadataAllowedKeys: readonly string[];
  resultMetadataBlockedKeys: readonly string[];
  resultMetadataMode: TelemetryCaptureMode;
  version: number;
}>;

type RuntimeDataControl = Omit<TelemetryDataControl, 'environmentName'>;

const DEFAULT_CONTROL = Object.freeze({
  approvalContextAllowedKeys: [],
  approvalContextBlockedKeys: [],
  approvalContextMode: 'allow_safe',
  externalReferenceMode: 'allow_safe',
  resultMetadataAllowedKeys: [],
  resultMetadataBlockedKeys: [],
  resultMetadataMode: 'allow_safe',
  version: 0,
} as const);

/** Internal runtime signal. It carries no customer metadata and is never exposed directly. */
export class TelemetryDataControlRejected extends Error {}

function groupKeys(
  rows: readonly Readonly<{
    category: TelemetryMetadataCategory;
    disposition: 'allow' | 'block';
    normalizedKey: string;
  }>[],
) {
  const result = {
    approvalContextAllowedKeys: [] as string[],
    approvalContextBlockedKeys: [] as string[],
    resultMetadataAllowedKeys: [] as string[],
    resultMetadataBlockedKeys: [] as string[],
  };
  for (const row of rows) {
    const prefix = row.category === 'approval_context' ? 'approvalContext' : 'resultMetadata';
    const suffix = row.disposition === 'allow' ? 'AllowedKeys' : 'BlockedKeys';
    result[`${prefix}${suffix}` as keyof typeof result].push(row.normalizedKey);
  }
  return result;
}

async function readRuntimeDataControl(
  transaction: TenantTransaction,
  organizationId: string,
  environmentId: string,
): Promise<RuntimeDataControl> {
  const rows = await transaction.execute<{
    approvalContextMode: TelemetryCaptureMode;
    externalReferenceMode: TelemetryCaptureMode;
    resultMetadataMode: TelemetryCaptureMode;
    version: number;
  }>(
    sql`select ${telemetryDataControls.approvalContextMode} as "approvalContextMode", ${telemetryDataControls.externalReferenceMode} as "externalReferenceMode", ${telemetryDataControls.resultMetadataMode} as "resultMetadataMode", ${telemetryDataControls.version} as "version" from ${telemetryDataControls} where ${telemetryDataControls.organizationId} = ${organizationId} and ${telemetryDataControls.environmentId} = ${environmentId} for share`,
  );
  const row = rows.rows[0];
  if (row === undefined) return { ...DEFAULT_CONTROL, environmentId };
  const keys = await transaction
    .select({
      category: telemetryDataControlKeys.category,
      disposition: telemetryDataControlKeys.disposition,
      normalizedKey: telemetryDataControlKeys.normalizedKey,
    })
    .from(telemetryDataControlKeys)
    .where(
      and(
        eq(telemetryDataControlKeys.organizationId, organizationId),
        eq(telemetryDataControlKeys.environmentId, environmentId),
      ),
    )
    .orderBy(asc(telemetryDataControlKeys.normalizedKey));
  if (row.externalReferenceMode === 'allowlist') throw new DomainError('invalid_input');
  return {
    ...groupKeys(keys),
    approvalContextMode: row.approvalContextMode,
    environmentId,
    externalReferenceMode: row.externalReferenceMode,
    resultMetadataMode: row.resultMetadataMode,
    version: row.version,
  };
}

export async function listTelemetryDataControls(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
): Promise<readonly TelemetryDataControl[]> {
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'data_controls:view');
    const environmentRows = await transaction
      .select({ id: environments.id, name: environments.name })
      .from(environments)
      .where(eq(environments.organizationId, organizationId))
      .orderBy(asc(environments.name), asc(environments.id));
    const controls: TelemetryDataControl[] = [];
    for (const environment of environmentRows) {
      controls.push({
        ...(await readRuntimeDataControl(transaction, organizationId, environment.id)),
        environmentName: environment.name,
      });
    }
    return controls;
  });
}

function rowsForKeys(organizationId: string, input: UpdateTelemetryDataControlsInput) {
  return [
    ...input.approvalContextAllowedKeys.map((normalizedKey) => ({
      category: 'approval_context' as const,
      disposition: 'allow' as const,
      environmentId: input.environmentId,
      normalizedKey,
      organizationId,
    })),
    ...input.approvalContextBlockedKeys.map((normalizedKey) => ({
      category: 'approval_context' as const,
      disposition: 'block' as const,
      environmentId: input.environmentId,
      normalizedKey,
      organizationId,
    })),
    ...input.resultMetadataAllowedKeys.map((normalizedKey) => ({
      category: 'result_metadata' as const,
      disposition: 'allow' as const,
      environmentId: input.environmentId,
      normalizedKey,
      organizationId,
    })),
    ...input.resultMetadataBlockedKeys.map((normalizedKey) => ({
      category: 'result_metadata' as const,
      disposition: 'block' as const,
      environmentId: input.environmentId,
      normalizedKey,
      organizationId,
    })),
  ];
}

export async function updateTelemetryDataControls(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  input: UpdateTelemetryDataControlsInput,
  requestId: string,
  now: Date = new Date(),
): Promise<void> {
  await database.db.transaction(async (transaction) => {
    await authorizeTenantMutation(
      transaction,
      context,
      organizationId,
      'data_controls:manage',
      now,
    );
    const environment = await transaction.execute<{ id: string }>(
      sql`select ${environments.id} as "id" from ${environments} where ${environments.organizationId} = ${organizationId} and ${environments.id} = ${input.environmentId} for update`,
    );
    if (environment.rows.length !== 1) throw new DomainError('not_found');
    const existing = await transaction.execute<{ version: number }>(
      sql`select ${telemetryDataControls.version} as "version" from ${telemetryDataControls} where ${telemetryDataControls.organizationId} = ${organizationId} and ${telemetryDataControls.environmentId} = ${input.environmentId} for update`,
    );
    const currentVersion = existing.rows[0]?.version ?? 0;
    if (currentVersion !== input.expectedVersion) throw new DomainError('stale_revision');
    const version = currentVersion + 1;
    if (currentVersion === 0) {
      await transaction.insert(telemetryDataControls).values({
        approvalContextMode: input.approvalContextMode,
        environmentId: input.environmentId,
        externalReferenceMode: input.externalReferenceMode,
        organizationId,
        resultMetadataMode: input.resultMetadataMode,
        updatedAt: now,
        updatedByUserId: context.userId,
        version,
      });
    } else {
      await transaction
        .update(telemetryDataControls)
        .set({
          approvalContextMode: input.approvalContextMode,
          externalReferenceMode: input.externalReferenceMode,
          resultMetadataMode: input.resultMetadataMode,
          updatedAt: now,
          updatedByUserId: context.userId,
          version,
        })
        .where(
          and(
            eq(telemetryDataControls.organizationId, organizationId),
            eq(telemetryDataControls.environmentId, input.environmentId),
          ),
        );
      await transaction
        .delete(telemetryDataControlKeys)
        .where(
          and(
            eq(telemetryDataControlKeys.organizationId, organizationId),
            eq(telemetryDataControlKeys.environmentId, input.environmentId),
          ),
        );
    }
    const keyRows = rowsForKeys(organizationId, input);
    if (keyRows.length > 0) await transaction.insert(telemetryDataControlKeys).values(keyRows);
    await transaction.insert(auditEvents).values(
      auditEventRow(
        createAuditEvent({
          actorType: 'user',
          actorUserId: context.userId,
          eventType: 'data_controls.updated',
          metadata: {
            approvalAllowedCount: input.approvalContextAllowedKeys.length,
            approvalBlockedCount: input.approvalContextBlockedKeys.length,
            approvalContextMode: input.approvalContextMode,
            environmentId: input.environmentId,
            externalReferenceMode: input.externalReferenceMode,
            resultAllowedCount: input.resultMetadataAllowedKeys.length,
            resultBlockedCount: input.resultMetadataBlockedKeys.length,
            resultMetadataMode: input.resultMetadataMode,
            version,
          },
          now,
          organizationId,
          requestId,
          targetId: input.environmentId,
          targetType: 'environment_data_controls',
        }),
      ),
    );
  });
}

function assertObjectKeysAllowed(
  value: Readonly<Record<string, unknown>> | undefined,
  mode: TelemetryCaptureMode,
  allowedKeys: readonly string[],
  blockedKeys: readonly string[],
): void {
  if (value === undefined) return;
  if (mode === 'reject') throw new TelemetryDataControlRejected();
  const allowed = new Set(allowedKeys);
  const blocked = new Set(blockedKeys);
  const seen = new Set<string>();
  for (const key of Object.keys(value)) {
    const normalized = normalizeTelemetryKey(key);
    if (
      normalized === null ||
      seen.has(normalized) ||
      isProtectedTelemetryKey(normalized) ||
      blocked.has(normalized) ||
      (mode === 'allowlist' && !allowed.has(normalized))
    ) {
      throw new TelemetryDataControlRejected();
    }
    seen.add(normalized);
  }
}

export async function enforceTelemetryDataControls(
  transaction: TenantTransaction,
  organizationId: string,
  environmentId: string,
  input: Readonly<{
    approvalContext?: Readonly<Record<string, unknown>>;
    externalReference?: string;
    resultMetadata?: Readonly<Record<string, unknown>>;
  }>,
): Promise<void> {
  const control = await readRuntimeDataControl(transaction, organizationId, environmentId);
  if (input.externalReference !== undefined && control.externalReferenceMode === 'reject') {
    throw new TelemetryDataControlRejected();
  }
  assertObjectKeysAllowed(
    input.approvalContext,
    control.approvalContextMode,
    control.approvalContextAllowedKeys,
    control.approvalContextBlockedKeys,
  );
  assertObjectKeysAllowed(
    input.resultMetadata,
    control.resultMetadataMode,
    control.resultMetadataAllowedKeys,
    control.resultMetadataBlockedKeys,
  );
}
