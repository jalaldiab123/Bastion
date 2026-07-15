import { z } from 'zod';

const nodeEnvironmentSchema = z.enum(['development', 'test', 'production']);
const logLevelSchema = z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']);
const portSchema = z.coerce.number().int().min(1).max(65_535);
const booleanEnvironmentSchema = z.enum(['true', 'false']).transform((value) => value === 'true');
const rateLimitRequestsSchema = z.coerce.number().int().min(1).max(1_000).default(60);
const rateLimitWindowSchema = z.coerce.number().int().min(1).max(3_600).default(60);
const approvalPendingTtlSchema = z.coerce.number().int().min(300).max(604_800).default(3_600);
const approvalValidityTtlSchema = z.coerce.number().int().min(60).max(86_400).default(900);
const approvalStatusRateLimitRequestsSchema = z.coerce
  .number()
  .int()
  .min(1)
  .max(1_000)
  .default(120);
const approvalStatusRateLimitWindowSchema = z.coerce.number().int().min(1).max(3_600).default(60);
const executionStartTtlSchema = z.coerce.number().int().min(60).max(86_400).default(900);
const executionWriteRateLimitRequestsSchema = z.coerce.number().int().min(1).max(1_000).default(60);
const executionStatusRateLimitRequestsSchema = z.coerce
  .number()
  .int()
  .min(1)
  .max(1_000)
  .default(120);

const baseSchema = z.object({
  LOG_LEVEL: logLevelSchema,
  NODE_ENV: nodeEnvironmentSchema,
});

const webSchema = baseSchema.extend({
  APPROVAL_VALIDITY_TTL_SECONDS: approvalValidityTtlSchema,
  BASTION_DEMO_MODE: booleanEnvironmentSchema.optional().default(false),
  DEV_AUTH_ENABLED: booleanEnvironmentSchema,
  EXECUTION_START_TTL_SECONDS: executionStartTtlSchema,
  PORT: portSchema,
  WEB_ORIGIN: z.url(),
});

const gatewaySchema = baseSchema.extend({
  APPROVAL_PENDING_TTL_SECONDS: approvalPendingTtlSchema,
  APPROVAL_STATUS_RATE_LIMIT_REQUESTS: approvalStatusRateLimitRequestsSchema,
  APPROVAL_STATUS_RATE_LIMIT_WINDOW_SECONDS: approvalStatusRateLimitWindowSchema,
  AUTHORIZATION_RATE_LIMIT_REQUESTS: rateLimitRequestsSchema,
  AUTHORIZATION_RATE_LIMIT_WINDOW_SECONDS: rateLimitWindowSchema,
  EXECUTION_START_TTL_SECONDS: executionStartTtlSchema,
  EXECUTION_STATUS_RATE_LIMIT_REQUESTS: executionStatusRateLimitRequestsSchema,
  EXECUTION_STATUS_RATE_LIMIT_WINDOW_SECONDS: rateLimitWindowSchema,
  EXECUTION_WRITE_RATE_LIMIT_REQUESTS: executionWriteRateLimitRequestsSchema,
  EXECUTION_WRITE_RATE_LIMIT_WINDOW_SECONDS: rateLimitWindowSchema,
  GATEWAY_HOST: z.string().trim().min(1).max(255),
  GATEWAY_PORT: portSchema,
});

const databaseSchema = z.object({
  DATABASE_URL: z
    .string()
    .url()
    .refine(
      (value) => {
        const protocol = new URL(value).protocol;
        return protocol === 'postgres:' || protocol === 'postgresql:';
      },
      { message: 'must use the postgres or postgresql protocol' },
    ),
});

export type NodeEnvironment = z.infer<typeof nodeEnvironmentSchema>;
export type LogLevel = z.infer<typeof logLevelSchema>;

export type BaseConfig = Readonly<{
  environment: NodeEnvironment;
  logLevel: LogLevel;
}>;

export type WebConfig = BaseConfig &
  Readonly<{
    approvalValidityTtlSeconds: number;
    demoModeEnabled: boolean;
    developmentAuthEnabled: boolean;
    executionStartTtlSeconds: number;
    origin: string;
    port: number;
  }>;
export type GatewayConfig = BaseConfig &
  Readonly<{
    approvalPendingTtlSeconds: number;
    approvalStatusRateLimitRequests: number;
    approvalStatusRateLimitWindowSeconds: number;
    authorizationRateLimitRequests: number;
    authorizationRateLimitWindowSeconds: number;
    executionStartTtlSeconds: number;
    executionStatusRateLimitRequests: number;
    executionStatusRateLimitWindowSeconds: number;
    executionWriteRateLimitRequests: number;
    executionWriteRateLimitWindowSeconds: number;
    host: string;
    port: number;
  }>;
