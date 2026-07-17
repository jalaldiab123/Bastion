import type { NextConfig } from 'next';
import { join } from 'node:path';

const production = process.env.NODE_ENV === 'production';
const securityHeaders = [
  {
    key: 'Content-Security-Policy',
    value:
      "default-src 'self'; base-uri 'self'; connect-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; img-src 'self' data:; object-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'",
  },
  { key: 'Permissions-Policy', value: 'camera=(), geolocation=(), microphone=()' },
  { key: 'Referrer-Policy', value: 'no-referrer' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  ...(production
    ? [
        {
          key: 'Strict-Transport-Security',
          value: 'max-age=31536000; includeSubDomains',
        },
      ]
    : []),
];

const nextConfig: NextConfig = {
  generateBuildId: () => process.env.BASTION_BUILD_ID ?? 'bastion-local-build',
  async headers() {
    return [{ headers: securityHeaders, source: '/:path*' }];
  },
  output: 'standalone',
  outputFileTracingRoot: join(import.meta.dirname, '../..'),
  poweredByHeader: false,
  reactStrictMode: true,
  transpilePackages: [
    '@bastion/audit',
    '@bastion/auth',
    '@bastion/config',
    '@bastion/db',
    '@bastion/observability',
    '@bastion/shared',
    '@bastion/ui',
  ],
};

export default nextConfig;
