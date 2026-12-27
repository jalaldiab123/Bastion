import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

import Fastify from 'fastify';

import { agentCredentialFromRawHeaders } from '@bastion/auth';
import type { GatewayConfig } from '@bastion/config';
import {
  MAX_AUTHORIZATION_BODY_BYTES,
  MAX_EXECUTION_RESULT_BODY_BYTES,
  MAX_EXECUTION_AUTHORIZATION_BODY_BYTES,
  MAX_EXECUTION_START_BODY_BYTES,
  type AgentAuthenticationResult,
} from '@bastion/db';
import type { Logger } from '@bastion/observability';

import { createLivenessResponse, createReadinessResponse, GATEWAY_SERVICE } from './health.js';
import { createServiceLifecycle, type ServiceLifecycle } from './lifecycle.js';
import { handleAuthorization, type AuthorizeAgent } from './authorization-http.js';
import { handleApprovalStatus, type GetApprovalStatus } from './approval-status-http.js';
import {
  handleExecutionResult,
  handleExecutionStart,
  handleExecutionStatus,
  type GetExecutionStatus,
  type ReportExecutionResult,
  type StartExecution,
} from './execution-http.js';
import {
  handleExecutionAuthorizationComplete,
  handleExecutionAuthorizationIssue,
  handleExecutionAuthorizationRedeem,
  type CompleteExecutionAuthorization,
  type IssueExecutionAuthorization,
  type RedeemExecutionAuthorization,
} from './execution-authorization-http.js';

export const MAX_BODY_BYTES = 1_048_576;
export const MAX_URL_CHARACTERS = 2_048;
export const REQUEST_TIMEOUT_MILLISECONDS = 10_000;

const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u;

export type BuildServerOptions = Readonly<{
  authenticateAgent: (rawToken: string) => Promise<AgentAuthenticationResult>;
  authorizeAgent: AuthorizeAgent;
  checkDatabase: () => Promise<void>;
  config: GatewayConfig;
  getApprovalStatus: GetApprovalStatus;
  completeExecutionAuthorization?: CompleteExecutionAuthorization;
  getExecutionStatus?: GetExecutionStatus;
  issueExecutionAuthorization?: IssueExecutionAuthorization;
  logger: Logger;
  redeemExecutionAuthorization?: RedeemExecutionAuthorization;
  lifecycle?: ServiceLifecycle;
  reportExecutionResult?: ReportExecutionResult;
  startExecution?: StartExecution;
}>;

function requestIdFromHeader(request: IncomingMessage): string {
  const header = request.headers['x-request-id'];
  if (typeof header === 'string' && REQUEST_ID_PATTERN.test(header)) {
    return header;
  }
  return randomUUID();
}

function safeErrorBody(requestId: string, status: 'error' | 'not_found' | 'unauthorized') {
  return {
    requestId,
    service: GATEWAY_SERVICE,
    status,
    timestamp: new Date().toISOString(),
  } as const;
}

