import { describe, expect, it } from 'vitest';

import { DomainError } from '@bastion/shared';

import {
  safeErrorQuery,
  sessionCookieFromRequest,
  singleFormValue,
  validatedFormData,
} from '../src/server/http.js';

const origin = 'http://127.0.0.1:3000';

describe('control-plane HTTP boundaries', () => {
  it('accepts a bounded same-origin form request', async () => {
    const request = new Request(`${origin}/api/auth/development/login`, {
      body: new URLSearchParams({ identity: 'owner@bastion.local' }),
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin,
      },
      method: 'POST',
    });

    const form = await validatedFormData(request, origin);
    expect(form.get('identity')).toBe('owner@bastion.local');
  });

  it('supports an explicit bounded policy-editor limit without weakening the default', async () => {
    const body = new URLSearchParams({ document: 'x'.repeat(70_000) });
    const accepted = new Request(`${origin}/api/control-plane/policy-versions/update`, {
      body,
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      method: 'POST',
    });
    await expect(validatedFormData(accepted, origin, 128 * 1_024)).resolves.toBeInstanceOf(
      FormData,
    );
    const rejected = new Request(`${origin}/api/control-plane/policy-versions/update`, {
      body,
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin },
      method: 'POST',
    });
    await expect(validatedFormData(rejected, origin)).rejects.toMatchObject({
      code: 'invalid_input',
    } satisfies Partial<DomainError>);
  });

  it('rejects cross-origin, unsupported, and oversized requests', async () => {
    const crossOrigin = new Request(`${origin}/api/auth/logout`, {
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://evil.test' },
      method: 'POST',
    });
    await expect(validatedFormData(crossOrigin, origin)).rejects.toMatchObject({
      code: 'csrf_rejected',
    } satisfies Partial<DomainError>);

    const unsupported = new Request(`${origin}/api/auth/logout`, {
      headers: { 'content-type': 'application/json', origin },
      method: 'POST',
    });
    await expect(validatedFormData(unsupported, origin)).rejects.toMatchObject({
      code: 'invalid_input',
    } satisfies Partial<DomainError>);

    const contentTypePrefixBypass = new Request(`${origin}/api/auth/logout`, {
      headers: {
        'content-type': 'application/x-www-form-urlencoded-malicious',
        origin,
      },
      method: 'POST',
    });
    await expect(validatedFormData(contentTypePrefixBypass, origin)).rejects.toMatchObject({
      code: 'invalid_input',
    } satisfies Partial<DomainError>);

    const oversized = new Request(`${origin}/api/auth/logout`, {
      headers: {
        'content-length': '65537',
        'content-type': 'application/x-www-form-urlencoded',
        origin,
      },
      method: 'POST',
    });
    await expect(validatedFormData(oversized, origin)).rejects.toMatchObject({
      code: 'invalid_input',
    } satisfies Partial<DomainError>);

    const streamedOversized = new Request(`${origin}/api/auth/logout`, {
      body: new URLSearchParams({ value: 'x'.repeat(65_537) }),
      headers: { origin },
      method: 'POST',
    });
    await expect(validatedFormData(streamedOversized, origin)).rejects.toMatchObject({
      code: 'invalid_input',
    } satisfies Partial<DomainError>);
  });

  it('reads only the bounded named session cookie', () => {
    const request = new Request(origin, {
      headers: { cookie: 'other=value; bastion_session=opaque-token; ignored=value' },
    });
    expect(sessionCookieFromRequest(request)).toBe('opaque-token');

    const oversized = new Request(origin, {
      headers: { cookie: `bastion_session=${'x'.repeat(129)}` },
    });
    expect(sessionCookieFromRequest(oversized)).toBeUndefined();
  });

  it('rejects ambiguous duplicate mutation fields', () => {
    const form = new FormData();
    form.append('role', 'viewer');
    form.append('role', 'owner');
    expect(singleFormValue(form, 'role')).toBeNull();
    expect(singleFormValue(form, 'missing')).toBeNull();
  });

  it('uses a fixed allowlist for user-facing errors', () => {
    expect(safeErrorQuery(new DomainError('csrf_rejected'))).toBe('request_rejected');
    expect(safeErrorQuery(new DomainError('stale_revision'))).toBe('stale_revision');
    expect(safeErrorQuery(new Error('database password leaked'))).toBe('request_failed');
  });
});
