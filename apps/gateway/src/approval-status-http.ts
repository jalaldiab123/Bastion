import type { FastifyReply, FastifyRequest } from 'fastify';

import { agentCredentialFromRawHeaders } from '@bastion/auth';
import type { ApprovalStatusOperationResult } from '@bastion/db';

export type GetApprovalStatus = (
  approvalRequestId: string,
  rawToken: string,
) => Promise<ApprovalStatusOperationResult>;

function safeError(requestId: string, error: string) {
  return { error, requestId, schemaVersion: 1 } as const;
}

export async function handleApprovalStatus(
  request: FastifyRequest<{ Params: { approvalRequestId: string } }>,
  reply: FastifyReply,
  getApprovalStatus: GetApprovalStatus,
): Promise<void> {
  reply.header('cache-control', 'no-store');
  const rawToken = agentCredentialFromRawHeaders(request.raw.rawHeaders);
  if (rawToken === null) {
    request.log.warn({ reason: 'authentication_rejected' }, 'approval status request rejected');
    await reply.code(401).send(safeError(request.id, 'unauthorized'));
    return;
  }
  try {
    const result = await getApprovalStatus(request.params.approvalRequestId, rawToken);
    if (result.status === 'invalid_request') {
      await reply.code(400).send(safeError(request.id, 'invalid_request'));
      return;
    }
    if (result.status === 'unauthenticated') {
      request.log.warn({ reason: 'authentication_rejected' }, 'approval status request rejected');
      await reply.code(401).send(safeError(request.id, 'unauthorized'));
      return;
    }
    if (result.status === 'not_found') {
      await reply.code(404).send(safeError(request.id, 'not_found'));
      return;
    }
    if (result.status === 'rate_limited') {
      reply.header('retry-after', String(result.retryAfterSeconds));
      await reply.code(429).send(safeError(request.id, 'rate_limited'));
      return;
    }
    await reply.code(200).send(result.response);
  } catch {
    request.log.error({ requestId: request.id }, 'approval status service unavailable');
    await reply.code(503).send(safeError(request.id, 'service_unavailable'));
  }
}
