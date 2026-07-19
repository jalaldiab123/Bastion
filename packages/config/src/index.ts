import { isIP } from 'node:net';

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
const deploymentEnvironmentSchema = z
  .string()
  .trim()
  .regex(/^[a-z][a-z0-9-]{1,31}$/u)
  .optional();
const millisecondsSchema = (minimum: number, maximum: number, fallback: number) =>
  z.coerce.number().int().min(minimum).max(maximum).default(fallback);
const databaseTlsModeSchema = z.enum(['disable', 'verify-full']).default('disable');
const humanAuthenticationModeSchema = z.enum(['disabled', 'development', 'password']);
const base64UrlKeySchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/u);
const secondsSchema = (minimum: number, maximum: number, fallback: number) =>
  z.coerce.number().int().min(minimum).max(maximum).default(fallback);

function isProductionOrigin(value: string): boolean {
  const url = new URL(value);
  const hostname = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  return (
    url.protocol === 'https:' &&
    url.username === '' &&
    url.password === '' &&
    url.pathname === '/' &&
    url.search === '' &&
    url.hash === '' &&
    hostname !== 'localhost' &&
    !hostname.endsWith('.localhost') &&
    isIP(hostname) === 0
  );
}

function parseTrustedProxyCidrs(value: string): readonly string[] {
  if (value === 'none') return Object.freeze([]);
  const cidrs = value.split(',').map((part) => part.trim());
  if (cidrs.length === 0 || cidrs.length > 32 || cidrs.some((cidr) => cidr.length === 0)) {
    throw new ConfigurationError(['TRUSTED_PROXY_CIDRS']);
  }
  for (const cidr of cidrs) {
    const separator = cidr.lastIndexOf('/');
    const address = separator === -1 ? cidr : cidr.slice(0, separator);
    const version = isIP(address);
    const prefix = separator === -1 ? undefined : Number(cidr.slice(separator + 1));
    if (
      version === 0 ||
      (prefix !== undefined &&
        (!Number.isInteger(prefix) || prefix < 0 || prefix > (version === 4 ? 32 : 128)))
    ) {
      throw new ConfigurationError(['TRUSTED_PROXY_CIDRS']);
    }
  }
  return Object.freeze([...new Set(cidrs)]);
}

const baseSchema = z.object({
  BASTION_DEPLOYMENT_ENVIRONMENT: deploymentEnvironmentSchema,
  LOG_LEVEL: logLevelSchema,
  NODE_ENV: nodeEnvironmentSchema,
});

const webSchema = baseSchema.extend({
  APPROVAL_VALIDITY_TTL_SECONDS: approvalValidityTtlSchema,
  BASTION_DEMO_MODE: booleanEnvironmentSchema.optional().default(false),
  DEV_AUTH_ENABLED: booleanEnvironmentSchema,
  HUMAN_AUTH_MODE: humanAuthenticationModeSchema.optional(),
  EXECUTION_START_TTL_SECONDS: executionStartTtlSchema,
  MARKETING_ORIGIN: z.url().optional(),
  PORT: portSchema,
  SHUTDOWN_GRACE_PERIOD_MS: millisecondsSchema(1_000, 120_000, 15_000),
  TRUSTED_PROXY_CIDRS: z.string().trim().default('none'),
  WEB_ORIGIN: z.url(),
});

const humanAuthSchema = z.object({
  AUTH_RATE_LIMIT_REQUESTS: z.coerce.number().int().min(1).max(1_000).default(10),
  AUTH_RATE_LIMIT_SECRET: base64UrlKeySchema.optional(),
  AUTH_RATE_LIMIT_WINDOW_SECONDS: secondsSchema(1, 3_600, 900),
  EMAIL_VERIFICATION_TTL_SECONDS: secondsSchema(300, 604_800, 86_400),
  HUMAN_AUTH_MODE: humanAuthenticationModeSchema,
  INVITATION_TTL_SECONDS: secondsSchema(3_600, 1_209_600, 259_200),
  MFA_CHALLENGE_TTL_SECONDS: secondsSchema(60, 1_800, 300),
  MFA_ENCRYPTION_ACTIVE_KEY_ID: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,31}$/u)
    .optional(),
  MFA_ENCRYPTION_KEYS: z.string().min(1).max(4_096).optional(),
  PASSWORD_RESET_TTL_SECONDS: secondsSchema(300, 86_400, 1_800),
  RECENT_AUTHENTICATION_TTL_SECONDS: secondsSchema(60, 3_600, 600),
  SESSION_ABSOLUTE_TTL_SECONDS: secondsSchema(900, 604_800, 28_800),
  SESSION_IDLE_TTL_SECONDS: secondsSchema(300, 86_400, 1_800),
});

