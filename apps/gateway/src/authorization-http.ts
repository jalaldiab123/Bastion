import type { FastifyReply, FastifyRequest } from 'fastify';

import { agentCredentialFromRawHeaders, idempotencyKeyFromRawHeaders } from '@bastion/auth';
import type { AuthorizationOperationResult } from '@bastion/db';

export type AuthorizeAgent = (
  input: Readonly<{
    body: Uint8Array;
    idempotencyKey: string;
    rawToken: string;
  }>,
) => Promise<AuthorizationOperationResult>;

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

export async function handleAuthorization(
  request: FastifyRequest,
  reply: FastifyReply,
  authorizeAgent: AuthorizeAgent,
): Promise<void> {
  reply.header('cache-control', 'no-store');
  const contentType = singleRawHeader(request.raw.rawHeaders, 'content-type');
  if (contentType !== 'application/json') {
    await reply.code(400).send(safeError(request.id, 'invalid_request'));
    return;
  }
  const rawToken = agentCredentialFromRawHeaders(request.raw.rawHeaders);
  if (rawToken === null) {
    request.log.warn({ reason: 'authentication_rejected' }, 'authorization request rejected');
    await reply.code(401).send(safeError(request.id, 'unauthorized'));
    return;
  }
  const idempotencyKey = idempotencyKeyFromRawHeaders(request.raw.rawHeaders);
  if (idempotencyKey === null) {
    await reply.code(400).send(safeError(request.id, 'invalid_request'));
    return;
  }
  if (!(request.body instanceof Buffer)) {
    await reply.code(400).send(safeError(request.id, 'invalid_request'));
    return;
  }
  try {
    const result = await authorizeAgent({ body: request.body, idempotencyKey, rawToken });
    if (result.status === 'unauthenticated') {
      request.log.warn({ reason: 'authentication_rejected' }, 'authorization request rejected');
      await reply.code(401).send(safeError(request.id, 'unauthorized'));
      return;
    }
    if (result.status === 'invalid_request') {
      await reply.code(400).send(safeError(request.id, 'invalid_request'));
      return;
    }
    if (result.status === 'conflict') {
      await reply.code(409).send(safeError(request.id, 'idempotency_conflict'));
      return;
    }
    if (result.status === 'rate_limited') {
      request.log.warn({ rateLimited: true }, 'authorization request rate limited');
      reply.header('retry-after', String(result.retryAfterSeconds));
      await reply.code(429).send(safeError(request.id, 'rate_limited'));
      return;
    }
    request.log.info(
      {
        decisionId: result.response.decisionId,
        effect: result.response.effect,
        matchedRuleCount: result.response.matchedRules.length,
        replay: result.response.idempotentReplay,
        requestId: result.response.requestId,
      },
      'authorization decision committed',
    );
    await reply.code(200).send(result.response);
  } catch {
    request.log.error({ requestId: request.id }, 'authorization service unavailable');
    await reply.code(503).send(safeError(request.id, 'service_unavailable'));
  }
}
