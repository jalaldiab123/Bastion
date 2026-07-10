import { NextResponse } from 'next/server';

import { createWebReadinessResponse } from '../../../../server/health';
import { getWebRuntime } from '../../../../server/runtime';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(): Promise<NextResponse> {
  const response = await createWebReadinessResponse(getWebRuntime().database.check);
  return NextResponse.json(response, { status: response.status === 'ready' ? 200 : 503 });
}
