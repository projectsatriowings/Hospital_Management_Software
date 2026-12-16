import fs from 'fs';
import path from 'path';
import net from 'net';
import { execSync } from 'child_process';

export interface BuildInfo {
  version: string;
  commit: string;
  buildDate: string;
  displayVersion: string;
}

const STARTUP_TIMESTAMP = new Date().toISOString();

function resolvePackageVersion(): string {
  const candidates = [
    path.resolve(__dirname, '../../../../package.json'),
    path.resolve(__dirname, '../../../package.json'),
    path.resolve(process.cwd(), 'package.json'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const pkg = JSON.parse(fs.readFileSync(candidate, 'utf8'));
        if (pkg?.version && typeof pkg.version === 'string') {
          return pkg.version;
        }
      }
    } catch {
      // Try next candidate
    }
  }
  return '1.0.0';
}

function resolveGitCommit(): string {
  const envCommit =
    process.env.BUILD_COMMIT ||
    process.env.GIT_COMMIT_SHA ||
    process.env.NEXT_PUBLIC_BUILD_COMMIT;
  if (envCommit && envCommit.trim()) {
    return envCommit.trim().slice(0, 12);
  }
  try {
    return execSync('git rev-parse --short HEAD', {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    })
      .toString('utf8')
      .trim();
  } catch {
    return 'unknown';
  }
}

const CACHED_BUILD_INFO: BuildInfo = (() => {
  const version =
    process.env.BUILD_VERSION ||
    process.env.APP_VERSION ||
    process.env.NEXT_PUBLIC_APP_VERSION ||
    resolvePackageVersion();
  const commit = resolveGitCommit();
  const buildDate =
    process.env.BUILD_DATE ||
    process.env.DEPLOY_DATE ||
    process.env.NEXT_PUBLIC_BUILD_DATE ||
    STARTUP_TIMESTAMP;
  return {
    version,
    commit,
    buildDate,
    displayVersion: `v${version} (${commit})`,
  };
})();

/** Return build version, short commit hash, and deploy/startup ISO timestamp. */
export function getBuildInfo(): BuildInfo {
  return CACHED_BUILD_INFO;
}

/** Check Redis TCP connectivity if REDIS_URL is configured. */
export async function checkRedisStatus(): Promise<'CONNECTED' | 'UNAVAILABLE' | 'NOT_CONFIGURED'> {
  if (!process.env.REDIS_URL) {
    return 'NOT_CONFIGURED';
  }
  return new Promise<'CONNECTED' | 'UNAVAILABLE'>((resolve) => {
    try {
      const parsed = new URL(process.env.REDIS_URL!);
      const host = parsed.hostname || '127.0.0.1';
      const port = Number(parsed.port || 6379);
      const socket = net.createConnection({ host, port });
      const timer = setTimeout(() => {
        socket.destroy();
        resolve('UNAVAILABLE');
      }, 1000);
      socket.on('connect', () => {
        clearTimeout(timer);
        socket.end();
        resolve('CONNECTED');
      });
      socket.on('error', () => {
        clearTimeout(timer);
        resolve('UNAVAILABLE');
      });
    } catch {
      resolve('UNAVAILABLE');
    }
  });
}
