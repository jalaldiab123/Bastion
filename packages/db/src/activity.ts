import { and, desc, eq, inArray } from 'drizzle-orm';

import {
  ADMINISTRATIVE_EVENT_LABELS,
  ADMINISTRATIVE_EVENT_TYPES,
  isAdministrativeEventType,
} from '@bastion/audit';

import type { SessionContext } from './domain.js';
import type { DatabaseRuntime } from './index.js';
import { auditEvents, users } from './schema.js';
import { authorizeTenantRead } from './tenant-access.js';

export const ADMINISTRATIVE_ACTIVITY_PAGE_SIZE = 25;

export type AdministrativeActivityItem = Readonly<{
  actorDisplayName: string;
  details?: string;
  eventType: string;
  label: string;
  occurredAt: Date;
}>;

export type AdministrativeActivityPage = Readonly<{
  hasNextPage: boolean;
  items: readonly AdministrativeActivityItem[];
  page: number;
}>;

function activityDetails(
  eventType: string,
  metadata: Readonly<Record<string, boolean | number | string | null>>,
): string | undefined {
  if (eventType === 'membership.added' && typeof metadata.role === 'string') {
    return `Role: ${metadata.role}`;
  }
  if (
    eventType === 'membership.role_changed' &&
    typeof metadata.previousRole === 'string' &&
    typeof metadata.currentRole === 'string'
  ) {
    return `Role changed from ${metadata.previousRole} to ${metadata.currentRole}`;
  }
  if (eventType === 'organization.updated' && metadata.changedField === 'display_name') {
    return 'Display name changed';
  }
  if (eventType === 'environment.updated' && metadata.changedField === 'display_name') {
    return 'Display name changed';
  }
  if (
    eventType === 'agent.updated' &&
    typeof metadata.displayNameChanged === 'boolean' &&
    typeof metadata.descriptionChanged === 'boolean'
  ) {
    if (metadata.displayNameChanged && metadata.descriptionChanged) {
      return 'Display name and description changed';
    }
    return metadata.displayNameChanged ? 'Display name changed' : 'Description changed';
  }
  if (eventType === 'agent.disabled' && typeof metadata.revokedCount === 'number') {
    return `Revoked credentials: ${metadata.revokedCount}`;
  }
  if (
    (eventType === 'agent.credential_issued' || eventType === 'agent.credential_revoked') &&
    typeof metadata.publicPrefix === 'string'
  ) {
    return `Credential prefix: ${metadata.publicPrefix}`;
  }
  if (
    (eventType === 'policy.draft_created' ||
      eventType === 'policy.draft_updated' ||
      eventType === 'policy.version_published') &&
    typeof metadata.versionNumber === 'number' &&
    typeof metadata.draftRevision === 'number'
  ) {
    return `Version ${metadata.versionNumber}, revision ${metadata.draftRevision}`;
  }
  if (eventType === 'policy.version_activated' && typeof metadata.newVersionNumber === 'number') {
    return `Activated version ${metadata.newVersionNumber}`;
  }
  return undefined;
}

export async function listAdministrativeActivity(
  database: DatabaseRuntime,
  context: SessionContext,
  organizationId: string,
  page: number,
): Promise<AdministrativeActivityPage> {
  return database.db.transaction(async (transaction) => {
    await authorizeTenantRead(transaction, context, organizationId, 'activity:view');
    const offset = (page - 1) * ADMINISTRATIVE_ACTIVITY_PAGE_SIZE;
    const rows = await transaction
      .select({
        actorDisplayName: users.displayName,
        eventType: auditEvents.eventType,
        metadata: auditEvents.metadata,
        occurredAt: auditEvents.occurredAt,
      })
      .from(auditEvents)
      .leftJoin(users, eq(users.id, auditEvents.actorUserId))
      .where(
        and(
          eq(auditEvents.organizationId, organizationId),
          inArray(auditEvents.eventType, ADMINISTRATIVE_EVENT_TYPES),
        ),
      )
      .orderBy(desc(auditEvents.occurredAt), desc(auditEvents.eventId))
      .limit(ADMINISTRATIVE_ACTIVITY_PAGE_SIZE + 1)
      .offset(offset);
    const hasNextPage = rows.length > ADMINISTRATIVE_ACTIVITY_PAGE_SIZE;
    const items = rows.slice(0, ADMINISTRATIVE_ACTIVITY_PAGE_SIZE).flatMap((row) => {
      if (!isAdministrativeEventType(row.eventType)) return [];
      const details = activityDetails(row.eventType, row.metadata);
      return [
        {
          actorDisplayName: row.actorDisplayName ?? 'System',
          ...(details === undefined ? {} : { details }),
          eventType: row.eventType,
          label: ADMINISTRATIVE_EVENT_LABELS[row.eventType],
          occurredAt: row.occurredAt,
        },
      ];
    });
    return { hasNextPage, items, page };
  });
}
