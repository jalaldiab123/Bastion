import type { FastifyReply, FastifyRequest } from 'fastify';

import { agentCredentialFromRawHeaders, idempotencyKeyFromRawHeaders } from '@bastion/auth';
import type {
  ExecutionResultOperationResult,
  ExecutionStartOperationResult,
  ExecutionStatusOperationResult,
} from '@bastion/db';

export type StartExecution = (
  input: Readonly<{ body: Uint8Array; idempotencyKey: string; rawToken: string }>,
) => Promise<ExecutionStartOperationResult>;
export type ReportExecutionResult = (
  input: Readonly<{
    body: Uint8Array;
    executionId: string;
    idempotencyKey: string;
    rawToken: string;
  }>,
) => Promise<ExecutionResultOperationResult>;
export type GetExecutionStatus = (
  executionId: string,
  rawToken: string,
) => Promise<ExecutionStatusOperationResult>;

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

function credential(request: FastifyRequest): string | null {
  return agentCredentialFromRawHeaders(request.raw.rawHeaders);
}

async function sendCommonFailure(
  request: FastifyRequest,
  reply: FastifyReply,
  result:
    ExecutionResultOperationResult | ExecutionStartOperationResult | ExecutionStatusOperationResult,
): Promise<boolean> {
  if (result.status === 'unauthenticated') {
    request.log.warn({ reason: 'authentication_rejected' }, 'execution request rejected');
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
    await reply.code(409).send(safeError(request.id, 'execution_not_available'));
    return true;
  }
  return false;
}

function validatedWriteHeaders(
  request: FastifyRequest,
): Readonly<{ idempotencyKey: string; rawToken: string }> | null {
  if (singleRawHeader(request.raw.rawHeaders, 'content-type') !== 'application/json') return null;
  const rawToken = credential(request);
  const idempotencyKey = idempotencyKeyFromRawHeaders(request.raw.rawHeaders);
  return rawToken === null || idempotencyKey === null ? null : { idempotencyKey, rawToken };
}

export async function handleExecutionStart(
  request: FastifyRequest,
  reply: FastifyReply,
  startExecution: StartExecution,
): Promise<void> {
  reply.header('cache-control', 'no-store');
  const rawToken = credential(request);
  if (rawToken === null) {
    request.log.warn({ reason: 'authentication_rejected' }, 'execution start rejected');
    await reply.code(401).send(safeError(request.id, 'unauthorized'));
    return;
  }
  const headers = validatedWriteHeaders(request);
  if (headers === null || !(request.body instanceof Buffer)) {
    await reply.code(400).send(safeError(request.id, 'invalid_request'));
    return;
  }
  try {
    const result = await startExecution({
      body: request.body,
      idempotencyKey: headers.idempotencyKey,
      rawToken: headers.rawToken,
    });
    if (await sendCommonFailure(request, reply, result)) return;
    if (result.status !== 'started') throw new Error('Unexpected execution start state');
    request.log.info(
      { executionId: result.response.executionId, replay: result.response.idempotentReplay },
      'execution start committed',
    );
    await reply.code(200).send(result.response);
  } catch {
    request.log.error({ requestId: request.id }, 'execution start service unavailable');
    await reply.code(503).send(safeError(request.id, 'service_unavailable'));
  }
}

export async function handleExecutionResult(
  request: FastifyRequest<{ Params: { executionId: string } }>,
  reply: FastifyReply,
  reportExecutionResult: ReportExecutionResult,
): Promise<void> {
  reply.header('cache-control', 'no-store');
  const rawToken = credential(request);
  if (rawToken === null) {
    request.log.warn({ reason: 'authentication_rejected' }, 'execution result rejected');
    await reply.code(401).send(safeError(request.id, 'unauthorized'));
    return;
  }
  const headers = validatedWriteHeaders(request);
  if (headers === null || !(request.body instanceof Buffer)) {
    await reply.code(400).send(safeError(request.id, 'invalid_request'));
    return;
  }
  try {
    const result = await reportExecutionResult({
      body: request.body,
      executionId: request.params.executionId,
      idempotencyKey: headers.idempotencyKey,
      rawToken: headers.rawToken,
    });
    if (await sendCommonFailure(request, reply, result)) return;
    if (result.status !== 'recorded') throw new Error('Unexpected execution result state');
    request.log.info(
      {
        executionId: result.response.executionId,
        outcome: result.response.status,
        replay: result.response.idempotentReplay,
      },
      'execution result committed',
    );
    await reply.code(200).send(result.response);
  } catch {
    request.log.error({ requestId: request.id }, 'execution result service unavailable');
    await reply.code(503).send(safeError(request.id, 'service_unavailable'));
  }
}

export async function handleExecutionStatus(
  request: FastifyRequest<{ Params: { executionId: string } }>,
  reply: FastifyReply,
  getExecutionStatus: GetExecutionStatus,
): Promise<void> {
  reply.header('cache-control', 'no-store');
  const rawToken = credential(request);
  if (rawToken === null) {
    request.log.warn({ reason: 'authentication_rejected' }, 'execution status request rejected');
    await reply.code(401).send(safeError(request.id, 'unauthorized'));
    return;
  }
  try {
    const result = await getExecutionStatus(request.params.executionId, rawToken);
    if (await sendCommonFailure(request, reply, result)) return;
    if (result.status !== 'found') throw new Error('Unexpected execution status state');
    await reply.code(200).send(result.response);
  } catch {
    request.log.error({ requestId: request.id }, 'execution status service unavailable');
    await reply.code(503).send(safeError(request.id, 'service_unavailable'));
  }
}
