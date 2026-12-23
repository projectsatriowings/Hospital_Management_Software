import { Request, Response, NextFunction } from 'express';
import Redis from 'ioredis';
import { AppError } from '../utils/errors';

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyPrefix: string;
  keyGenerator?: (req: Request) => string;
  message?: string;
}

let sharedRedisClient: Redis | null = null;
let redisInitAttempted = false;

export function getRateLimitRedisClient(): Redis | null {
  if (redisInitAttempted) return sharedRedisClient;
  redisInitAttempted = true;
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) return null;
  try {
    const useTls = redisUrl.startsWith('rediss://');
    sharedRedisClient = new Redis(redisUrl, {
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
      lazyConnect: true,
      connectTimeout: 5000,
      ...(useTls ? { tls: { rejectUnauthorized: false } } : {}),
    });
    sharedRedisClient.on('error', () => {
      // Fallback to in-memory store on transient Redis errors
    });
    sharedRedisClient.connect().catch(() => {
      // Non-fatal: falls back to in-memory rate limit and cache until Redis becomes reachable
    });
    return sharedRedisClient;
  } catch {
    return null;
  }
}

const memoryStore = new Map<string, RateLimitEntry>();

// Periodic cleanup for expired in-memory windows
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of memoryStore.entries()) {
    if (v.resetAt <= now) memoryStore.delete(k);
  }
}, 60_000).unref();

export function resetInMemoryRateLimits() {
  memoryStore.clear();
}

export function createRateLimiter(options: RateLimitOptions) {
  const { windowMs, max, keyPrefix, keyGenerator, message } = options;

  return async (req: Request, res: Response, next: NextFunction) => {
    try {
      const clientKey = keyGenerator
        ? keyGenerator(req)
        : req.ip || (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || 'unknown';
      const bucketKey = `rl:${keyPrefix}:${clientKey}`;
      const now = Date.now();

      let count = 0;
      let resetAt = now + windowMs;

      const redis = getRateLimitRedisClient();
      if (redis && redis.status === 'ready') {
        try {
          count = await redis.incr(bucketKey);
          if (count === 1) {
            await redis.pexpire(bucketKey, windowMs);
          } else {
            const ttl = await redis.pttl(bucketKey);
            if (ttl > 0) resetAt = now + ttl;
          }
        } catch {
          count = 0;
        }
      }

      if (count === 0) {
        const existing = memoryStore.get(bucketKey);
        if (!existing || existing.resetAt <= now) {
          memoryStore.set(bucketKey, { count: 1, resetAt });
          count = 1;
        } else {
          existing.count += 1;
          count = existing.count;
          resetAt = existing.resetAt;
        }
      }

      res.setHeader('X-RateLimit-Limit', String(max));
      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, max - count)));
      res.setHeader('X-RateLimit-Reset', String(Math.ceil(resetAt / 1000)));

      if (count > max) {
        const retryAfterSec = Math.max(1, Math.ceil((resetAt - now) / 1000));
        res.setHeader('Retry-After', String(retryAfterSec));
        return next(
          new AppError(
            429,
            'RATE_LIMIT_EXCEEDED',
            message || 'Too many requests. Please try again later.'
          )
        );
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}

export const authRateLimiter = createRateLimiter({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 60_000),
  max: Number(process.env.RATE_LIMIT_AUTH_MAX || 30),
  keyPrefix: 'auth',
  message: 'Too many authentication attempts. Please wait before trying again.',
});

// Public patient feedback links (no login): low limit to stop scraping and spam.
export const publicFeedbackRateLimiter = createRateLimiter({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 60_000),
  max: Number(process.env.RATE_LIMIT_FEEDBACK_MAX || 10),
  keyPrefix: 'public_feedback',
  message: 'Too many feedback requests. Please try again later.',
});

// Patient side of a video call (no login): the call screen checks in every 2 seconds, per join link.
export const videoCallRateLimiter = createRateLimiter({
  windowMs: 60_000,
  max: 120,
  keyPrefix: 'video_call',
  keyGenerator: (req) => String(req.params.token),
  message: 'Too many video call requests. Please wait a moment.',
});

export const publicReportRateLimiter = createRateLimiter({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 60_000),
  max: Number(process.env.RATE_LIMIT_PUBLIC_MAX || 60),
  keyPrefix: 'public_report',
  message: 'Too many report requests. Please try again later.',
});

export const apiRateLimiter = createRateLimiter({
  windowMs: Number(process.env.RATE_LIMIT_WINDOW_MS || 60_000),
  max: Number(process.env.RATE_LIMIT_API_MAX || 600),
  keyPrefix: 'api_global',
  message: 'API rate limit exceeded. Please slow down and retry shortly.',
});
