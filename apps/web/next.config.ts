import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  transpilePackages: [
    '@bastion/audit',
    '@bastion/auth',
    '@bastion/config',
    '@bastion/db',
    '@bastion/observability',
    '@bastion/shared',
  ],
};

export default nextConfig;
