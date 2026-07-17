import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export function GET(): NextResponse {
  return NextResponse.json(
    { service: 'bastion-marketing', status: 'ready', timestamp: new Date().toISOString() },
    { headers: { 'cache-control': 'no-store' }, status: 200 },
  );
}
