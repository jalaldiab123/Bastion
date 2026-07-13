import { ConfigurationError, parseDatabaseConfig, parseGatewayConfig } from '@bastion/config';
import {
  authenticateAgentCredential,
  authorizeAgentAction,
  createDatabase,
  getAgentApprovalStatus,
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
        { pendingTtlSeconds: config.approvalPendingTtlSeconds },
      ),
    checkDatabase: database.check,
    config,
    getApprovalStatus: (approvalRequestId, rawToken) =>
      getAgentApprovalStatus(database, rawToken, approvalRequestId, {
        maximumRequests: config.approvalStatusRateLimitRequests,
        windowSeconds: config.approvalStatusRateLimitWindowSeconds,
      }),
    logger,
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
