import { describe, expect, it } from 'vitest';

import {
  ConfigurationError,
  parseDatabaseConfig,
  parseGatewayConfig,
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
      executionStartTtlSeconds: 900,
      environment: 'development',
      logLevel: 'info',
      origin: 'http://127.0.0.1:3000',
      port: 3000,
    });
    expect(gateway).toEqual({
      approvalPendingTtlSeconds: 3600,
      approvalStatusRateLimitRequests: 120,
      approvalStatusRateLimitWindowSeconds: 60,
      authorizationRateLimitRequests: 60,
      authorizationRateLimitWindowSeconds: 60,
      executionStartTtlSeconds: 900,
      executionStatusRateLimitRequests: 120,
      executionStatusRateLimitWindowSeconds: 60,
      executionWriteRateLimitRequests: 60,
      executionWriteRateLimitWindowSeconds: 60,
      environment: 'development',
      host: '127.0.0.1',
      logLevel: 'info',
      port: 3001,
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
});
