import { z } from 'zod';

import {
  DANGEROUS_PROPERTY_NAMES,
  MAX_ATTRIBUTE_ARRAY_LENGTH,
  MAX_ATTRIBUTE_DEPTH,
  MAX_ATTRIBUTE_KEY_CHARACTERS,
  MAX_ATTRIBUTE_PROPERTIES,
  MAX_COMPARISON_ARRAY_ENTRIES,
  MAX_CONDITION_PATH_CHARACTERS,
  MAX_CONDITION_PATH_SEGMENTS,
  MAX_CONDITIONS_PER_RULE,
  MAX_JSON_STRUCTURE_DEPTH,
  MAX_MATCH_LIST_ENTRIES,
  MAX_POLICY_DESCRIPTION_CHARACTERS,
  MAX_POLICY_DOCUMENT_BYTES,
  MAX_RULES_PER_POLICY,
  MAX_SCALAR_STRING_CHARACTERS,
  MAX_SIMULATION_ATTRIBUTES_BYTES,
  POLICY_SCHEMA_VERSION,
} from './limits.js';
import type {
  PolicyDocument,
  PolicyValidationIssue,
  PolicyValidationResult,
  TrustedPolicyInput,
} from './types.js';

const normalizedKey = z
  .string()
  .min(3)
  .max(63)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])$/u);
const exactIdentifier = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z][a-z0-9._-]*$/u);
const canonicalUuid = z.uuid().refine((value) => value === value.toLowerCase());
const reasonCode = z
  .string()
  .min(3)
  .max(64)
  .regex(/^[A-Z][A-Z0-9_]*$/u);
const scalarString = z.string().max(MAX_SCALAR_STRING_CHARACTERS);
const finiteNumber = z.number().finite().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const scalar = z.union([scalarString, z.boolean(), finiteNumber, z.null()]);

function hasDuplicate(values: readonly unknown[]): boolean {
  return new Set(values.map((value) => `${typeof value}:${String(value)}`)).size !== values.length;
}

const homogeneousScalarArray = z
  .array(scalar)
  .min(1)
  .max(MAX_COMPARISON_ARRAY_ENTRIES)
  .superRefine((values, context) => {
    const firstType = values[0] === null ? 'null' : typeof values[0];
    if (values.some((value) => (value === null ? 'null' : typeof value) !== firstType)) {
      context.addIssue({ code: 'custom', message: 'array_type_mismatch' });
    }
    if (hasDuplicate(values)) context.addIssue({ code: 'custom', message: 'duplicate_value' });
  });

const conditionPath = z
  .string()
  .max(MAX_CONDITION_PATH_CHARACTERS)
  .superRefine((path, context) => {
    const segments = path.split('.');
    if (
      segments[0] !== 'attributes' ||
      segments.length < 2 ||
      segments.length - 1 > MAX_CONDITION_PATH_SEGMENTS ||
      segments
        .slice(1)
        .some(
          (segment) =>
            !/^[A-Za-z][A-Za-z0-9_]*$/u.test(segment) ||
            segment.length > MAX_ATTRIBUTE_KEY_CHARACTERS ||
            DANGEROUS_PROPERTY_NAMES.has(segment),
        )
    ) {
      context.addIssue({ code: 'custom', message: 'invalid_attribute_path' });
    }
  });

const scalarCondition = z.strictObject({
  operator: z.enum(['eq', 'neq']),
  path: conditionPath,
  value: scalar,
});
const membershipCondition = z.strictObject({
  operator: z.enum(['in', 'not_in']),
  path: conditionPath,
  value: homogeneousScalarArray,
});
const numericCondition = z.strictObject({
  operator: z.enum(['lt', 'lte', 'gt', 'gte']),
  path: conditionPath,
  value: finiteNumber,
});
const existenceCondition = z.strictObject({
  operator: z.enum(['exists', 'not_exists']),
  path: conditionPath,
});
const integerCondition = z.strictObject({
  operator: z.enum(['integer', 'not_integer']),
  path: conditionPath,
});
const condition = z.union([
  scalarCondition,
  membershipCondition,
  numericCondition,
  existenceCondition,
  integerCondition,
]);

function uniqueList<T extends z.ZodType>(item: T, minimum = 0) {
  return z
    .array(item)
    .min(minimum)
    .max(MAX_MATCH_LIST_ENTRIES)
    .superRefine((values, context) => {
      if (hasDuplicate(values)) context.addIssue({ code: 'custom', message: 'duplicate_value' });
    });
}

const policyRule = z.strictObject({
  conditions: z.array(condition).max(MAX_CONDITIONS_PER_RULE),
  description: z.string().trim().min(1).max(MAX_POLICY_DESCRIPTION_CHARACTERS).optional(),
  effect: z.enum(['allow', 'deny', 'approval_required']),
  key: normalizedKey,
  match: z.strictObject({
    actions: uniqueList(exactIdentifier, 1),
    agentIds: uniqueList(canonicalUuid).optional(),
    resourceTypes: uniqueList(exactIdentifier).optional(),
    tools: uniqueList(exactIdentifier, 1),
  }),
  reasonCode,
});

