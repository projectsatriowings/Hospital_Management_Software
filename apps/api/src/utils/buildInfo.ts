import fs from 'fs';
import path from 'path';
import net from 'net';
import tls from 'tls';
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

function resolveNextBuildId(): string | null {
  const candidates = [
    path.resolve(__dirname, '../../../../apps/web/.next/BUILD_ID'),
    path.resolve(__dirname, '../../../apps/web/.next/BUILD_ID'),
    path.resolve(process.cwd(), 'apps/web/.next/BUILD_ID'),
  ];
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        const id = fs.readFileSync(candidate, 'utf8').trim();
        if (id) return id.slice(0, 12);
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function resolveGitCommit(): string {
  const envCommit =
    process.env.BUILD_COMMIT ||
    process.env.GIT_COMMIT_SHA ||
    process.env.NEXT_PUBLIC_BUILD_COMMIT ||
    process.env.APP_BUILD_VERSION;
  if (envCommit && envCommit.trim()) {
    return envCommit.trim().slice(0, 12);
  }
  const nextBuildId = resolveNextBuildId();
  if (nextBuildId) {
    return nextBuildId;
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

let redisProbeCache: { status: 'CONNECTED' | 'UNAVAILABLE' | 'NOT_CONFIGURED'; expiresAt: number } | null = null;
let redisProbeInFlight: Promise<'CONNECTED' | 'UNAVAILABLE' | 'NOT_CONFIGURED'> | null = null;

/** Check Redis PING connectivity (supporting redis:// and rediss://) if REDIS_URL is configured. */
export async function checkRedisStatus(): Promise<'CONNECTED' | 'UNAVAILABLE' | 'NOT_CONFIGURED'> {
  if (!process.env.REDIS_URL) {
    return 'NOT_CONFIGURED';
  }
  const now = Date.now();
  if (redisProbeCache && redisProbeCache.expiresAt > now) {
    return redisProbeCache.status;
  }
  if (redisProbeInFlight) {
    return redisProbeInFlight;
  }
  redisProbeInFlight = new Promise<'CONNECTED' | 'UNAVAILABLE'>((resolve) => {
    let settled = false;
    const finish = (status: 'CONNECTED' | 'UNAVAILABLE', socket?: net.Socket) => {
      if (settled) return;
      settled = true;
      if (socket && !socket.destroyed) socket.destroy();
      redisProbeCache = { status, expiresAt: Date.now() + 10_000 };
      redisProbeInFlight = null;
      resolve(status);
    };
    try {
      const parsed = new URL(process.env.REDIS_URL!);
      const useTls = parsed.protocol === 'rediss:';
      const host = parsed.hostname || '127.0.0.1';
      const port = Number(parsed.port || (useTls ? 6380 : 6379));
      const socket = useTls
        ? tls.connect({ host, port, servername: host })
        : net.createConnection({ host, port });

      const timer = setTimeout(() => finish('UNAVAILABLE', socket), 2000);
      let buffer = '';

      const sendResp = (args: string[]) => {
        const parts = [`*${args.length}`];
        for (const a of args) {
          parts.push(`$${Buffer.byteLength(a)}`, a);
        }
        socket.write(`${parts.join('\r\n')}\r\n`);
      };

      const onReady = () => {
        if (parsed.password) {
          const authArgs = parsed.username && parsed.username !== 'default'
            ? ['AUTH', decodeURIComponent(parsed.username), decodeURIComponent(parsed.password)]
            : ['AUTH', decodeURIComponent(parsed.password)];
          sendResp(authArgs);
        }
        sendResp(['PING']);
      };

      socket.on(useTls ? 'secureConnect' : 'connect', onReady);
      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');
        if (buffer.includes('+PONG')) {
          clearTimeout(timer);
          finish('CONNECTED', socket);
        } else if (buffer.includes('-ERR') || buffer.includes('-WRONGPASS') || buffer.includes('-NOAUTH')) {
          clearTimeout(timer);
          finish('UNAVAILABLE', socket);
        }
      });
      socket.on('error', () => {
        clearTimeout(timer);
        finish('UNAVAILABLE', socket);
      });
    } catch {
      finish('UNAVAILABLE');
    }
  });
  return redisProbeInFlight;
}