const mailSchema = z.object({
  MAIL_FROM: z.string().email().max(320),
  NODE_ENV: nodeEnvironmentSchema,
  SMTP_CONNECTION_TIMEOUT_MS: millisecondsSchema(500, 30_000, 5_000),
  SMTP_HOST: z.string().trim().min(1).max(255),
  SMTP_PASSWORD: z.string().min(1).max(1_024).optional(),
  SMTP_PORT: portSchema,
  SMTP_SEND_TIMEOUT_MS: millisecondsSchema(500, 60_000, 10_000),
  SMTP_TLS_MODE: z.enum(['implicit', 'starttls', 'none']),
  SMTP_TLS_CA_FILE: z.string().trim().min(1).max(1_024).optional(),
  SMTP_USERNAME: z.string().min(1).max(320).optional(),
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
  GATEWAY_CORS_ORIGINS: z.string().trim().default('none'),
  GATEWAY_ORIGIN: z.url().optional(),
  GATEWAY_PORT: portSchema,
  MARKETING_ORIGIN: z.url().optional(),
  REQUEST_TIMEOUT_MS: millisecondsSchema(1_000, 120_000, 10_000),
  SHUTDOWN_GRACE_PERIOD_MS: millisecondsSchema(1_000, 120_000, 15_000),
  TRUSTED_PROXY_CIDRS: z.string().trim().default('none'),
  WEB_ORIGIN: z.url().optional(),
});

const databaseSchema = z.object({
  DATABASE_CONNECTION_TIMEOUT_MS: millisecondsSchema(500, 30_000, 3_000),
  DATABASE_IDLE_TIMEOUT_MS: millisecondsSchema(1_000, 300_000, 30_000),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DATABASE_TLS_CA_FILE: z.string().trim().min(1).max(1_024).optional(),
  DATABASE_TLS_MODE: databaseTlsModeSchema,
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
  NODE_ENV: nodeEnvironmentSchema.optional().default('development'),
});

const migrationDatabaseSchema = z.object({
  MIGRATION_DATABASE_URL: databaseSchema.shape.DATABASE_URL,
});

export type NodeEnvironment = z.infer<typeof nodeEnvironmentSchema>;
export type LogLevel = z.infer<typeof logLevelSchema>;

export type BaseConfig = Readonly<{
  deploymentEnvironment: string;
  environment: NodeEnvironment;
  logLevel: LogLevel;
}>;

export type WebConfig = BaseConfig &
  Readonly<{
    approvalValidityTtlSeconds: number;
    demoModeEnabled: boolean;
    developmentAuthEnabled: boolean;
    executionStartTtlSeconds: number;
    humanAuthenticationMode: 'development' | 'disabled' | 'password';
    marketingOrigin?: string;
    origin: string;
    port: number;
    shutdownGracePeriodMs: number;
    trustedProxyCidrs: readonly string[];
  }>;

export type HumanAuthConfig = Readonly<{
  absoluteSessionTtlSeconds: number;
  activeMfaEncryptionKeyId?: string;
  emailVerificationTtlSeconds: number;
  invitationTtlSeconds: number;
  mfaChallengeTtlSeconds: number;
  mfaEncryptionKeys: ReadonlyMap<string, Buffer>;
  mode: 'development' | 'disabled' | 'password';
  passwordResetTtlSeconds: number;
  rateLimitRequests: number;
  rateLimitSecret?: Buffer;
  rateLimitWindowSeconds: number;
  recentAuthenticationTtlSeconds: number;
  sessionIdleTtlSeconds: number;
}>;

export type MailConfig = Readonly<{
  connectionTimeoutMs: number;
  from: string;
  host: string;
  password?: string;
  port: number;
  sendTimeoutMs: number;
  tlsMode: 'implicit' | 'none' | 'starttls';
  tlsCaFile?: string;
  username?: string;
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
    gatewayOrigin?: string;
    host: string;
    port: number;
    requestTimeoutMs: number;
    shutdownGracePeriodMs: number;
    trustedProxyCidrs: readonly string[];
  }>;
