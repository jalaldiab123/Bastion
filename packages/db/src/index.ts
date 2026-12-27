import { readFileSync } from 'node:fs';

import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';

import type { DatabaseConfig } from '@bastion/config';

import * as schema from './schema.js';

export type QueryExecutor = Readonly<{
  query: (queryText: string) => Promise<unknown>;
}>;

export type DatabaseRuntime = Readonly<{
  check: () => Promise<void>;
  close: () => Promise<void>;
  db: NodePgDatabase<typeof schema>;
  pool: Pool;
}>;

export type DatabaseRuntimeOptions = Readonly<{
  onUnexpectedPoolError?: () => void;
}>;

export async function checkDatabaseConnection(executor: QueryExecutor): Promise<void> {
  await executor.query('select 1');
}

export function createDatabase(
  config: DatabaseConfig,
  options: DatabaseRuntimeOptions = {},
): DatabaseRuntime {
  const ssl =
    config.tlsMode === 'verify-full'
      ? {
          ...(config.tlsCaFile === undefined
            ? {}
            : { ca: readFileSync(config.tlsCaFile, { encoding: 'utf8' }) }),
          rejectUnauthorized: true,
        }
      : false;
  const pool = new Pool({
    allowExitOnIdle: true,
    connectionString: config.databaseUrl,
    connectionTimeoutMillis: config.connectionTimeoutMs,
    idleTimeoutMillis: config.idleTimeoutMs,
    max: config.poolMax,
    ssl,
  });
  pool.on('error', () => options.onUnexpectedPoolError?.());
  const db = drizzle(pool, { schema });

  return Object.freeze({
    check: async () => checkDatabaseConnection(pool),
    close: async () => pool.end(),
    db,
    pool,
  });
}

export * from './domain.js';
export * from './human-auth.js';
export * from './agents.js';
export * from './agent-authentication.js';
export * from './database-safety.js';
export * from './activity.js';
export * from './data-controls.js';
export * from './incidents.js';
export * from './history.js';
export * from './observability.js';
export * from './environments.js';
export * from './members.js';
export * from './organization-admin.js';
export * from './policies.js';
export * from './approvals.js';
export {
  authorizationAttributesHash,
  authorizationPolicySnapshotHash,
  authorizationRequestHash,
  authorizeAgentAction,
  IncompletePolicySnapshotError,
  MAX_AUTHORIZATION_BODY_BYTES,
  MAX_AUTHORIZATION_MATCHED_RULES,
  parseAuthorizationRequestBody,
  validateAuthorizationRequest,
  type AuthorizationOperationResult,
  type ApprovalCreationConfig,
  type AuthorizationRateLimitConfig,
} from './authorization.js';
export * from './authorization-read.js';
export * from './execution-read.js';
export {
  executionResultRequestHash,
  executionStartRequestHash,
  getAgentExecutionStatus,
  MAX_EXECUTION_RESULT_BODY_BYTES,
  MAX_EXECUTION_START_BODY_BYTES,
  parseExecutionResultBody,
  parseExecutionStartBody,
  reportAgentExecutionResult,
  startAgentExecution,
  validateStoredExecutionMetadata,
  type ExecutionRateLimitConfig,
  type ExecutionResultOperationResult,
  type ExecutionStartConfig,
  type ExecutionStartOperationResult,
  type ExecutionStatusOperationResult,
} from './executions.js';
export {
  completeExecutionAuthorization,
  EXECUTION_AUTHORIZATION_REFERENCE_TTL_SECONDS,
  issueExecutionAuthorization,
  MAX_EXECUTION_AUTHORIZATION_BODY_BYTES,
  parseExecutionAuthorizationCompleteBody,
  parseExecutionAuthorizationIssueBody,
  parseExecutionAuthorizationRedeemBody,
  redeemExecutionAuthorization,
  type ExecutionAuthorizationCompleteOperationResult,
  type ExecutionAuthorizationIssueOperationResult,
  type ExecutionAuthorizationRedeemOperationResult,
} from './execution-authorizations.js';
export * from './schema.js';
export * from './development-demo.js';
