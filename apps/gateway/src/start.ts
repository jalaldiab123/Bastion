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
import { createServiceLifecycle } from './lifecycle.js';

async function withinShutdownDeadline(
  operation: Promise<void>,
  milliseconds: number,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      operation,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('shutdown deadline exceeded')), milliseconds);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function main(): Promise<void> {
  const config = parseGatewayConfig(process.env);
  const logger = createLogger({
    deploymentEnvironment: config.deploymentEnvironment,
    environment: config.environment,
    level: config.logLevel,
    service: 'bastion-gateway',
  });
  const database = createDatabase(parseDatabaseConfig(process.env), {
    onUnexpectedPoolError: () => logger.warn('database pool connection lost'),
  });
  const lifecycle = createServiceLifecycle();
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
    lifecycle,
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
    lifecycle.beginShutdown();
    logger.info({ signal }, 'gateway shutdown started');
    try {
      await withinShutdownDeadline(
        (async () => {
          await server.close();
          await database.close();
        })(),
        config.shutdownGracePeriodMs,
      );
      logger.info({ signal }, 'gateway shutdown completed');
    } catch {
      logger.fatal({ signal }, 'gateway shutdown deadline exceeded');
      process.exit(1);
    }
  };

  process.once('SIGINT', () => void shutdown('SIGINT').catch(() => (process.exitCode = 1)));
  process.once('SIGTERM', () => void shutdown('SIGTERM').catch(() => (process.exitCode = 1)));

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
