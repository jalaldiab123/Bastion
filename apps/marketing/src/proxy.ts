import { NextResponse, type NextRequest } from 'next/server';

export function proxy(request: NextRequest): NextResponse {
  if (process.env.NODE_ENV !== 'production') return NextResponse.next();
  try {
    const expectedHost = new URL(process.env.MARKETING_ORIGIN ?? '').host;
    if (expectedHost !== '' && request.headers.get('host') === expectedHost) {
      return NextResponse.next();
    }
  } catch {
    // Startup configuration reports the variable name; requests still fail closed here.
  }
  return NextResponse.json(
    { service: 'bastion-marketing', status: 'invalid_request' },
    { headers: { 'cache-control': 'no-store' }, status: 400 },
  );
}

export const config = { matcher: '/:path*' };