export type DatabaseConfig = Readonly<{ databaseUrl: string }>;

export class ConfigurationError extends Error {
  readonly variables: readonly string[];

  constructor(variables: readonly string[]) {
    const uniqueVariables = [...new Set(variables)].sort();
    super(`Invalid configuration for: ${uniqueVariables.join(', ')}`);
    this.name = 'ConfigurationError';
    this.variables = Object.freeze(uniqueVariables);
  }
}

function parseWithSchema<T>(schema: z.ZodType<T>, environment: NodeJS.ProcessEnv): T {
  const result = schema.safeParse(environment);
  if (!result.success) {
    const variables = result.error.issues.map((issue) => String(issue.path[0] ?? 'environment'));
    throw new ConfigurationError(variables);
  }
  return result.data;
}

export function parseBaseConfig(environment: NodeJS.ProcessEnv): BaseConfig {
  const values = parseWithSchema(baseSchema, environment);
  return Object.freeze({ environment: values.NODE_ENV, logLevel: values.LOG_LEVEL });
}

export function parseWebConfig(environment: NodeJS.ProcessEnv): WebConfig {
  const values = parseWithSchema(webSchema, environment);
  if (values.NODE_ENV === 'production' && values.DEV_AUTH_ENABLED) {
    throw new ConfigurationError(['DEV_AUTH_ENABLED']);
  }
  if (values.NODE_ENV === 'production' && new URL(values.WEB_ORIGIN).protocol !== 'https:') {
    throw new ConfigurationError(['WEB_ORIGIN']);
  }
  if (values.BASTION_DEMO_MODE && values.NODE_ENV !== 'development') {
    throw new ConfigurationError(['BASTION_DEMO_MODE']);
  }
  if (values.BASTION_DEMO_MODE && !values.DEV_AUTH_ENABLED) {
    throw new ConfigurationError(['BASTION_DEMO_MODE', 'DEV_AUTH_ENABLED']);
  }
  return Object.freeze({
    approvalValidityTtlSeconds: values.APPROVAL_VALIDITY_TTL_SECONDS,
    demoModeEnabled: values.BASTION_DEMO_MODE,
    developmentAuthEnabled: values.DEV_AUTH_ENABLED,
    executionStartTtlSeconds: values.EXECUTION_START_TTL_SECONDS,
    environment: values.NODE_ENV,
    logLevel: values.LOG_LEVEL,
    origin: new URL(values.WEB_ORIGIN).origin,
    port: values.PORT,
  });
}

export function parseGatewayConfig(environment: NodeJS.ProcessEnv): GatewayConfig {
  const values = parseWithSchema(gatewaySchema, environment);
  return Object.freeze({
    approvalPendingTtlSeconds: values.APPROVAL_PENDING_TTL_SECONDS,
    approvalStatusRateLimitRequests: values.APPROVAL_STATUS_RATE_LIMIT_REQUESTS,
    approvalStatusRateLimitWindowSeconds: values.APPROVAL_STATUS_RATE_LIMIT_WINDOW_SECONDS,
    authorizationRateLimitRequests: values.AUTHORIZATION_RATE_LIMIT_REQUESTS,
    authorizationRateLimitWindowSeconds: values.AUTHORIZATION_RATE_LIMIT_WINDOW_SECONDS,
    executionStartTtlSeconds: values.EXECUTION_START_TTL_SECONDS,
    executionStatusRateLimitRequests: values.EXECUTION_STATUS_RATE_LIMIT_REQUESTS,
    executionStatusRateLimitWindowSeconds: values.EXECUTION_STATUS_RATE_LIMIT_WINDOW_SECONDS,
    executionWriteRateLimitRequests: values.EXECUTION_WRITE_RATE_LIMIT_REQUESTS,
    executionWriteRateLimitWindowSeconds: values.EXECUTION_WRITE_RATE_LIMIT_WINDOW_SECONDS,
    environment: values.NODE_ENV,
    host: values.GATEWAY_HOST,
    logLevel: values.LOG_LEVEL,
    port: values.GATEWAY_PORT,
  });
}

export function parseDatabaseConfig(environment: NodeJS.ProcessEnv): DatabaseConfig {
  const values = parseWithSchema(databaseSchema, environment);
  return Object.freeze({ databaseUrl: values.DATABASE_URL });
}
