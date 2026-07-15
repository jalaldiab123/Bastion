import { z } from 'zod';

export const GOVERNED_LIFECYCLE_STATES = [
  'denied',
  'allowed_not_started',
  'allow_start_window_expired',
  'awaiting_approval',
  'approval_rejected',
  'approval_expired',
  'approved_not_started',
  'approval_start_window_expired',
  'started',
  'succeeded',
  'failed',
  'unavailable',
] as const;
export type GovernedLifecycleState = (typeof GOVERNED_LIFECYCLE_STATES)[number];

export const INCIDENT_STATUSES = ['open', 'investigating', 'resolved'] as const;
export const INCIDENT_SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export const INCIDENT_EVENT_TYPES = [
  'created',
  'note_added',
  'status_changed',
  'severity_changed',
  'action_linked',
] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];
export type IncidentSeverity = (typeof INCIDENT_SEVERITIES)[number];
export type IncidentEventType = (typeof INCIDENT_EVENT_TYPES)[number];

export const TELEMETRY_CAPTURE_MODES = ['reject', 'allow_safe', 'allowlist'] as const;
export const TELEMETRY_METADATA_CATEGORIES = ['result_metadata', 'approval_context'] as const;
export const TELEMETRY_KEY_DISPOSITIONS = ['allow', 'block'] as const;
export type TelemetryCaptureMode = (typeof TELEMETRY_CAPTURE_MODES)[number];
export type TelemetryMetadataCategory = (typeof TELEMETRY_METADATA_CATEGORIES)[number];
export type TelemetryKeyDisposition = (typeof TELEMETRY_KEY_DISPOSITIONS)[number];

export const BUILT_IN_PROTECTED_TELEMETRY_KEYS = Object.freeze([
  'authorization',
  'authorization_header',
  'cookie',
  'set_cookie',
  'password',
  'passwd',
  'secret',
  'token',
  'access_token',
  'refresh_token',
  'api_key',
  'apikey',
  'private_key',
  'client_secret',
  'credential',
  'session',
] as const);

const PROTECTED_TELEMETRY_KEYS = new Set<string>(BUILT_IN_PROTECTED_TELEMETRY_KEYS);
const PROTECTED_TELEMETRY_KEY_PART =
  /(?:^|_)(?:api_?key|authorization|client_secret|cookie|credential|password|passwd|private_key|secret|session|token)(?:$|_)/u;
const DANGEROUS_PROPERTY_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function containsUnsupportedControlCharacter(value: string, allowTabAndNewline: boolean): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined) continue;
    if (codePoint === 0x7f) return true;
    if (codePoint >= 0x20) continue;
    if (allowTabAndNewline && (codePoint === 0x09 || codePoint === 0x0a)) continue;
    return true;
  }
  return false;
}

export function normalizeTelemetryKey(value: string): string | null {
  const normalized = value
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/[ .\-/]+/gu, '_')
    .replace(/_+/gu, '_')
    .replace(/^_+|_+$/gu, '');
  if (!/^[a-z][a-z0-9_]{0,63}$/u.test(normalized)) return null;
  if (DANGEROUS_PROPERTY_KEYS.has(normalized)) return null;
  return normalized;
}

export function isProtectedTelemetryKey(value: string): boolean {
  const normalized = normalizeTelemetryKey(value);
  return (
    normalized === null ||
    PROTECTED_TELEMETRY_KEYS.has(normalized) ||
    PROTECTED_TELEMETRY_KEY_PART.test(normalized)
  );
}

const normalizedTelemetryKeySchema = z.string().transform((value, context) => {
  const normalized = normalizeTelemetryKey(value);
  if (normalized === null) {
    context.addIssue({ code: 'custom', message: 'invalid metadata key' });
    return z.NEVER;
  }
  return normalized;
});

const incidentSingleLineText = (minimum: number, maximum: number) =>
  z
    .string()
    .transform((value) => value.normalize('NFC').trim())
    .pipe(
      z
        .string()
        .min(minimum)
        .max(maximum)
        .refine((value) => !containsUnsupportedControlCharacter(value, false)),
    );

const incidentMultilineText = (minimum: number, maximum: number) =>
  z
    .string()
    .transform((value) => value.normalize('NFC').replace(/\r\n?/gu, '\n').trim())
    .pipe(
      z
        .string()
        .min(minimum)
        .max(maximum)
        .refine(
          (value) => !containsUnsupportedControlCharacter(value, true),
          'contains unsupported control characters',
        ),
    );

