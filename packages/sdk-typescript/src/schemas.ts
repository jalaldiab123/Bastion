import { z } from 'zod';

const uuid = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });
const effect = z.enum(['allow', 'approval_required', 'deny']);
const approvalStatus = z.enum(['pending', 'approved', 'rejected', 'expired']);
const identifier = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-z][a-z0-9._:-]*$/u);
const jsonScalar = z.union([
  z.string().max(1_024),
  z.number().finite().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
  z.boolean(),
  z.null(),
]);
const dangerousKeys = new Set(['__proto__', 'constructor', 'prototype']);
const attributes = z.custom<Readonly<Record<string, unknown>>>(
  (value) => isSafeJsonTree(value) && encodedBytes(value) <= 16 * 1_024,
);
const boundedScalarRecord = z
  .record(z.string().min(1).max(64), jsonScalar)
  .refine(
    (value) =>
      Object.keys(value).length <= 16 &&
      Object.keys(value).every((key) => !dangerousKeys.has(key)) &&
      encodedBytes(value) <= 4 * 1_024,
  );
export const authorizationRequestSchema = z.strictObject({
  action: identifier,
  approvalContext: boundedScalarRecord.optional(),
  attributes: attributes.optional(),
  resourceType: identifier.optional(),
  schemaVersion: z.literal(1),
  tool: identifier,
});
export const executionStartRequestSchema = z.strictObject({
  authorizationDecisionId: uuid,
  externalReference: z.string().min(1).max(128).optional(),
  schemaVersion: z.literal(1),
});
export const executionResultRequestSchema = z.strictObject({
  outcome: z.enum(['succeeded', 'failed']),
  resultCode: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]{2,63}$/u)
    .optional(),
  resultMetadata: boundedScalarRecord.optional(),
  schemaVersion: z.literal(1),
});
const executionAuthorizationReference = z
  .string()
  .min(32)
  .max(256)
  .regex(/^[A-Za-z0-9_-]+$/u);
const executionAuthorizationExternalReference = z.string().min(1).max(128);
export const executionAuthorizationIssueRequestSchema = z.strictObject({
  authorizationDecisionId: uuid,
  externalReference: executionAuthorizationExternalReference.optional(),
  schemaVersion: z.literal(1),
});
export const executionAuthorizationRedeemRequestSchema = z.strictObject({
  action: identifier,
  approvalContext: boundedScalarRecord.optional(),
  attributes,
  reference: executionAuthorizationReference,
  resourceType: identifier.optional(),
  schemaVersion: z.literal(1),
  tool: identifier,
});
export const executionAuthorizationCompleteRequestSchema = executionResultRequestSchema;
const matchedRule = z.strictObject({
  effect,
  policyId: uuid,
  policyKey: z.string(),
  policyVersion: z.number().int().positive(),
  policyVersionId: uuid,
  reasonCode: z.string(),
  ruleKey: z.string(),
});

export const authorizationResponseSchema = z
  .strictObject({
    approval: z
      .strictObject({
        approvalRequestId: uuid,
        expiresAt: timestamp.nullable(),
        status: approvalStatus,
        statusPath: z.string(),
      })
      .optional(),
    decidedAt: timestamp,
    decisionId: uuid,
    defaulted: z.boolean(),
    effect,
    engineVersion: z.string(),
    idempotentReplay: z.boolean(),
    matchedRules: z.array(matchedRule),
    reasonCode: z.string(),
    requestId: uuid,
    schemaVersion: z.literal(2),
    systemFailure: z.boolean(),
  })
  .refine(
    (value) =>
      (value.effect === 'approval_required' && value.approval !== undefined) ||
      (value.effect !== 'approval_required' && value.approval === undefined),
    { message: 'invalid_authorization_state' },
  );
export const approvalStatusResponseSchema = z
  .strictObject({
    approvalRequestId: uuid,
    authorizationDecisionId: uuid,
    authorizationRequestId: uuid,
    createdAt: timestamp,
    pendingExpiresAt: timestamp,
    reasonCode: z.literal('REJECTED_BY_HUMAN').optional(),
    resolvedAt: timestamp.nullable(),
    schemaVersion: z.literal(1),
    status: approvalStatus,
    validUntil: timestamp.nullable(),
  })
  .refine(
    (value) => {
      if (value.status === 'pending') {
        return (
          value.resolvedAt === null && value.validUntil === null && value.reasonCode === undefined
        );
      }
      if (value.status === 'approved') {
        return (
          value.resolvedAt !== null && value.validUntil !== null && value.reasonCode === undefined
        );
      }
      if (value.status === 'rejected') {
        return (
          value.resolvedAt !== null &&
          value.validUntil === null &&
          value.reasonCode === 'REJECTED_BY_HUMAN'
        );
      }
      return value.validUntil === null || value.resolvedAt !== null;
    },
    { message: 'invalid_approval_state' },
  );
