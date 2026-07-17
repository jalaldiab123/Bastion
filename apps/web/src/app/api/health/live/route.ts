import { NextResponse } from 'next/server';

import { createWebLivenessResponse } from '../../../../server/health';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export function GET(): NextResponse {
  return NextResponse.json(createWebLivenessResponse(), {
    headers: { 'cache-control': 'no-store' },
    status: 200,
  });
}
