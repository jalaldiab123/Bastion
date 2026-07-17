import { parseDatabaseConfig, parseWebConfig, type WebConfig } from '@bastion/config';
import { createDatabase, type DatabaseRuntime } from '@bastion/db';
import { createLogger } from '@bastion/observability';
import type { Logger } from '@bastion/observability';

type WebRuntime = Readonly<{
  config: WebConfig;
  database: DatabaseRuntime;
  logger: Logger;
}>;

let runtime: WebRuntime | undefined;

export function getWebRuntime(): WebRuntime {
  if (runtime !== undefined) return runtime;

  const config = parseWebConfig(process.env);
  const logger = createLogger({
    deploymentEnvironment: config.deploymentEnvironment,
    environment: config.environment,
    level: config.logLevel,
    service: 'bastion-web',
  });
  const database = createDatabase(parseDatabaseConfig(process.env), {
    onUnexpectedPoolError: () => logger.warn('database pool connection lost'),
  });
  logger.info('web runtime configuration validated');

  runtime = Object.freeze({ config, database, logger });
  return runtime;
}
