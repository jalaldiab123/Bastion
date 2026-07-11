import { randomUUID } from 'node:crypto';

import {
  createAdministrativeAuditMetadata,
  type AdministrativeAuditEventType,
  type AuditActorType,
  type AuditEventInput,
} from '@bastion/audit';

export function createAuditEvent(input: {
  actorType: AuditActorType;
  actorUserId?: string;
  eventType: AdministrativeAuditEventType;
  metadata?: Record<string, boolean | number | string | null>;
  now: Date;
  organizationId?: string;
  outcome?: 'failure' | 'success';
  reasonCode?: string;
  requestId?: string;
  targetId?: string;
  targetType: string;
}): AuditEventInput {
  return {
    actorType: input.actorType,
    ...(input.actorUserId === undefined ? {} : { actorUserId: input.actorUserId }),
    eventId: randomUUID(),
    eventType: input.eventType,
    metadata: createAdministrativeAuditMetadata(input.eventType, input.metadata ?? {}),
    occurredAt: input.now,
    ...(input.organizationId === undefined ? {} : { organizationId: input.organizationId }),
    outcome: input.outcome ?? 'success',
    ...(input.reasonCode === undefined ? {} : { reasonCode: input.reasonCode }),
    ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
    ...(input.targetId === undefined ? {} : { targetId: input.targetId }),
    targetType: input.targetType,
  };
}

export function auditEventRow(input: AuditEventInput) {
  return {
    actorType: input.actorType,
    ...(input.actorUserId === undefined ? {} : { actorUserId: input.actorUserId }),
    eventId: input.eventId,
    eventType: input.eventType,
    metadata: input.metadata,
    occurredAt: input.occurredAt,
    ...(input.organizationId === undefined ? {} : { organizationId: input.organizationId }),
    outcome: input.outcome,
    reasonCode: input.reasonCode,
    requestId: input.requestId,
    schemaVersion: 1,
    targetId: input.targetId,
    targetType: input.targetType,
  };
}
