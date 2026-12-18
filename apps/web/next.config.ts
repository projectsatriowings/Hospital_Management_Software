import path from 'path';
import fs from 'fs';
import { execSync } from 'child_process';
import dotenv from 'dotenv';
import type { NextConfig } from "next";

const rootEnv = path.resolve(__dirname, '../../.env');
if (fs.existsSync(rootEnv)) {
  dotenv.config({ path: rootEnv });
}

function resolveAppVersion(): string {
  try {
    const rootPkgPath = path.resolve(__dirname, '../../package.json');
    if (fs.existsSync(rootPkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(rootPkgPath, 'utf8'));
      if (pkg?.version) return String(pkg.version);
    }
  } catch {
    // Fallback below
  }
  return '1.0.0';
}

function resolveGitCommit(): string {
  const fromEnv =
    process.env.NEXT_PUBLIC_BUILD_COMMIT ||
    process.env.NEXT_PUBLIC_BUILD_VERSION ||
    process.env.APP_BUILD_VERSION ||
    process.env.BUILD_COMMIT ||
    process.env.GIT_COMMIT_SHA;
  if (fromEnv && fromEnv.trim()) return fromEnv.trim().slice(0, 12);
  try {
    return execSync('git rev-parse --short HEAD', {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    })
      .toString('utf8')
      .trim();
  } catch {
    return 'dev';
  }
}

const buildVersion = process.env.NEXT_PUBLIC_APP_VERSION || resolveAppVersion();
const buildCommit = resolveGitCommit();
const buildDate = process.env.NEXT_PUBLIC_BUILD_DATE || process.env.BUILD_DATE || new Date().toISOString();

const nextConfig: NextConfig = {
  compress: true,
  cleanDistDir: true,
  generateBuildId: async () => buildCommit || String(Date.now()),
  ...(process.env.NEXT_PUBLIC_CDN_URL ? { assetPrefix: process.env.NEXT_PUBLIC_CDN_URL } : {}),
  experimental: {
    optimizePackageImports: ['lucide-react', '@tanstack/react-table', 'motion'],
  },
  transpilePackages: ['motion', 'motion-dom', 'framer-motion', '@enterprise-hms/ui'],
  env: {
    NEXT_PUBLIC_APP_VERSION: buildVersion,
    NEXT_PUBLIC_BUILD_VERSION: buildCommit,
    NEXT_PUBLIC_BUILD_COMMIT: buildCommit,
    NEXT_PUBLIC_BUILD_DATE: buildDate,
  },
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