export function buildServer(options: BuildServerOptions) {
  const unavailable = async (): Promise<never> => {
    throw new Error('Execution service is unavailable');
  };
  const getExecutionStatus = options.getExecutionStatus ?? unavailable;
  const reportExecutionResult = options.reportExecutionResult ?? unavailable;
  const startExecution = options.startExecution ?? unavailable;
  const issueExecutionAuthorization = options.issueExecutionAuthorization ?? unavailable;
  const redeemExecutionAuthorization = options.redeemExecutionAuthorization ?? unavailable;
  const completeExecutionAuthorization = options.completeExecutionAuthorization ?? unavailable;
  const lifecycle = options.lifecycle ?? createServiceLifecycle();
  const trustedProxy =
    options.config.trustedProxyCidrs.length === 0 ? false : [...options.config.trustedProxyCidrs];
  const server = Fastify({
    bodyLimit: MAX_BODY_BYTES,
    connectionTimeout: options.config.requestTimeoutMs,
    genReqId: requestIdFromHeader,
    keepAliveTimeout: 5_000,
    loggerInstance: options.logger,
    requestTimeout: options.config.requestTimeoutMs,
    routerOptions: { maxParamLength: 100 },
    trustProxy: trustedProxy,
  });
  server.removeContentTypeParser('application/json');
  server.addContentTypeParser(
    'application/json',
    { bodyLimit: MAX_AUTHORIZATION_BODY_BYTES, parseAs: 'buffer' },
    (_request, body, done) => done(null, body),
  );

  server.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
    reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('permissions-policy', 'camera=(), geolocation=(), microphone=()');
    reply.header(
      'content-security-policy',
      "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    );
    if (options.config.environment === 'production') {
      reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
      const expectedHost =
        options.config.gatewayOrigin === undefined
          ? undefined
          : new URL(options.config.gatewayOrigin).host;
      const suppliedHosts = request.raw.rawHeaders
        .map((value, index, values) =>
          index % 2 === 0 && value.toLowerCase() === 'host' ? values[index + 1] : undefined,
        )
        .filter((value): value is string => value !== undefined);
      if (
        expectedHost === undefined ||
        suppliedHosts.length !== 1 ||
        suppliedHosts[0] !== expectedHost
      ) {
        await reply.code(400).send(safeErrorBody(request.id, 'error'));
        return;
      }
      if (request.headers.origin !== undefined) {
        await reply.code(403).send(safeErrorBody(request.id, 'error'));
        return;
      }
    }
    if (
      !lifecycle.isReady() &&
      request.raw.url !== '/health/live' &&
      request.raw.url !== '/health/ready'
    ) {
      await reply.code(503).send(safeErrorBody(request.id, 'error'));
      return;
    }
    if (request.raw.url !== undefined && request.raw.url.length > MAX_URL_CHARACTERS) {
      await reply.code(414).send(safeErrorBody(request.id, 'error'));
    }
  });

  server.get('/health/live', async (_request, reply) => {
    await reply.code(200).send(createLivenessResponse());
  });

  server.get('/health/ready', async (_request, reply) => {
    const response = await createReadinessResponse(
      options.checkDatabase,
      new Date(),
      lifecycle.isReady,
    );
    await reply.code(response.status === 'ready' ? 200 : 503).send(response);
  });

  server.get('/v1/agent/whoami', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    const rawToken = agentCredentialFromRawHeaders(request.raw.rawHeaders);
    if (rawToken === null) {
      request.log.warn({ reason: 'malformed_credential' }, 'agent authentication rejected');
      await reply.code(401).send(safeErrorBody(request.id, 'unauthorized'));
      return;
    }
    const authentication = await options.authenticateAgent(rawToken);
    if (!authentication.authenticated) {
      request.log.warn({ reason: authentication.reason }, 'agent authentication rejected');
      await reply.code(401).send(safeErrorBody(request.id, 'unauthorized'));
      return;
    }
    await reply.code(200).send({
      identity: {
        agentDisplayName: authentication.context.agentDisplayName,
        agentId: authentication.context.agentId,
        agentStatus: authentication.context.agentStatus,
        credentialPublicPrefix: authentication.context.credentialPublicPrefix,
        environmentId: authentication.context.environmentId,
        organizationId: authentication.context.organizationId,
      },
      requestId: request.id,
      service: GATEWAY_SERVICE,
      status: 'authenticated',
      timestamp: new Date().toISOString(),
    });
  });

  server.post(
    '/v1/authorize',
    { bodyLimit: MAX_AUTHORIZATION_BODY_BYTES },
    async (request, reply) => handleAuthorization(request, reply, options.authorizeAgent),
  );
  server.route({
    handler: async (request, reply) => {
      reply.header('allow', 'POST');
      reply.header('cache-control', 'no-store');
      await reply.code(405).send(safeErrorBody(request.id, 'error'));
    },
    method: ['GET', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE'],
    url: '/v1/authorize',
  });

  server.get<{ Params: { approvalRequestId: string } }>(
    '/v1/approval-requests/:approvalRequestId',
    { exposeHeadRoute: false },
    async (request, reply) => handleApprovalStatus(request, reply, options.getApprovalStatus),
  );
  server.route({
    handler: async (request, reply) => {
      reply.header('allow', 'GET');
      reply.header('cache-control', 'no-store');
      await reply.code(405).send(safeErrorBody(request.id, 'error'));
    },
    method: ['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE'],
    url: '/v1/approval-requests/:approvalRequestId',
  });

  server.post(
    '/v1/executions',
    { bodyLimit: MAX_EXECUTION_START_BODY_BYTES },
    async (request, reply) => handleExecutionStart(request, reply, startExecution),
  );
  server.route({
    handler: async (request, reply) => {
      reply.header('allow', 'POST');
      reply.header('cache-control', 'no-store');
      await reply.code(405).send(safeErrorBody(request.id, 'error'));
    },
    method: ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE'],
    url: '/v1/executions',
  });

  server.post<{ Params: { executionId: string } }>(
    '/v1/executions/:executionId/result',
    { bodyLimit: MAX_EXECUTION_RESULT_BODY_BYTES },
    async (request, reply) => handleExecutionResult(request, reply, reportExecutionResult),
  );
  server.route({
    handler: async (request, reply) => {
      reply.header('allow', 'POST');
      reply.header('cache-control', 'no-store');
      await reply.code(405).send(safeErrorBody(request.id, 'error'));
    },
    method: ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE'],
    url: '/v1/executions/:executionId/result',
  });

  server.get<{ Params: { executionId: string } }>(
    '/v1/executions/:executionId',
    { exposeHeadRoute: false },
    async (request, reply) => handleExecutionStatus(request, reply, getExecutionStatus),
  );
  server.route({
    handler: async (request, reply) => {
      reply.header('allow', 'GET');
      reply.header('cache-control', 'no-store');
      await reply.code(405).send(safeErrorBody(request.id, 'error'));
    },
    method: ['HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE'],
    url: '/v1/executions/:executionId',
  });

  server.post(
    '/v1/execution-authorizations',
    { bodyLimit: MAX_EXECUTION_AUTHORIZATION_BODY_BYTES },
    async (request, reply) =>
      handleExecutionAuthorizationIssue(request, reply, issueExecutionAuthorization),
  );
  server.route({
    handler: async (request, reply) => {
      reply.header('allow', 'POST');
      reply.header('cache-control', 'no-store');
      await reply.code(405).send(safeErrorBody(request.id, 'error'));
    },
    method: ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE'],
    url: '/v1/execution-authorizations',
  });

  server.post(
    '/v1/execution-authorizations/redeem',
    { bodyLimit: MAX_EXECUTION_AUTHORIZATION_BODY_BYTES },
    async (request, reply) =>
      handleExecutionAuthorizationRedeem(request, reply, redeemExecutionAuthorization),
  );
  server.route({
    handler: async (request, reply) => {
      reply.header('allow', 'POST');
      reply.header('cache-control', 'no-store');
      await reply.code(405).send(safeErrorBody(request.id, 'error'));
    },
    method: ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE'],
    url: '/v1/execution-authorizations/redeem',
  });

  server.post<{ Params: { executionAuthorizationId: string } }>(
    '/v1/execution-authorizations/:executionAuthorizationId/complete',
    { bodyLimit: MAX_EXECUTION_AUTHORIZATION_BODY_BYTES },
    async (request, reply) =>
      handleExecutionAuthorizationComplete(request, reply, completeExecutionAuthorization),
  );
  server.route({
    handler: async (request, reply) => {
      reply.header('allow', 'POST');
      reply.header('cache-control', 'no-store');
      await reply.code(405).send(safeErrorBody(request.id, 'error'));
    },
    method: ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE'],
    url: '/v1/execution-authorizations/:executionAuthorizationId/complete',
  });

  server.setNotFoundHandler(async (request, reply) => {
    await reply.code(404).send(safeErrorBody(request.id, 'not_found'));
  });

  server.setErrorHandler(async (error, request, reply) => {
    request.log.error(
      { errorName: error instanceof Error ? error.name : 'UnknownError', requestId: request.id },
      'request failed',
    );
    if (
      !reply.sent &&
      (request.routeOptions.url === '/v1/authorize' ||
        request.routeOptions.url === '/v1/approval-requests/:approvalRequestId' ||
        request.routeOptions.url === '/v1/executions' ||
        request.routeOptions.url === '/v1/executions/:executionId/result' ||
        request.routeOptions.url === '/v1/executions/:executionId' ||
        request.routeOptions.url === '/v1/execution-authorizations' ||
        request.routeOptions.url === '/v1/execution-authorizations/redeem' ||
        request.routeOptions.url ===
          '/v1/execution-authorizations/:executionAuthorizationId/complete')
    ) {
      reply.header('cache-control', 'no-store');
      await reply
        .code(400)
        .send({ error: 'invalid_request', requestId: request.id, schemaVersion: 1 });
    } else if (!reply.sent) {
      await reply.code(500).send(safeErrorBody(request.id, 'error'));
    }
  });

  return server;
}
