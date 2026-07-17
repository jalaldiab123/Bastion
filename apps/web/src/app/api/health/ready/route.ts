import { NextResponse } from 'next/server';

import { createWebReadinessResponse } from '../../../../server/health';
import { getWebRuntime } from '../../../../server/runtime';
import { webLifecycle } from '../../../../server/lifecycle';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(): Promise<NextResponse> {
  const response = await createWebReadinessResponse(
    getWebRuntime().database.check,
    new Date(),
    webLifecycle.isReady,
  );
  return NextResponse.json(response, {
    headers: { 'cache-control': 'no-store' },
    status: response.status === 'ready' ? 200 : 503,
  });
}