export const executionStartResponseSchema = z.strictObject({
  authorizationDecisionId: uuid,
  authorizationRequestId: uuid,
  executionId: uuid,
  idempotentReplay: z.boolean(),
  schemaVersion: z.literal(1),
  startedAt: timestamp,
  status: z.literal('started'),
});
export const executionResultResponseSchema = z
  .strictObject({
    executionId: uuid,
    idempotentReplay: z.boolean(),
    reportedAt: timestamp,
    resultCode: z.string().nullable(),
    schemaVersion: z.literal(1),
    startedAt: timestamp,
    status: z.enum(['succeeded', 'failed']),
  })
  .refine((value) => value.reportedAt >= value.startedAt, {
    message: 'invalid_execution_timestamps',
  });
export const executionStatusResponseSchema = z
  .strictObject({
    authorizationDecisionId: uuid,
    authorizationRequestId: uuid,
    executionId: uuid,
    reportedAt: timestamp.nullable(),
    resultCode: z.string().nullable(),
    schemaVersion: z.literal(1),
    startedAt: timestamp,
    status: z.enum(['started', 'succeeded', 'failed']),
  })
  .refine(
    (value) =>
      value.status === 'started'
        ? value.reportedAt === null && value.resultCode === null
        : value.reportedAt !== null,
    { message: 'invalid_execution_state' },
  );
export const executionAuthorizationIssueResponseSchema = z.strictObject({
  authorizationDecisionId: uuid,
  authorizationRequestId: uuid,
  expiresAt: timestamp,
  executionAuthorizationId: uuid,
  externalReference: executionAuthorizationExternalReference.nullable(),
  reference: executionAuthorizationReference,
  schemaVersion: z.literal(1),
  status: z.literal('issued'),
});
export const executionAuthorizationRedeemResponseSchema = z.strictObject({
  authorizationDecisionId: uuid,
  authorizationRequestId: uuid,
  canonicalRequestDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  executionAuthorizationId: uuid,
  externalReference: executionAuthorizationExternalReference.nullable(),
  presentedParams: z.strictObject({
    action: identifier,
    approvalContext: boundedScalarRecord.nullable(),
    attributes,
    resourceType: identifier.nullable(),
    tool: identifier,
  }),
  schemaVersion: z.literal(1),
  status: z.literal('redeemed'),
});
export const executionAuthorizationCompleteResponseSchema = z.strictObject({
  completedAt: timestamp,
  executionAuthorizationId: uuid,
  idempotentReplay: z.boolean(),
  resultCode: z.string().nullable(),
  schemaVersion: z.literal(1),
  status: z.enum(['succeeded', 'failed']),
});
export const agentIdentityResponseSchema = z.strictObject({
  identity: z.strictObject({
    agentDisplayName: z.string(),
    agentId: uuid,
    agentStatus: z.literal('active'),
    credentialPublicPrefix: z.string(),
    environmentId: uuid,
    organizationId: uuid,
  }),
  requestId: uuid,
  service: z.literal('bastion-gateway'),
  status: z.literal('authenticated'),
  timestamp,
});
export const errorResponseSchema = z.strictObject({
  error: z.string(),
  requestId: z.string(),
  schemaVersion: z.literal(1),
});

function encodedBytes(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

function isSafeJsonTree(value: unknown): boolean {
  const ancestors = new WeakSet<object>();
  let properties = 0;
  const visit = (item: unknown, depth: number): boolean => {
    if (item === null || typeof item === 'boolean' || typeof item === 'string') {
      return typeof item !== 'string' || item.length <= 1_024;
    }
    if (typeof item === 'number') return Number.isFinite(item) && Number.isSafeInteger(item);
    if (typeof item !== 'object' || depth > 8 || ancestors.has(item)) return false;
    ancestors.add(item);
    try {
      if (Array.isArray(item)) {
        if (item.length > 32) return false;
        return item.every((child) => visit(child, depth + 1));
      }
      const prototype = Object.getPrototypeOf(item);
      if (prototype !== Object.prototype && prototype !== null) return false;
      for (const key of Reflect.ownKeys(item)) {
        if (typeof key !== 'string' || key.length > 64 || dangerousKeys.has(key)) return false;
        properties += 1;
        if (properties > 128) return false;
        const descriptor = Object.getOwnPropertyDescriptor(item, key);
        if (
          descriptor === undefined ||
          !('value' in descriptor) ||
          !visit(descriptor.value, depth + 1)
        ) {
          return false;
        }
      }
      return true;
    } finally {
      ancestors.delete(item);
    }
  };
  return visit(value, 0);
}
