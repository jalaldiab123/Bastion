import { describe, expect, it } from 'vitest';

import {
  canonicalizePolicyDocument,
  hashPolicyDocument,
  verifyPolicyDocumentHash,
} from '../src/index.js';

const first = {
  schemaVersion: 1,
  rules: [
    {
      reasonCode: 'ALLOW',
      match: { tools: ['payments'], actions: ['create'] },
      key: 'allow-rule',
      effect: 'allow',
      conditions: [{ value: 'USD', path: 'attributes.currency', operator: 'eq' }],
    },
  ],
};

describe('policy canonicalization and hashing', () => {
  it('sorts object keys while preserving array order', () => {
    const reordered = {
      rules: [
        {
          conditions: [{ operator: 'eq', path: 'attributes.currency', value: 'USD' }],
          effect: 'allow',
          key: 'allow-rule',
          match: { actions: ['create'], tools: ['payments'] },
          reasonCode: 'ALLOW',
        },
      ],
      schemaVersion: 1,
    };
    expect(canonicalizePolicyDocument(first)).toBe(canonicalizePolicyDocument(reordered));
    expect(hashPolicyDocument(first)).toBe(hashPolicyDocument(reordered));

    const changedArray = structuredClone(reordered);
    changedArray.rules[0]!.match.tools = ['other', 'payments'];
    expect(hashPolicyDocument(changedArray)).not.toBe(hashPolicyDocument(reordered));
  });

  it('produces and verifies a fixed SHA-256 representation', () => {
    const digest = hashPolicyDocument(first);
    expect(digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(verifyPolicyDocumentHash(first, digest)).toBe(true);
    expect(verifyPolicyDocumentHash(first, '0'.repeat(64))).toBe(false);
    expect(verifyPolicyDocumentHash(first, 'invalid')).toBe(false);
  });
});
