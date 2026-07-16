import { ConfigurationError, parseDatabaseConfig, parseGatewayConfig } from '@bastion/config';
import {
  authenticateAgentCredential,
  authorizeAgentAction,
  createDatabase,
  getAgentExecutionStatus,
  getAgentApprovalStatus,
  reportAgentExecutionResult,
  startAgentExecution,
} from '@bastion/db';
import { createLogger } from '@bastion/observability';

import { buildServer } from './app.js';

async function main(): Promise<void> {
  const config = parseGatewayConfig(process.env);
  const logger = createLogger({
    environment: config.environment,
    level: config.logLevel,
    service: 'bastion-gateway',
  });
  const database = createDatabase(parseDatabaseConfig(process.env), {
    onUnexpectedPoolError: () => logger.warn('database pool connection lost'),
  });
  const server = buildServer({
    authenticateAgent: (rawToken) => authenticateAgentCredential(database, rawToken),
    authorizeAgent: ({ body, idempotencyKey, rawToken }) =>
      authorizeAgentAction(
        database,
        rawToken,
        idempotencyKey,
        body,
        {
          maximumRequests: config.authorizationRateLimitRequests,
          windowSeconds: config.authorizationRateLimitWindowSeconds,
        },
        {
          allowStartTtlSeconds: config.executionStartTtlSeconds,
          pendingTtlSeconds: config.approvalPendingTtlSeconds,
        },
      ),
    checkDatabase: database.check,
    config,
    getApprovalStatus: (approvalRequestId, rawToken) =>
      getAgentApprovalStatus(database, rawToken, approvalRequestId, {
        maximumRequests: config.approvalStatusRateLimitRequests,
        windowSeconds: config.approvalStatusRateLimitWindowSeconds,
      }),
    getExecutionStatus: (executionId, rawToken) =>
      getAgentExecutionStatus(database, rawToken, executionId, {
        maximumRequests: config.executionStatusRateLimitRequests,
        windowSeconds: config.executionStatusRateLimitWindowSeconds,
      }),
    logger,
    reportExecutionResult: ({ body, executionId, idempotencyKey, rawToken }) =>
      reportAgentExecutionResult(database, rawToken, executionId, idempotencyKey, body, {
        maximumRequests: config.executionWriteRateLimitRequests,
        windowSeconds: config.executionWriteRateLimitWindowSeconds,
      }),
    startExecution: ({ body, idempotencyKey, rawToken }) =>
      startAgentExecution(
        database,
        rawToken,
        idempotencyKey,
        body,
        {
          maximumRequests: config.executionWriteRateLimitRequests,
          windowSeconds: config.executionWriteRateLimitWindowSeconds,
        },
        { allowStartTtlSeconds: config.executionStartTtlSeconds },
      ),
  });
  let shuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'gateway shutdown started');
    await server.close();
    await database.close();
    logger.info({ signal }, 'gateway shutdown completed');
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  try {
    await server.listen({ host: config.host, port: config.port });
  } catch (error) {
    await database.close();
    logger.fatal(
      { errorName: error instanceof Error ? error.name : 'UnknownError' },
      'gateway startup failed',
    );
    process.exitCode = 1;
  }
}

try {
  await main();
} catch (error) {
  const message =
    error instanceof ConfigurationError ? error.message : 'Gateway startup failed safely';
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}