export type DatabaseConfig = Readonly<{
  connectionTimeoutMs: number;
  databaseUrl: string;
  idleTimeoutMs: number;
  poolMax: number;
  tlsCaFile?: string;
  tlsMode: 'disable' | 'verify-full';
}>;
export type MigrationDatabaseConfig = DatabaseConfig;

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
  if (
    values.NODE_ENV === 'production' &&
    (values.BASTION_DEPLOYMENT_ENVIRONMENT === undefined ||
      ['development', 'test'].includes(values.BASTION_DEPLOYMENT_ENVIRONMENT))
  ) {
    throw new ConfigurationError(['BASTION_DEPLOYMENT_ENVIRONMENT']);
  }
  if (values.NODE_ENV === 'production' && ['debug', 'trace'].includes(values.LOG_LEVEL)) {
    throw new ConfigurationError(['LOG_LEVEL']);
  }
  return Object.freeze({
    deploymentEnvironment: values.BASTION_DEPLOYMENT_ENVIRONMENT ?? values.NODE_ENV,
    environment: values.NODE_ENV,
    logLevel: values.LOG_LEVEL,
  });
}

export function parseWebConfig(environment: NodeJS.ProcessEnv): WebConfig {
  const values = parseWithSchema(webSchema, environment);
  const base = parseBaseConfig(environment);
  const humanAuthenticationMode =
    values.HUMAN_AUTH_MODE ?? (values.DEV_AUTH_ENABLED ? 'development' : 'disabled');
  if (values.NODE_ENV === 'production' && environment.HUMAN_AUTH_MODE === undefined) {
    throw new ConfigurationError(['HUMAN_AUTH_MODE']);
  }
  if ((humanAuthenticationMode === 'development') !== values.DEV_AUTH_ENABLED) {
    throw new ConfigurationError(['DEV_AUTH_ENABLED', 'HUMAN_AUTH_MODE']);
  }
  if (values.NODE_ENV === 'production' && humanAuthenticationMode !== 'password') {
    throw new ConfigurationError(['HUMAN_AUTH_MODE']);
  }
  if (values.NODE_ENV === 'production' && values.DEV_AUTH_ENABLED) {
    throw new ConfigurationError(['DEV_AUTH_ENABLED']);
  }
  if (values.NODE_ENV === 'production' && new URL(values.WEB_ORIGIN).protocol !== 'https:') {
    throw new ConfigurationError(['WEB_ORIGIN']);
  }
  if (values.NODE_ENV === 'production') {
    if (!isProductionOrigin(values.WEB_ORIGIN)) throw new ConfigurationError(['WEB_ORIGIN']);
    if (values.MARKETING_ORIGIN === undefined || !isProductionOrigin(values.MARKETING_ORIGIN)) {
      throw new ConfigurationError(['MARKETING_ORIGIN']);
    }
    if (new URL(values.WEB_ORIGIN).origin === new URL(values.MARKETING_ORIGIN).origin) {
      throw new ConfigurationError(['MARKETING_ORIGIN', 'WEB_ORIGIN']);
    }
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
    humanAuthenticationMode,
    deploymentEnvironment: base.deploymentEnvironment,
    environment: base.environment,
    logLevel: base.logLevel,
    ...(values.MARKETING_ORIGIN === undefined
      ? {}
      : { marketingOrigin: new URL(values.MARKETING_ORIGIN).origin }),
    origin: new URL(values.WEB_ORIGIN).origin,
    port: values.PORT,
    shutdownGracePeriodMs: values.SHUTDOWN_GRACE_PERIOD_MS,
    trustedProxyCidrs: parseTrustedProxyCidrs(values.TRUSTED_PROXY_CIDRS),
  });
}

function parseMfaEncryptionKeys(value: string | undefined): ReadonlyMap<string, Buffer> {
  const keys = new Map<string, Buffer>();
  if (value === undefined) return keys;
  for (const entry of value.split(',')) {
    const separator = entry.indexOf(':');
    const id = entry.slice(0, separator);
    const encoded = entry.slice(separator + 1);
    if (!/^[a-z][a-z0-9_-]{0,31}$/u.test(id) || !/^[A-Za-z0-9_-]{43}$/u.test(encoded)) {
      throw new ConfigurationError(['MFA_ENCRYPTION_KEYS']);
    }
    const key = Buffer.from(encoded, 'base64url');
    if (
      key.length !== 32 ||
      keys.has(id) ||
      [...keys.values()].some((existing) => existing.equals(key))
    )
      throw new ConfigurationError(['MFA_ENCRYPTION_KEYS']);
    keys.set(id, key);
  }
  return keys;
}

