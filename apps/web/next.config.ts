import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  transpilePackages: ['@bastion/config', '@bastion/db', '@bastion/observability'],
};

export default nextConfig;
