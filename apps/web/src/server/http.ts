import { randomUUID } from 'node:crypto';

import { isAllowedMutationOrigin, SESSION_COOKIE_NAME } from '@bastion/auth';
import { parseBoundedPolicyJson } from '@bastion/policy-engine';
import { DomainError } from '@bastion/shared';

export const DEFAULT_MAX_FORM_BYTES = 64 * 1_024;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u;
const FORM_CONTENT_TYPE_PATTERN = /^application\/x-www-form-urlencoded(?:\s*;\s*charset=utf-8)?$/iu;
const JSON_CONTENT_TYPE_PATTERN = /^application\/json(?:\s*;\s*charset=utf-8)?$/iu;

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
  maxBytes: number = DEFAULT_MAX_FORM_BYTES,
): Promise<FormData> {
  if (!isAllowedMutationOrigin(request.headers.get('origin'), expectedOrigin)) {
    throw new DomainError('csrf_rejected');
  }
  const contentType = request.headers.get('content-type') ?? '';
  if (!FORM_CONTENT_TYPE_PATTERN.test(contentType)) {
    throw new DomainError('invalid_input');
  }
  const contentLengthHeader = request.headers.get('content-length');
  if (
    contentLengthHeader !== null &&
    (!/^\d{1,10}$/u.test(contentLengthHeader) || Number(contentLengthHeader) > maxBytes)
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
    if (totalBytes > maxBytes) {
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
  let decoded: string;
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new DomainError('invalid_input');
  }
  const parameters = new URLSearchParams(decoded);
  const form = new FormData();
  parameters.forEach((value, key) => form.append(key, value));
  return form;
}

export async function validatedJsonBody(
  request: Request,
  expectedOrigin: string,
  maxBytes: number = 4_096,
): Promise<unknown> {
  if (!isAllowedMutationOrigin(request.headers.get('origin'), expectedOrigin)) {
    throw new DomainError('csrf_rejected');
  }
  if (!JSON_CONTENT_TYPE_PATTERN.test(request.headers.get('content-type') ?? '')) {
    throw new DomainError('invalid_input');
  }
  const reader = request.body?.getReader();
  if (reader === undefined) throw new DomainError('invalid_input');
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    totalBytes += result.value.byteLength;
    if (totalBytes > maxBytes) {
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
  try {
    return parseBoundedPolicyJson(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
      maxBytes,
    );
  } catch {
    throw new DomainError('invalid_input');
  }
}

export function namedCookieFromRequest(request: Request, cookieName: string): string | undefined {
  const header = request.headers.get('cookie');
  if (header === null || header.length > 4_096) return undefined;
  for (const segment of header.split(';')) {
    const [name, ...rest] = segment.trim().split('=');
    if (name === cookieName) {
      const value = rest.join('=');
      return value.length <= 128 ? value : undefined;
    }
  }
  return undefined;
}

export function singleFormValue(form: FormData, key: string): FormDataEntryValue | null {
  const values = form.getAll(key);
  return values.length === 1 ? (values[0] ?? null) : null;
}

export function safeErrorQuery(error: unknown): string {
  if (error instanceof DomainError) {
    if (error.code === 'conflict') return 'conflict';
    if (error.code === 'csrf_rejected') return 'request_rejected';
    if (error.code === 'development_auth_unavailable') return 'unavailable';
    if (error.code === 'last_owner') return 'last_owner';
    if (error.code === 'stale_revision') return 'stale_revision';
  }
  return 'request_failed';
}
