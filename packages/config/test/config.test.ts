import { describe, expect, it } from 'vitest';

import {
  ConfigurationError,
  parseDatabaseConfig,
  parseGatewayConfig,
  parseHumanAuthConfig,
  parseMailConfig,
  parseMigrationDatabaseConfig,
  parseWebConfig,
} from '../src/index.js';

const validEnvironment: NodeJS.ProcessEnv = {
  APPROVAL_PENDING_TTL_SECONDS: '3600',
  APPROVAL_STATUS_RATE_LIMIT_REQUESTS: '120',
  APPROVAL_STATUS_RATE_LIMIT_WINDOW_SECONDS: '60',
  APPROVAL_VALIDITY_TTL_SECONDS: '900',
  DATABASE_URL: 'postgresql://local_user:local_password@127.0.0.1:5432/bastion_dev',
  DEV_AUTH_ENABLED: 'true',
  GATEWAY_HOST: '127.0.0.1',
  GATEWAY_PORT: '3001',
  LOG_LEVEL: 'info',
  NODE_ENV: 'development',
  PORT: '3000',
  WEB_ORIGIN: 'http://127.0.0.1:3000',
};

describe('configuration parsing', () => {
  it('parses and freezes valid web and gateway configuration', () => {
    const web = parseWebConfig(validEnvironment);
    const gateway = parseGatewayConfig(validEnvironment);

    expect(web).toEqual({
      approvalValidityTtlSeconds: 900,
      demoModeEnabled: false,
      developmentAuthEnabled: true,
      deploymentEnvironment: 'development',
      executionStartTtlSeconds: 900,
      humanAuthenticationMode: 'development',
      environment: 'development',
      logLevel: 'info',
      origin: 'http://127.0.0.1:3000',
      port: 3000,
      shutdownGracePeriodMs: 15_000,
      trustedProxyCidrs: [],
    });
    expect(gateway).toEqual({
      approvalPendingTtlSeconds: 3600,
      approvalStatusRateLimitRequests: 120,
      approvalStatusRateLimitWindowSeconds: 60,
      authorizationRateLimitRequests: 60,
      authorizationRateLimitWindowSeconds: 60,
      deploymentEnvironment: 'development',
      executionStartTtlSeconds: 900,
      executionStatusRateLimitRequests: 120,
      executionStatusRateLimitWindowSeconds: 60,
      executionWriteRateLimitRequests: 60,
      executionWriteRateLimitWindowSeconds: 60,
      environment: 'development',
      host: '127.0.0.1',
      logLevel: 'info',
      port: 3001,
      requestTimeoutMs: 10_000,
      shutdownGracePeriodMs: 15_000,
      trustedProxyCidrs: [],
    });
    expect(Object.isFrozen(web)).toBe(true);
    expect(Object.isFrozen(gateway)).toBe(true);
  });

  it('validates bounded authorization rate-limit configuration', () => {
    expect(
      parseGatewayConfig({
        ...validEnvironment,
        AUTHORIZATION_RATE_LIMIT_REQUESTS: '17',
        AUTHORIZATION_RATE_LIMIT_WINDOW_SECONDS: '90',
      }),
    ).toMatchObject({
      authorizationRateLimitRequests: 17,
      authorizationRateLimitWindowSeconds: 90,
    });
    expect(() =>
      parseGatewayConfig({ ...validEnvironment, AUTHORIZATION_RATE_LIMIT_REQUESTS: '0' }),
    ).toThrow(ConfigurationError);
    expect(() =>
      parseGatewayConfig({ ...validEnvironment, AUTHORIZATION_RATE_LIMIT_WINDOW_SECONDS: '3601' }),
    ).toThrow(ConfigurationError);
  });

  it('validates bounded approval lifecycle and polling configuration', () => {
    expect(
      parseGatewayConfig({
        ...validEnvironment,
        APPROVAL_PENDING_TTL_SECONDS: '300',
        APPROVAL_STATUS_RATE_LIMIT_REQUESTS: '7',
        APPROVAL_STATUS_RATE_LIMIT_WINDOW_SECONDS: '30',
      }),
    ).toMatchObject({
      approvalPendingTtlSeconds: 300,
      approvalStatusRateLimitRequests: 7,
      approvalStatusRateLimitWindowSeconds: 30,
    });
    expect(
      parseWebConfig({ ...validEnvironment, APPROVAL_VALIDITY_TTL_SECONDS: '60' }),
    ).toMatchObject({ approvalValidityTtlSeconds: 60 });
    expect(() =>
      parseGatewayConfig({ ...validEnvironment, APPROVAL_PENDING_TTL_SECONDS: '299' }),
    ).toThrow(ConfigurationError);
    expect(() =>
      parseWebConfig({ ...validEnvironment, APPROVAL_VALIDITY_TTL_SECONDS: '86401' }),
    ).toThrow(ConfigurationError);
  });

  it('validates bounded execution timing and rate-limit configuration', () => {
    expect(
      parseGatewayConfig({
        ...validEnvironment,
        EXECUTION_START_TTL_SECONDS: '60',
        EXECUTION_STATUS_RATE_LIMIT_REQUESTS: '9',
        EXECUTION_STATUS_RATE_LIMIT_WINDOW_SECONDS: '45',
        EXECUTION_WRITE_RATE_LIMIT_REQUESTS: '7',
        EXECUTION_WRITE_RATE_LIMIT_WINDOW_SECONDS: '30',
      }),
    ).toMatchObject({
      executionStartTtlSeconds: 60,
      executionStatusRateLimitRequests: 9,
      executionStatusRateLimitWindowSeconds: 45,
      executionWriteRateLimitRequests: 7,
      executionWriteRateLimitWindowSeconds: 30,
    });
    expect(() =>
      parseGatewayConfig({ ...validEnvironment, EXECUTION_START_TTL_SECONDS: '59' }),
    ).toThrow(ConfigurationError);
    expect(() =>
      parseGatewayConfig({ ...validEnvironment, EXECUTION_STATUS_RATE_LIMIT_REQUESTS: '1001' }),
    ).toThrow(ConfigurationError);
  });

  it('reports missing and invalid variable names without exposing values', () => {
    const invalidEnvironment = {
      ...validEnvironment,
      GATEWAY_PORT: 'not-a-port-secret',
      LOG_LEVEL: undefined,
    };

    expect(() => parseGatewayConfig(invalidEnvironment)).toThrow(ConfigurationError);

    try {
      parseGatewayConfig(invalidEnvironment);
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigurationError);
      expect(String(error)).toContain('GATEWAY_PORT');
      expect(String(error)).toContain('LOG_LEVEL');
      expect(String(error)).not.toContain('not-a-port-secret');
    }
  });

  it('rejects out-of-range ports', () => {
    expect(() => parseWebConfig({ ...validEnvironment, PORT: '65536' })).toThrow(
      ConfigurationError,
    );
  });

  it('accepts only PostgreSQL database URLs and never includes the URL in errors', () => {
    const secretUrl = 'https://secret-user:secret-password@example.com/database';

    expect(() => parseDatabaseConfig({ DATABASE_URL: secretUrl })).toThrow(ConfigurationError);

    try {
      parseDatabaseConfig({ DATABASE_URL: secretUrl });
    } catch (error) {
      expect(String(error)).toContain('DATABASE_URL');
      expect(String(error)).not.toContain(secretUrl);
      expect(String(error)).not.toContain('secret-password');
    }
  });

  it('fails closed when development authentication is enabled in production', () => {
    expect(() =>
      parseWebConfig({
        ...validEnvironment,
        DEV_AUTH_ENABLED: 'true',
        NODE_ENV: 'production',
        WEB_ORIGIN: 'https://bastion.example',
      }),
    ).toThrow(ConfigurationError);
  });

  it('enables demo mode only with explicit development authentication in development', () => {
    expect(parseWebConfig({ ...validEnvironment, BASTION_DEMO_MODE: 'true' })).toMatchObject({
      demoModeEnabled: true,
    });
    expect(() =>
      parseWebConfig({
        ...validEnvironment,
        BASTION_DEMO_MODE: 'true',
        NODE_ENV: 'production',
        DEV_AUTH_ENABLED: 'false',
        WEB_ORIGIN: 'https://bastion.example',
      }),
    ).toThrow(ConfigurationError);
    expect(() =>
      parseWebConfig({
        ...validEnvironment,
        BASTION_DEMO_MODE: 'true',
        DEV_AUTH_ENABLED: 'false',
      }),
    ).toThrow(ConfigurationError);
  });

  it('requires HTTPS web origin in production', () => {
    expect(() =>
      parseWebConfig({
        ...validEnvironment,
        DEV_AUTH_ENABLED: 'false',
        NODE_ENV: 'production',
        WEB_ORIGIN: 'http://bastion.example',
      }),
    ).toThrow(ConfigurationError);
  });

  it('accepts only explicit distinct production origins and a named deployment', () => {
    const production = {
      ...validEnvironment,
      BASTION_DEPLOYMENT_ENVIRONMENT: 'staging-eu',
      DEV_AUTH_ENABLED: 'false',
      GATEWAY_ORIGIN: 'https://api.bastion.example',
      GATEWAY_CORS_ORIGINS: 'none',
      HUMAN_AUTH_MODE: 'password',
      MARKETING_ORIGIN: 'https://bastion.example',
      NODE_ENV: 'production',
      TRUSTED_PROXY_CIDRS: 'none',
      WEB_ORIGIN: 'https://app.bastion.example',
    };
    expect(parseWebConfig(production)).toMatchObject({
      deploymentEnvironment: 'staging-eu',
      origin: 'https://app.bastion.example',
    });
    expect(parseGatewayConfig(production)).toMatchObject({
      gatewayOrigin: 'https://api.bastion.example',
      trustedProxyCidrs: [],
    });
    for (const update of [
      { BASTION_DEPLOYMENT_ENVIRONMENT: undefined },
      { LOG_LEVEL: 'trace' },
      { MARKETING_ORIGIN: 'https://app.bastion.example' },
      { WEB_ORIGIN: 'https://127.0.0.1' },
      { WEB_ORIGIN: 'https://[::1]' },
      { WEB_ORIGIN: 'https://tenant.localhost' },
    ]) {
      expect(() => parseWebConfig({ ...production, ...update })).toThrow(ConfigurationError);
    }
    expect(() => parseGatewayConfig({ ...production, TRUSTED_PROXY_CIDRS: undefined })).toThrow(
      ConfigurationError,
    );
    expect(() => parseGatewayConfig({ ...production, GATEWAY_CORS_ORIGINS: undefined })).toThrow(
      ConfigurationError,
    );
  });

  it('fails closed for password authentication secrets, MFA keys, and SMTP', () => {
    const encryptionKey = Buffer.alloc(32, 1).toString('base64url');
    const rateKey = Buffer.alloc(32, 2).toString('base64url');
    expect(
      parseHumanAuthConfig({
        AUTH_RATE_LIMIT_SECRET: rateKey,
        HUMAN_AUTH_MODE: 'password',
        MFA_ENCRYPTION_ACTIVE_KEY_ID: 'primary',
        MFA_ENCRYPTION_KEYS: `primary:${encryptionKey}`,
      }),
    ).toMatchObject({
      absoluteSessionTtlSeconds: 28_800,
      activeMfaEncryptionKeyId: 'primary',
      mode: 'password',
      rateLimitRequests: 10,
      rateLimitWindowSeconds: 900,
      sessionIdleTtlSeconds: 1_800,
    });
    expect(() => parseHumanAuthConfig({ HUMAN_AUTH_MODE: 'password' })).toThrow(ConfigurationError);
    expect(() =>
      parseHumanAuthConfig({
        AUTH_RATE_LIMIT_SECRET: rateKey,
        HUMAN_AUTH_MODE: 'password',
        MFA_ENCRYPTION_ACTIVE_KEY_ID: 'missing',
        MFA_ENCRYPTION_KEYS: `primary:${encryptionKey}`,
      }),
    ).toThrow(ConfigurationError);
    for (const update of [
      { AUTH_RATE_LIMIT_REQUESTS: '0' },
      { AUTH_RATE_LIMIT_REQUESTS: '1001' },
      { AUTH_RATE_LIMIT_WINDOW_SECONDS: '0' },
      { AUTH_RATE_LIMIT_WINDOW_SECONDS: '3601' },
    ]) {
      expect(() =>
        parseHumanAuthConfig({
          AUTH_RATE_LIMIT_SECRET: rateKey,
          HUMAN_AUTH_MODE: 'password',
          MFA_ENCRYPTION_ACTIVE_KEY_ID: 'primary',
          MFA_ENCRYPTION_KEYS: `primary:${encryptionKey}`,
          ...update,
        }),
      ).toThrow(ConfigurationError);
    }

    expect(
      parseMailConfig({
        MAIL_FROM: 'security@example.test',
        NODE_ENV: 'production',
        SMTP_HOST: 'smtp.example.test',
        SMTP_PASSWORD: 'synthetic-password',
        SMTP_PORT: '465',
        SMTP_TLS_MODE: 'implicit',
        SMTP_USERNAME: 'bastion',
      }),
    ).toMatchObject({ tlsMode: 'implicit', username: 'bastion' });
    expect(() =>
      parseMailConfig({
        MAIL_FROM: 'security@example.test',
        NODE_ENV: 'production',
        SMTP_HOST: 'smtp.example.test',
        SMTP_PORT: '1025',
        SMTP_TLS_MODE: 'none',
      }),
    ).toThrow(ConfigurationError);
  });

  it('validates trusted proxy CIDRs and keeps browser CORS disabled', () => {
    expect(
      parseGatewayConfig({
        ...validEnvironment,
        TRUSTED_PROXY_CIDRS: '10.0.0.0/8,2001:db8::/32',
      }).trustedProxyCidrs,
    ).toEqual(['10.0.0.0/8', '2001:db8::/32']);
    expect(() =>
      parseGatewayConfig({ ...validEnvironment, TRUSTED_PROXY_CIDRS: '10.0.0.0/33' }),
    ).toThrow(ConfigurationError);
    expect(() => parseGatewayConfig({ ...validEnvironment, GATEWAY_CORS_ORIGINS: '*' })).toThrow(
      ConfigurationError,
    );
  });

  it('requires verified database TLS and separate migration credentials in production', () => {
    const productionDatabase = {
      DATABASE_TLS_MODE: 'verify-full',
      DATABASE_URL: 'postgresql://runtime:synthetic-secret@postgres.internal/bastion',
      NODE_ENV: 'production',
    };
    expect(parseDatabaseConfig(productionDatabase)).toMatchObject({
      poolMax: 10,
      tlsMode: 'verify-full',
    });
    expect(
      parseMigrationDatabaseConfig({
        DATABASE_TLS_MODE: 'verify-full',
        MIGRATION_DATABASE_URL: 'postgresql://migrator:synthetic-secret@postgres.internal/bastion',
        NODE_ENV: 'production',
      }).databaseUrl,
    ).toContain('migrator');
    expect(() =>
      parseDatabaseConfig({
        ...productionDatabase,
        MIGRATION_DATABASE_URL: 'postgresql://migrator:synthetic-secret@postgres.internal/bastion',
      }),
    ).toThrow(ConfigurationError);
    expect(() =>
      parseMigrationDatabaseConfig({
        ...productionDatabase,
        MIGRATION_DATABASE_URL: 'postgresql://migrator:synthetic-secret@postgres.internal/bastion',
      }),
    ).toThrow(ConfigurationError);
    expect(() =>
      parseDatabaseConfig({ ...productionDatabase, DATABASE_TLS_MODE: 'disable' }),
    ).toThrow(ConfigurationError);
    expect(() =>
      parseMigrationDatabaseConfig({
        DATABASE_TLS_MODE: 'verify-full',
        MIGRATION_DATABASE_URL: undefined,
        NODE_ENV: 'production',
      }),
    ).toThrow(ConfigurationError);
    expect(() =>
      parseDatabaseConfig({
        ...productionDatabase,
        DATABASE_URL:
          'postgresql://runtime:synthetic-secret@postgres.internal/bastion?sslmode=require',
      }),
    ).toThrow(ConfigurationError);
  });
});