const policyDocumentSchema = z
  .strictObject({
    rules: z.array(policyRule).max(MAX_RULES_PER_POLICY),
    schemaVersion: z.literal(POLICY_SCHEMA_VERSION),
  })
  .superRefine((document, context) => {
    if (hasDuplicate(document.rules.map((rule) => rule.key))) {
      context.addIssue({ code: 'custom', message: 'duplicate_rule_key', path: ['rules'] });
    }
    if (Buffer.byteLength(JSON.stringify(document), 'utf8') > MAX_POLICY_DOCUMENT_BYTES) {
      context.addIssue({ code: 'custom', message: 'oversized_document' });
    }
  });

function safeIssues(error: z.ZodError): readonly PolicyValidationIssue[] {
  return Object.freeze(
    error.issues.map((issue) =>
      Object.freeze({ code: issue.message, path: issue.path.map(String).join('.') }),
    ),
  );
}

function deepFreeze<T>(value: T): T {
  if (typeof value !== 'object' || value === null || Object.isFrozen(value)) return value;
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  return Object.freeze(value);
}

function isPlainDataTree(
  value: unknown,
  depth: number,
  state: { nodes: number },
  ancestors: WeakSet<object>,
): boolean {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    typeof value === 'number'
  ) {
    return true;
  }
  if (typeof value !== 'object' || depth > MAX_JSON_STRUCTURE_DEPTH) return false;
  if (ancestors.has(value)) return false;
  state.nodes += 1;
  if (state.nodes > 4_096) return false;
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (Reflect.ownKeys(value).some((key) => key !== 'length' && !/^\d+$/u.test(String(key)))) {
        return false;
      }
      for (let index = 0; index < value.length; index += 1) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (
          descriptor === undefined ||
          !('value' in descriptor) ||
          !isPlainDataTree(descriptor.value, depth + 1, state, ancestors)
        ) {
          return false;
        }
      }
      return true;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return false;
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') return false;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        descriptor === undefined ||
        !('value' in descriptor) ||
        !isPlainDataTree(descriptor.value, depth + 1, state, ancestors)
      ) {
        return false;
      }
    }
    return true;
  } finally {
    ancestors.delete(value);
  }
}

export function validatePolicyDocument(input: unknown): PolicyValidationResult {
  if (!isPlainDataTree(input, 0, { nodes: 0 }, new WeakSet())) {
    return Object.freeze({
      issues: Object.freeze([Object.freeze({ code: 'invalid_data_tree', path: '' })]),
      success: false,
    });
  }
  const result = policyDocumentSchema.safeParse(input);
  if (!result.success) return Object.freeze({ issues: safeIssues(result.error), success: false });
  return Object.freeze({ data: deepFreeze(result.data) as PolicyDocument, success: true });
}

function validateAttributeNode(
  value: unknown,
  depth: number,
  state: { properties: number },
): boolean {
  if (typeof value === 'string') return value.length <= MAX_SCALAR_STRING_CHARACTERS;
  if (typeof value === 'number') {
    return Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER;
  }
  if (typeof value === 'boolean' || value === null) return true;
  if (Array.isArray(value)) {
    return (
      value.length <= MAX_ATTRIBUTE_ARRAY_LENGTH &&
      value.every(
        (item) =>
          item === null ||
          typeof item === 'boolean' ||
          (typeof item === 'string' && item.length <= MAX_SCALAR_STRING_CHARACTERS) ||
          (typeof item === 'number' &&
            Number.isFinite(item) &&
            Math.abs(item) <= Number.MAX_SAFE_INTEGER),
      )
    );
  }
  if (typeof value !== 'object' || value === null || depth >= MAX_ATTRIBUTE_DEPTH) return false;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor === undefined || !('value' in descriptor)) return false;
    const child = descriptor.value as unknown;
    state.properties += 1;
    if (
      state.properties > MAX_ATTRIBUTE_PROPERTIES ||
      key.length === 0 ||
      key.length > MAX_ATTRIBUTE_KEY_CHARACTERS ||
      DANGEROUS_PROPERTY_NAMES.has(key) ||
      !/^[A-Za-z][A-Za-z0-9_]*$/u.test(key) ||
      !validateAttributeNode(child, depth + 1, state)
    ) {
      return false;
    }
  }
  return true;
}

const trustedInputBase = z.strictObject({
  action: exactIdentifier,
  agentId: canonicalUuid,
  attributes: z.record(z.string(), z.unknown()),
  environmentId: canonicalUuid,
  organizationId: canonicalUuid,
  resourceType: exactIdentifier.optional(),
  tool: exactIdentifier,
});

export function validateTrustedPolicyInput(input: unknown): TrustedPolicyInput | null {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null;
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) return null;
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== 'string') return null;
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (descriptor === undefined || !('value' in descriptor)) return null;
  }
  const attributesDescriptor = Object.getOwnPropertyDescriptor(input, 'attributes');
  if (attributesDescriptor === undefined || !('value' in attributesDescriptor)) return null;
  const rawAttributes = attributesDescriptor.value as unknown;
  const rawState = { properties: 0 };
  if (
    !validateAttributeNode(rawAttributes, 0, rawState) ||
    Buffer.byteLength(JSON.stringify(rawAttributes), 'utf8') > MAX_SIMULATION_ATTRIBUTES_BYTES
  ) {
    return null;
  }
  const result = trustedInputBase.safeParse(input);
  if (!result.success) return null;
  return deepFreeze(result.data) as TrustedPolicyInput;
}

export { exactIdentifier, normalizedKey, policyDocumentSchema };