export function parseHumanAuthConfig(environment: NodeJS.ProcessEnv): HumanAuthConfig {
  const values = parseWithSchema(humanAuthSchema, environment);
  const keys = parseMfaEncryptionKeys(values.MFA_ENCRYPTION_KEYS);
  const rateLimitSecret =
    values.AUTH_RATE_LIMIT_SECRET === undefined
      ? undefined
      : Buffer.from(values.AUTH_RATE_LIMIT_SECRET, 'base64url');
  if (values.HUMAN_AUTH_MODE === 'password') {
    if (
      rateLimitSecret?.length !== 32 ||
      values.MFA_ENCRYPTION_ACTIVE_KEY_ID === undefined ||
      !keys.has(values.MFA_ENCRYPTION_ACTIVE_KEY_ID)
    ) {
      throw new ConfigurationError([
        'AUTH_RATE_LIMIT_SECRET',
        'MFA_ENCRYPTION_ACTIVE_KEY_ID',
        'MFA_ENCRYPTION_KEYS',
      ]);
    }
    if (
      [...keys.values()].some((key) => key.equals(rateLimitSecret)) ||
      environment.SMTP_PASSWORD === environment.AUTH_RATE_LIMIT_SECRET ||
      [...keys.values()].some((key) => environment.SMTP_PASSWORD === key.toString('base64url'))
    ) {
      throw new ConfigurationError([
        'AUTH_RATE_LIMIT_SECRET',
        'MFA_ENCRYPTION_KEYS',
        'SMTP_PASSWORD',
      ]);
    }
  }
  return Object.freeze({
    absoluteSessionTtlSeconds: values.SESSION_ABSOLUTE_TTL_SECONDS,
    ...(values.MFA_ENCRYPTION_ACTIVE_KEY_ID === undefined
      ? {}
      : { activeMfaEncryptionKeyId: values.MFA_ENCRYPTION_ACTIVE_KEY_ID }),
    emailVerificationTtlSeconds: values.EMAIL_VERIFICATION_TTL_SECONDS,
    invitationTtlSeconds: values.INVITATION_TTL_SECONDS,
    mfaChallengeTtlSeconds: values.MFA_CHALLENGE_TTL_SECONDS,
    mfaEncryptionKeys: keys,
    mode: values.HUMAN_AUTH_MODE,
    passwordResetTtlSeconds: values.PASSWORD_RESET_TTL_SECONDS,
    rateLimitRequests: values.AUTH_RATE_LIMIT_REQUESTS,
    ...(rateLimitSecret === undefined ? {} : { rateLimitSecret }),
    rateLimitWindowSeconds: values.AUTH_RATE_LIMIT_WINDOW_SECONDS,
    recentAuthenticationTtlSeconds: values.RECENT_AUTHENTICATION_TTL_SECONDS,
    sessionIdleTtlSeconds: values.SESSION_IDLE_TTL_SECONDS,
  });
}

export function parseMailConfig(environment: NodeJS.ProcessEnv): MailConfig {
  const values = parseWithSchema(mailSchema, environment);
  const hasUsername = values.SMTP_USERNAME !== undefined;
  const hasPassword = values.SMTP_PASSWORD !== undefined;
  if (hasUsername !== hasPassword) throw new ConfigurationError(['SMTP_USERNAME', 'SMTP_PASSWORD']);
  if (values.NODE_ENV === 'production' && (values.SMTP_TLS_MODE === 'none' || !hasUsername)) {
    throw new ConfigurationError(['SMTP_TLS_MODE', 'SMTP_USERNAME', 'SMTP_PASSWORD']);
  }
  return Object.freeze({
    connectionTimeoutMs: values.SMTP_CONNECTION_TIMEOUT_MS,
    from: values.MAIL_FROM,
    host: values.SMTP_HOST,
    ...(values.SMTP_PASSWORD === undefined ? {} : { password: values.SMTP_PASSWORD }),
    port: values.SMTP_PORT,
    sendTimeoutMs: values.SMTP_SEND_TIMEOUT_MS,
    tlsMode: values.SMTP_TLS_MODE,
    ...(values.SMTP_TLS_CA_FILE === undefined ? {} : { tlsCaFile: values.SMTP_TLS_CA_FILE }),
    ...(values.SMTP_USERNAME === undefined ? {} : { username: values.SMTP_USERNAME }),
  });
}

