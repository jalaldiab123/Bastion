import type { FastifyReply, FastifyRequest } from 'fastify';

import { agentCredentialFromRawHeaders, idempotencyKeyFromRawHeaders } from '@bastion/auth';
import type {
  ExecutionAuthorizationCompleteOperationResult,
  ExecutionAuthorizationIssueOperationResult,
  ExecutionAuthorizationRedeemOperationResult,
} from '@bastion/db';

export type IssueExecutionAuthorization = (
  input: Readonly<{ body: Uint8Array; idempotencyKey: string; rawToken: string }>,
) => Promise<ExecutionAuthorizationIssueOperationResult>;
export type RedeemExecutionAuthorization = (
  input: Readonly<{ body: Uint8Array; idempotencyKey: string; rawToken: string }>,
) => Promise<ExecutionAuthorizationRedeemOperationResult>;
export type CompleteExecutionAuthorization = (
  input: Readonly<{
    body: Uint8Array;
    executionAuthorizationId: string;
    idempotencyKey: string;
    rawToken: string;
  }>,
) => Promise<ExecutionAuthorizationCompleteOperationResult>;

function singleRawHeader(rawHeaders: readonly string[], expectedName: string): string | null {
  const values: string[] = [];
  for (let index = 0; index < rawHeaders.length; index += 2) {
    if (rawHeaders[index]?.toLowerCase() === expectedName) {
      const value = rawHeaders[index + 1];
      if (value !== undefined) values.push(value);
    }
  }
  return values.length === 1 ? (values[0] ?? null) : null;
}

function safeError(requestId: string, error: string) {
  return { error, requestId, schemaVersion: 1 } as const;
}

type AnyResult =
  | ExecutionAuthorizationIssueOperationResult
  | ExecutionAuthorizationRedeemOperationResult
  | ExecutionAuthorizationCompleteOperationResult;

async function sendCommonFailure(
  request: FastifyRequest,
  reply: FastifyReply,
  result: AnyResult,
): Promise<boolean> {
  if (result.status === 'unauthenticated') {
    request.log.warn(
      { reason: 'authentication_rejected' },
      'execution authorization request rejected',
    );
    await reply.code(401).send(safeError(request.id, 'unauthorized'));
    return true;
  }
  if (result.status === 'invalid_request') {
    await reply.code(400).send(safeError(request.id, 'invalid_request'));
    return true;
  }
  if (result.status === 'not_found') {
    await reply.code(404).send(safeError(request.id, 'not_found'));
    return true;
  }
  if (result.status === 'rate_limited') {
    reply.header('retry-after', String(result.retryAfterSeconds));
    await reply.code(429).send(safeError(request.id, 'rate_limited'));
    return true;
  }
  if (result.status === 'conflict' || result.status === 'ineligible') {
    await reply.code(409).send(safeError(request.id, 'execution_authorization_not_available'));
    return true;
  }
  return false;
}

function validatedWriteHeaders(
  request: FastifyRequest,
): Readonly<{ idempotencyKey: string; rawToken: string }> | null {
  if (singleRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json') return null;
  const rawToken = agentCredentialFromRawHeaders(request.raw.rawHeaders);
  const idempotencyKey = idempotencyKeyFromRawHeaders(request.raw.rawHeaders);
  return rawToken === null || idempotencyKey === null ? null : { idempotencyKey, rawToken };
}

function credentialPresent(request: FastifyRequest): boolean {
  return agentCredentialFromRawHeaders(request.raw.rawHeaders) !== null;
}

export async function handleExecutionAuthorizationIssue(
  request: FastifyRequest,
  reply: FastifyReply,
  issue: IssueExecutionAuthorization,
): Promise<void> {
  reply.header('cache-control', 'no-store');
  if (!credentialPresent(request)) {
    request.log.warn(
      { reason: 'authentication_rejected' },
      'execution authorization issue rejected',
    );
    await reply.code(401).send(safeError(request.id, 'unauthorized'));
    return;
  }
  const headers = validatedWriteHeaders(request);
  if (headers === null || !(request.body instanceof Buffer)) {
    await reply.code(400).send(safeError(request.id, 'invalid_request'));
    return;
  }
  try {
    const result = await issue({
      body: request.body,
      idempotencyKey: headers.idempotencyKey,
      rawToken: headers.rawToken,
    });
    if (await sendCommonFailure(request, reply, result)) return;
    if (result.status !== 'issued')
      throw new Error('Unexpected execution authorization issue state');
    await reply.code(200).send(result.response);
  } catch {
    request.log.error(
      { requestId: request.id },
      'execution authorization issue service unavailable',
    );
    await reply.code(503).send(safeError(request.id, 'service_unavailable'));
  }
}

export async function handleExecutionAuthorizationRedeem(
  request: FastifyRequest,
  reply: FastifyReply,
  redeem: RedeemExecutionAuthorization,
): Promise<void> {
  reply.header('cache-control', 'no-store');
  if (!credentialPresent(request)) {
    request.log.warn(
      { reason: 'authentication_rejected' },
      'execution authorization redeem rejected',
    );
    await reply.code(401).send(safeError(request.id, 'unauthorized'));
    return;
  }
  const headers = validatedWriteHeaders(request);
  if (headers === null || !(request.body instanceof Buffer)) {
    await reply.code(400).send(safeError(request.id, 'invalid_request'));
    return;
  }
  try {
    const result = await redeem({
      body: request.body,
      idempotencyKey: headers.idempotencyKey,
      rawToken: headers.rawToken,
    });
    if (await sendCommonFailure(request, reply, result)) return;
    if (result.status !== 'redeemed')
      throw new Error('Unexpected execution authorization redeem state');
    await reply.code(200).send(result.response);
  } catch {
    request.log.error(
      { requestId: request.id },
      'execution authorization redeem service unavailable',
    );
    await reply.code(503).send(safeError(request.id, 'service_unavailable'));
  }
}

export async function handleExecutionAuthorizationComplete(
  request: FastifyRequest<{ Params: { executionAuthorizationId: string } }>,
  reply: FastifyReply,
  complete: CompleteExecutionAuthorization,
): Promise<void> {
  reply.header('cache-control', 'no-store');
  if (!credentialPresent(request)) {
    request.log.warn(
      { reason: 'authentication_rejected' },
      'execution authorization complete rejected',
    );
    await reply.code(401).send(safeError(request.id, 'unauthorized'));
    return;
  }
  const headers = validatedWriteHeaders(request);
  if (headers === null || !(request.body instanceof Buffer)) {
    await reply.code(400).send(safeError(request.id, 'invalid_request'));
    return;
  }
  try {
    const result = await complete({
      body: request.body,
      executionAuthorizationId: request.params.executionAuthorizationId,
      idempotencyKey: headers.idempotencyKey,
      rawToken: headers.rawToken,
    });
    if (await sendCommonFailure(request, reply, result)) return;
    if (result.status !== 'completed')
      throw new Error('Unexpected execution authorization complete state');
    await reply.code(200).send(result.response);
  } catch {
    request.log.error(
      { requestId: request.id },
      'execution authorization complete service unavailable',
    );
    await reply.code(503).send(safeError(request.id, 'service_unavailable'));
  }
}