export const incidentStatusSchema = z.enum(INCIDENT_STATUSES);
export const incidentSeveritySchema = z.enum(INCIDENT_SEVERITIES);
export const incidentTitleSchema = incidentSingleLineText(3, 160);
export const incidentSummarySchema = incidentMultilineText(1, 4_000);
export const incidentNoteSchema = incidentMultilineText(1, 2_000);
export const incidentVersionSchema = z.coerce.number().int().min(1).max(2_147_483_647);

const opaqueIdSchema = z.uuid();
export const createIncidentInputSchema = z.strictObject({
  environmentId: z.union([z.literal('').transform(() => null), z.null(), opaqueIdSchema]),
  severity: incidentSeveritySchema,
  summary: incidentSummarySchema,
  title: incidentTitleSchema,
});
export const updateIncidentStatusInputSchema = z.strictObject({
  expectedVersion: incidentVersionSchema,
  incidentId: opaqueIdSchema,
  status: incidentStatusSchema,
});
export const updateIncidentSeverityInputSchema = z.strictObject({
  expectedVersion: incidentVersionSchema,
  incidentId: opaqueIdSchema,
  severity: incidentSeveritySchema,
});
export const addIncidentNoteInputSchema = z.strictObject({
  expectedVersion: incidentVersionSchema,
  incidentId: opaqueIdSchema,
  note: incidentNoteSchema,
});
export const linkIncidentActionInputSchema = z.strictObject({
  authorizationRequestId: opaqueIdSchema,
  expectedVersion: incidentVersionSchema,
  incidentId: opaqueIdSchema,
});

const uniqueNormalizedKeysSchema = z
  .array(normalizedTelemetryKeySchema)
  .max(32)
  .superRefine((keys, context) => {
    if (new Set(keys).size !== keys.length) {
      context.addIssue({ code: 'custom', message: 'metadata keys must be unique' });
    }
  });

export const telemetryCaptureModeSchema = z.enum(TELEMETRY_CAPTURE_MODES);
export const updateTelemetryDataControlsInputSchema = z
  .strictObject({
    approvalContextAllowedKeys: uniqueNormalizedKeysSchema,
    approvalContextBlockedKeys: uniqueNormalizedKeysSchema,
    approvalContextMode: telemetryCaptureModeSchema,
    environmentId: opaqueIdSchema,
    expectedVersion: z.coerce.number().int().min(0).max(2_147_483_646),
    externalReferenceMode: z.enum(['reject', 'allow_safe']),
    resultMetadataAllowedKeys: uniqueNormalizedKeysSchema,
    resultMetadataBlockedKeys: uniqueNormalizedKeysSchema,
    resultMetadataMode: telemetryCaptureModeSchema,
  })
  .superRefine((value, context) => {
    for (const [allowed, blocked, mode, path] of [
      [
        value.approvalContextAllowedKeys,
        value.approvalContextBlockedKeys,
        value.approvalContextMode,
        'approvalContextAllowedKeys',
      ],
      [
        value.resultMetadataAllowedKeys,
        value.resultMetadataBlockedKeys,
        value.resultMetadataMode,
        'resultMetadataAllowedKeys',
      ],
    ] as const) {
      if (mode !== 'allowlist' && allowed.length > 0) {
        context.addIssue({
          code: 'custom',
          message: 'allowed keys require allowlist mode',
          path: [path],
        });
      }
      const blockedSet = new Set(blocked);
      if (allowed.some((key) => blockedSet.has(key))) {
        context.addIssue({
          code: 'custom',
          message: 'allowed and blocked keys overlap',
          path: [path],
        });
      }
      if (allowed.some((key) => isProtectedTelemetryKey(key))) {
        context.addIssue({ code: 'custom', message: 'protected metadata key', path: [path] });
      }
    }
  });
export type UpdateTelemetryDataControlsInput = z.infer<
  typeof updateTelemetryDataControlsInputSchema
>;

export const HISTORY_PAGE_SIZE = 25;
export const HISTORY_DEFAULT_RANGE_DAYS = 7;
export const HISTORY_MAX_RANGE_DAYS = 90;
export const historyCursorSchema = z
  .string()
  .max(256)
  .transform((value, context) => {
    try {
      const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as unknown;
      const parsed = z
        .strictObject({ id: z.uuid(), receivedAt: z.iso.datetime() })
        .safeParse(decoded);
      if (!parsed.success) throw new Error('invalid');
      return { id: parsed.data.id, receivedAt: new Date(parsed.data.receivedAt) } as const;
    } catch {
      context.addIssue({ code: 'custom', message: 'invalid cursor' });
      return z.NEVER;
    }
  });

export function encodeHistoryCursor(input: Readonly<{ id: string; receivedAt: Date }>): string {
  return Buffer.from(
    JSON.stringify({ id: input.id, receivedAt: input.receivedAt.toISOString() }),
    'utf8',
  ).toString('base64url');
}
