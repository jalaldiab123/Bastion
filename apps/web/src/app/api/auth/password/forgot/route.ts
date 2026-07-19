import { NextResponse, type NextRequest } from 'next/server';

import { requestPasswordReset } from '@bastion/db';
import { DomainError } from '@bastion/shared';

import { NO_STORE_HEADERS } from '../../../../../server/human-auth-http';
import { authenticationRateKeys } from '../../../../../server/human-auth-http';
import { forgotPasswordSchema } from '../../../../../server/human-auth-schemas';
import { requestId, singleFormValue, validatedFormData } from '../../../../../server/http';
import { getWebRuntime } from '../../../../../server/runtime';

export const runtime = 'nodejs';

export async function POST(request: NextRequest): Promise<NextResponse> {
  const runtimeState = getWebRuntime();
  const id = requestId(request);
  try {
    if (
      runtimeState.config.humanAuthenticationMode !== 'password' ||
      runtimeState.mail === undefined
    ) {
      throw new DomainError('unauthenticated');
    }
    const form = await validatedFormData(request, runtimeState.config.origin, 1_024);
    const input = forgotPasswordSchema.parse({ email: singleFormValue(form, 'email') });
    const keys = authenticationRateKeys(
      request,
      runtimeState.config,
      runtimeState.humanAuth,
      input.email,
    );
    const token = await requestPasswordReset(runtimeState.database, {
      accountRateKey: keys.account,
      config: runtimeState.humanAuth,
      networkRateKey: keys.network,
      normalizedEmail: input.email,
    });
    if (token !== null) {
      await runtimeState.mail.send({
        actionUrl: `${runtimeState.config.origin}/reset-password#${token.rawToken}`,
        kind: 'password_reset',
        recipient: input.email,
      });
    }
  } catch {
    runtimeState.logger.warn(
      { requestId: id, result: 'accepted_generic' },
      'password reset request completed generically',
    );
  }
  return NextResponse.redirect(new URL('/forgot-password?sent=true', runtimeState.config.origin), {
    headers: NO_STORE_HEADERS,
    status: 303,
  });
}
