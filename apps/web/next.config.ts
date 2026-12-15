import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';
import type { NextConfig } from "next";

const rootEnv = path.resolve(__dirname, '../../.env');
if (fs.existsSync(rootEnv)) {
  dotenv.config({ path: rootEnv });
}

function resolveBuildVersion(): string {
  if (process.env.NEXT_PUBLIC_BUILD_VERSION) return process.env.NEXT_PUBLIC_BUILD_VERSION;
  if (process.env.APP_BUILD_VERSION) return process.env.APP_BUILD_VERSION;
  try {
    const gitHead = path.resolve(__dirname, '../../.git/HEAD');
    if (fs.existsSync(gitHead)) {
      const head = fs.readFileSync(gitHead, 'utf8').trim();
      if (head.startsWith('ref: ')) {
        const refPath = path.resolve(__dirname, '../../.git', head.slice(5));
        if (fs.existsSync(refPath)) return fs.readFileSync(refPath, 'utf8').trim().slice(0, 7);
      }
      return head.slice(0, 7);
    }
  } catch {
    // ignore
  }
  return '1.0.0';
}

const nextConfig: NextConfig = {
  compress: true,
  env: {
    NEXT_PUBLIC_BUILD_VERSION: resolveBuildVersion(),
  },
  experimental: {
    optimizePackageImports: ['lucide-react', '@tanstack/react-table', 'motion'],
  },
  transpilePackages: ['motion', 'motion-dom', 'framer-motion', '@enterprise-hms/ui'],
  devIndicators: {
    position: 'bottom-right',
  },
  async headers() {
    return [
      {
        source: '/((?!_next/static|_next/image|favicon.ico).*)',
        headers: [
          {
            key: 'Cache-Control',
            value: 'no-store, no-cache, must-revalidate, private',
          },
        ],
      },
    ];
  },
  async rewrites() {
    const apiOrigin = (
      process.env.API_INTERNAL_URL || `http://127.0.0.1:${process.env.PORT || 4000}`
    ).replace(/\/+$/, '');
    return [
      {
        source: '/api/:path*',
        destination: `${apiOrigin}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
