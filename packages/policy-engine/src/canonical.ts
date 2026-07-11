import { createHash, timingSafeEqual } from 'node:crypto';

import { validatePolicyDocument } from './schema.js';

export class PolicyValidationError extends Error {
  constructor(readonly code = 'invalid_policy_document') {
    super(code);
    this.name = 'PolicyValidationError';
  }
}

function canonicalValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalValue).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalValue(Reflect.get(value, key))}`)
      .join(',')}}`;
  }
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new PolicyValidationError();
  return serialized;
}

export function canonicalizePolicyDocument(input: unknown): string {
  const result = validatePolicyDocument(input);
  if (!result.success) throw new PolicyValidationError();
  return canonicalValue(result.data);
}

export function hashPolicyDocument(input: unknown): string {
  return createHash('sha256').update(canonicalizePolicyDocument(input), 'utf8').digest('hex');
}

export function verifyPolicyDocumentHash(input: unknown, expectedHash: string): boolean {
  if (!/^[a-f0-9]{64}$/u.test(expectedHash)) return false;
  const actual = Buffer.from(hashPolicyDocument(input), 'hex');
  return timingSafeEqual(actual, Buffer.from(expectedHash, 'hex'));
}