export function parseGatewayConfig(environment: NodeJS.ProcessEnv): GatewayConfig {
  const values = parseWithSchema(gatewaySchema, environment);
  const base = parseBaseConfig(environment);
  const trustedProxyCidrs = parseTrustedProxyCidrs(values.TRUSTED_PROXY_CIDRS);
  if (values.GATEWAY_CORS_ORIGINS !== 'none') {
    throw new ConfigurationError(['GATEWAY_CORS_ORIGINS']);
  }
  if (values.NODE_ENV === 'production') {
    if (environment.TRUSTED_PROXY_CIDRS === undefined) {
      throw new ConfigurationError(['TRUSTED_PROXY_CIDRS']);
    }
    if (environment.GATEWAY_CORS_ORIGINS === undefined) {
      throw new ConfigurationError(['GATEWAY_CORS_ORIGINS']);
    }
    const origins = [values.GATEWAY_ORIGIN, values.MARKETING_ORIGIN, values.WEB_ORIGIN];
    if (origins.some((origin) => origin === undefined || !isProductionOrigin(origin))) {
      throw new ConfigurationError(['GATEWAY_ORIGIN', 'MARKETING_ORIGIN', 'WEB_ORIGIN']);
    }
    if (new Set(origins.map((origin) => new URL(origin!).origin)).size !== 3) {
      throw new ConfigurationError(['GATEWAY_ORIGIN', 'MARKETING_ORIGIN', 'WEB_ORIGIN']);
    }
  }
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
    deploymentEnvironment: base.deploymentEnvironment,
    environment: base.environment,
    ...(values.GATEWAY_ORIGIN === undefined
      ? {}
      : { gatewayOrigin: new URL(values.GATEWAY_ORIGIN).origin }),
    host: values.GATEWAY_HOST,
    logLevel: base.logLevel,
    port: values.GATEWAY_PORT,
    requestTimeoutMs: values.REQUEST_TIMEOUT_MS,
    shutdownGracePeriodMs: values.SHUTDOWN_GRACE_PERIOD_MS,
    trustedProxyCidrs,
  });
}

export function parseDatabaseConfig(environment: NodeJS.ProcessEnv): DatabaseConfig {
  const values = parseWithSchema(databaseSchema, environment);
  if (values.NODE_ENV === 'production' && environment.MIGRATION_DATABASE_URL !== undefined) {
    throw new ConfigurationError(['MIGRATION_DATABASE_URL']);
  }
  if (values.NODE_ENV === 'production' && values.DATABASE_TLS_MODE !== 'verify-full') {
    throw new ConfigurationError(['DATABASE_TLS_MODE']);
  }
  const databaseUrl = new URL(values.DATABASE_URL);
  if (
    values.NODE_ENV === 'production' &&
    (databaseUrl.username === '' ||
      databaseUrl.password === '' ||
      ['sslmode', 'sslcert', 'sslkey', 'sslrootcert'].some((key) =>
        databaseUrl.searchParams.has(key),
      ))
  ) {
    throw new ConfigurationError(['DATABASE_URL']);
  }
  return Object.freeze({
    connectionTimeoutMs: values.DATABASE_CONNECTION_TIMEOUT_MS,
    databaseUrl: values.DATABASE_URL,
    idleTimeoutMs: values.DATABASE_IDLE_TIMEOUT_MS,
    poolMax: values.DATABASE_POOL_MAX,
    ...(values.DATABASE_TLS_CA_FILE === undefined
      ? {}
      : { tlsCaFile: values.DATABASE_TLS_CA_FILE }),
    tlsMode: values.DATABASE_TLS_MODE,
  });
}

export function parseMigrationDatabaseConfig(
  environment: NodeJS.ProcessEnv,
): MigrationDatabaseConfig {
  const values = parseWithSchema(migrationDatabaseSchema, environment);
  if (environment.NODE_ENV === 'production' && environment.DATABASE_URL !== undefined) {
    throw new ConfigurationError(['DATABASE_URL']);
  }
  return parseDatabaseConfig({
    ...environment,
    DATABASE_URL: values.MIGRATION_DATABASE_URL,
    MIGRATION_DATABASE_URL: undefined,
  });
}
