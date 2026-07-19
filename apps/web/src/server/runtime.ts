import {
  parseDatabaseConfig,
  parseHumanAuthConfig,
  parseMailConfig,
  parseWebConfig,
  type HumanAuthConfig,
  type WebConfig,
} from '@bastion/config';
import { createDatabase, type DatabaseRuntime } from '@bastion/db';
import { SmtpMailDelivery, type MailDelivery } from '@bastion/mail';
import { createLogger } from '@bastion/observability';
import type { Logger } from '@bastion/observability';

type WebRuntime = Readonly<{
  config: WebConfig;
  database: DatabaseRuntime;
  humanAuth: HumanAuthConfig;
  logger: Logger;
  mail?: MailDelivery;
}>;

let runtime: WebRuntime | undefined;

export function getWebRuntime(): WebRuntime {
  if (runtime !== undefined) return runtime;

  const config = parseWebConfig(process.env);
  const humanAuth = parseHumanAuthConfig({
    ...process.env,
    HUMAN_AUTH_MODE: config.humanAuthenticationMode,
  });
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

  const mail =
    config.humanAuthenticationMode === 'password'
      ? new SmtpMailDelivery(parseMailConfig(process.env))
      : undefined;
  runtime = Object.freeze({
    config,
    database,
    humanAuth,
    logger,
    ...(mail === undefined ? {} : { mail }),
  });
  return runtime;
}
