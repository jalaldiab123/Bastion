import { readFile } from 'node:fs/promises';

import { describe, expect, it } from 'vitest';

import {
  authorizationRequestSchema,
  executionResultRequestSchema,
  executionStartRequestSchema,
} from '../../../packages/shared/src/index.js';

const contract = JSON.parse(
  await readFile(new URL('../../../contracts/agent-api/openapi.json', import.meta.url), 'utf8'),
) as { openapi: string; paths: Record<string, Record<string, unknown>> };
const fixtures = JSON.parse(
  await readFile(
    new URL('../../../contracts/agent-api/fixtures/agent-api.json', import.meta.url),
    'utf8',
  ),
) as Record<string, Record<string, unknown>>;

describe('versioned agent OpenAPI contract', () => {
  it('publishes exactly the existing agent-facing route surface', () => {
    expect(contract.openapi).toBe('3.1.0');
    expect(Object.keys(contract.paths).sort()).toEqual([
      '/v1/agent/whoami',
      '/v1/approval-requests/{approvalRequestId}',
      '/v1/authorize',
      '/v1/executions',
      '/v1/executions/{executionId}',
      '/v1/executions/{executionId}/result',
    ]);
    expect(Object.keys(contract.paths['/v1/authorize'] ?? {})).toEqual(['post']);
    expect(Object.keys(contract.paths['/v1/agent/whoami'] ?? {})).toEqual(['get']);
  });

  it('keeps shared fixtures accepted by the gateway request schemas', () => {
    expect(authorizationRequestSchema.parse(fixtures['authorization']?.['request'])).toBeDefined();
    expect(
      executionStartRequestSchema.parse(fixtures['executionStart']?.['request']),
    ).toBeDefined();
    expect(
      executionResultRequestSchema.parse(fixtures['executionResult']?.['request']),
    ).toBeDefined();
  });
});
