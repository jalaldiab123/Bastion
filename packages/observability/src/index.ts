import pino, { type DestinationStream, type Logger, type LoggerOptions } from 'pino';

import type { LogLevel, NodeEnvironment } from '@bastion/config';

export const REDACTED_VALUE = '[REDACTED]';
export type { Logger } from 'pino';

const sensitiveNames = [
  'authorization',
  'Authorization',
  'bearer',
  'body',
  'cookie',
  'credential',
  'agentCredential',
  'agentToken',
  'hash',
  'headers',
  'password',
  'secret',
  'token',
  'apiKey',
  'privateKey',
  'verifier',
  'policyDocument',
  'simulationAttributes',
  'attributes',
  'document',
  'externalReference',
  'resultMetadata',
  'approvalContext',
  'databaseUrl',
  'DATABASE_URL',
  'MIGRATION_DATABASE_URL',
  'environmentVariables',
  'incidentNote',
  'incidentSummary',
  'idempotencyKey',
  'query',
];

export const REDACTION_PATHS = Object.freeze([
  ...sensitiveNames,
  ...sensitiveNames.map((name) => `*.${name}`),
  ...sensitiveNames.map((name) => `*.*.${name}`),
  'headers.authorization',
  'headers.cookie',
  'req.headers.authorization',
  'req.headers.cookie',
  'request.headers.authorization',
  'request.headers.cookie',
]);

export type LoggerContext = Readonly<{
  requestId?: string;
  spanId?: string;
  traceId?: string;
}>;

export type CreateLoggerOptions = Readonly<{
  deploymentEnvironment?: string;
  environment: NodeEnvironment;
  level: LogLevel;
  service: string;
}>;

function safeRequestSerializer(request: unknown): Record<string, unknown> {
  if (typeof request !== 'object' || request === null) {
    return {};
  }

  const value = request as Record<string, unknown>;
  return {
    id: typeof value.id === 'string' ? value.id : undefined,
    method: typeof value.method === 'string' ? value.method : undefined,
  };
}

function safeResponseSerializer(response: unknown): Record<string, unknown> {
  if (typeof response !== 'object' || response === null) return {};
  const value = response as Record<string, unknown>;
  return { statusCode: typeof value.statusCode === 'number' ? value.statusCode : undefined };
}

export function createLogger(
  options: CreateLoggerOptions,
  destination?: DestinationStream,
): Logger {
  const loggerOptions: LoggerOptions = {
    base: {
      deploymentEnvironment: options.deploymentEnvironment ?? options.environment,
      environment: options.environment,
      service: options.service,
    },
    level: options.level,
    redact: { censor: REDACTED_VALUE, paths: [...REDACTION_PATHS] },
    serializers: { req: safeRequestSerializer, res: safeResponseSerializer },
  };

  return destination ? pino(loggerOptions, destination) : pino(loggerOptions);
}

export function createRequestLogger(logger: Logger, context: LoggerContext): Logger {
  const bindings: Record<string, string> = {};
  if (context.requestId !== undefined) bindings.requestId = context.requestId;
  if (context.spanId !== undefined) bindings.spanId = context.spanId;
  if (context.traceId !== undefined) bindings.traceId = context.traceId;
  return logger.child(bindings);
}
