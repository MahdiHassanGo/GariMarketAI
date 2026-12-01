import type { NextConfig } from 'next';

const internalApiUrl = process.env.INTERNAL_API_URL ?? 'http://127.0.0.1:4000';

const nextConfig: NextConfig = {
  poweredByHeader: false,
  allowedDevOrigins: ['192.168.0.121', 'localhost', '127.0.0.1'],
  async rewrites() {
    return [{ source: '/api/v1/:path*', destination: `${internalApiUrl}/api/v1/:path*` }];
  },
};

export default nextConfig;
