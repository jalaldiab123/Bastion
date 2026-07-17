import { Writable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { createLogger, REDACTED_VALUE } from '../src/index.js';

function captureLogs(): { destination: Writable; lines: string[] } {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(String(chunk));
      callback();
    },
  });
  return { destination, lines };
}

describe('structured logger', () => {
  it('adds service context and redacts sensitive fields', () => {
    const { destination, lines } = captureLogs();
    const logger = createLogger(
      { environment: 'test', level: 'info', service: 'logger-test' },
      destination,
    );

    logger.info(
      {
        apiKey: 'api-key-sentinel',
        req: {
          body: { password: 'body-password-sentinel' },
          headers: {
            authorization: 'Bearer authorization-sentinel',
            cookie: 'session=cookie-sentinel',
          },
          id: 'request-1',
          method: 'POST',
          url: '/example',
        },
        token: 'token-sentinel',
      },
      'redaction test',
    );

    const output = lines.join('');
    expect(output).toContain('logger-test');
    expect(output).toContain(REDACTED_VALUE);
    expect(output).not.toContain('api-key-sentinel');
    expect(output).not.toContain('authorization-sentinel');
    expect(output).not.toContain('cookie-sentinel');
    expect(output).not.toContain('token-sentinel');
    expect(output).not.toContain('body-password-sentinel');
  });

  it('does not serialize complete request headers or bodies', () => {
    const { destination, lines } = captureLogs();
    const logger = createLogger(
      { environment: 'test', level: 'info', service: 'logger-test' },
      destination,
    );

    logger.info({
      req: {
        body: { harmless: 'body-sentinel' },
        headers: { 'x-custom': 'header-sentinel' },
        id: 'request-2',
        method: 'GET',
        url: '/safe',
      },
    });

    const output = lines.join('');
    expect(output).toContain('request-2');
    expect(output).not.toContain('body-sentinel');
    expect(output).not.toContain('header-sentinel');
    expect(output).not.toContain('/safe');
  });

  it('redacts Phase 3 agent credential fields', () => {
    const { destination, lines } = captureLogs();
    const logger = createLogger(
      { environment: 'test', level: 'info', service: 'logger-test' },
      destination,
    );

    logger.info({
      agentCredential: 'agent-credential-sentinel',
      bearer: 'bearer-sentinel',
      credential: { verifier: 'verifier-sentinel' },
      hash: 'hash-sentinel',
      headers: { Authorization: 'authorization-sentinel' },
    });

    const output = lines.join('');
    expect(output).toContain(REDACTED_VALUE);
    for (const sentinel of [
      'agent-credential-sentinel',
      'authorization-sentinel',
      'bearer-sentinel',
      'hash-sentinel',
      'verifier-sentinel',
    ]) {
      expect(output).not.toContain(sentinel);
    }
  });

  it('redacts policy documents and simulation attributes', () => {
    const { destination, lines } = captureLogs();
    const logger = createLogger(
      { environment: 'test', level: 'info', service: 'logger-test' },
      destination,
    );
    logger.info({
      policyDocument: 'policy-document-sentinel',
      simulation: { attributes: 'simulation-attributes-sentinel' },
    });
    const output = lines.join('');
    expect(output).toContain(REDACTED_VALUE);
    expect(output).not.toContain('policy-document-sentinel');
    expect(output).not.toContain('simulation-attributes-sentinel');
  });

  it('redacts execution references and result metadata', () => {
    const { destination, lines } = captureLogs();
    const logger = createLogger(
      { environment: 'test', level: 'info', service: 'logger-test' },
      destination,
    );
    logger.info({
      externalReference: 'external-reference-sentinel',
      execution: { resultMetadata: 'result-metadata-sentinel' },
    });
    const output = lines.join('');
    expect(output).toContain(REDACTED_VALUE);
    expect(output).not.toContain('external-reference-sentinel');
    expect(output).not.toContain('result-metadata-sentinel');
  });

  it('redacts production operational and incident sentinel fields', () => {
    const { destination, lines } = captureLogs();
    const logger = createLogger(
      {
        deploymentEnvironment: 'staging-eu',
        environment: 'production',
        level: 'info',
        service: 'logger-test',
      },
      destination,
    );
    logger.error({
      DATABASE_URL: 'database-url-sentinel',
      approvalContext: 'approval-context-sentinel',
      idempotencyKey: 'idempotency-sentinel',
      incidentNote: 'incident-note-sentinel',
      incidentSummary: 'incident-summary-sentinel',
    });
    const output = lines.join('');
    expect(output).toContain('staging-eu');
    for (const sentinel of [
      'database-url-sentinel',
      'approval-context-sentinel',
      'idempotency-sentinel',
      'incident-note-sentinel',
      'incident-summary-sentinel',
    ]) {
      expect(output).not.toContain(sentinel);
    }
  });
});
