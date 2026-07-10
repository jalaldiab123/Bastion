import { z } from 'zod';

const nodeEnvironmentSchema = z.enum(['development', 'test', 'production']);
const logLevelSchema = z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']);
const portSchema = z.coerce.number().int().min(1).max(65_535);

const baseSchema = z.object({
  LOG_LEVEL: logLevelSchema,
  NODE_ENV: nodeEnvironmentSchema,
});

const webSchema = baseSchema.extend({
  PORT: portSchema,
});

const gatewaySchema = baseSchema.extend({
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

export type WebConfig = BaseConfig & Readonly<{ port: number }>;
export type GatewayConfig = BaseConfig & Readonly<{ host: string; port: number }>;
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
  return Object.freeze({
    environment: values.NODE_ENV,
    logLevel: values.LOG_LEVEL,
    port: values.PORT,
  });
}

export function parseGatewayConfig(environment: NodeJS.ProcessEnv): GatewayConfig {
  const values = parseWithSchema(gatewaySchema, environment);
  return Object.freeze({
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
