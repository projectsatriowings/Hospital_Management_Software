import { Request, Response, NextFunction } from 'express';
import { recordSlowOperation } from '../utils/systemHealth';

const SLOW_API_THRESHOLD_MS = Number(process.env.SLOW_API_THRESHOLD_MS || 300);

/**
 * Measures request duration, attaches `X-Response-Time`, and logs slow API
 * requests (>300ms by default) for profiling.
 */
export function timingMiddleware(req: Request, res: Response, next: NextFunction): void {
  const startNs = process.hrtime.bigint();

  const origEnd = res.end.bind(res);
  res.end = ((...args: any[]) => {
    const durationMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
    recordSlowOperation(durationMs, `${req.method} ${req.originalUrl}`);
    if (!res.headersSent) {
      res.setHeader('X-Response-Time', `${durationMs.toFixed(1)}ms`);
    }
    if (
      process.env.NODE_ENV !== 'test' &&
      (durationMs >= SLOW_API_THRESHOLD_MS || process.env.PROFILE_TIMING === 'true')
    ) {
      console.warn(
        `[API-TIMING] ${req.method} ${req.originalUrl} ${res.statusCode} ${durationMs.toFixed(1)}ms`
      );
    }
    return origEnd(...args);
  }) as Response['end'];

  next();
}
