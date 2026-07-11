import { randomUUID } from 'node:crypto';

import { isAllowedMutationOrigin, SESSION_COOKIE_NAME } from '@bastion/auth';
import { DomainError } from '@bastion/shared';

const MAX_FORM_BYTES = 64 * 1_024;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u;

export function requestId(request: Request): string {
  const supplied = request.headers.get('x-request-id');
  return supplied !== null && REQUEST_ID_PATTERN.test(supplied) ? supplied : randomUUID();
}

export function sessionCookieFromRequest(request: Request): string | undefined {
  const header = request.headers.get('cookie');
  if (header === null || header.length > 4_096) return undefined;
  for (const segment of header.split(';')) {
    const [name, ...rest] = segment.trim().split('=');
    if (name === SESSION_COOKIE_NAME) {
      const value = rest.join('=');
      return value.length <= 128 ? value : undefined;
    }
  }
  return undefined;
}

export async function validatedFormData(
  request: Request,
  expectedOrigin: string,
): Promise<FormData> {
  if (!isAllowedMutationOrigin(request.headers.get('origin'), expectedOrigin)) {
    throw new DomainError('csrf_rejected');
  }
  const contentType = request.headers.get('content-type') ?? '';
  if (!contentType.startsWith('application/x-www-form-urlencoded')) {
    throw new DomainError('invalid_input');
  }
  const contentLengthHeader = request.headers.get('content-length');
  if (
    contentLengthHeader !== null &&
    (!/^\d{1,10}$/u.test(contentLengthHeader) || Number(contentLengthHeader) > MAX_FORM_BYTES)
  ) {
    throw new DomainError('invalid_input');
  }

  const reader = request.body?.getReader();
  if (reader === undefined) return new FormData();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    totalBytes += result.value.byteLength;
    if (totalBytes > MAX_FORM_BYTES) {
      await reader.cancel();
      throw new DomainError('invalid_input');
    }
    chunks.push(result.value);
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const parameters = new URLSearchParams(new TextDecoder().decode(bytes));
  const form = new FormData();
  parameters.forEach((value, key) => form.append(key, value));
  return form;
}

export function safeErrorQuery(error: unknown): string {
  if (error instanceof DomainError) {
    if (error.code === 'conflict') return 'conflict';
    if (error.code === 'csrf_rejected') return 'request_rejected';
    if (error.code === 'development_auth_unavailable') return 'unavailable';
  }
  return 'request_failed';
}
