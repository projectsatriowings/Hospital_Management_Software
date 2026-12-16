import { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';

declare global {
  namespace Express {
    interface Request {
      id: string;
      startTime: number;
    }
  }
}

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction) {
  const reqId = (req.headers['x-request-id'] as string) || crypto.randomUUID();
  req.id = reqId;
  req.startTime = Date.now();
  const startNs = process.hrtime.bigint();
  res.setHeader('X-Request-Id', reqId);

  const origWriteHead = res.writeHead.bind(res);
  res.writeHead = ((...args: any[]) => {
    if (!res.headersSent) {
      const ms = Number(process.hrtime.bigint() - startNs) / 1e6;
      const rounded = ms.toFixed(1);
      res.setHeader('X-Response-Time', `${rounded}ms`);
      res.setHeader('Server-Timing', `api;dur=${rounded}`);
    }
    return (origWriteHead as (...a: any[]) => Response)(...args);
  }) as any;

  res.on('finish', () => {
    const ms = Math.round(Number(process.hrtime.bigint() - startNs) / 1e6);
    if (process.env.NODE_ENV !== 'test' || process.env.API_TIMING_LOGS === 'true') {
      const tag = ms >= 300 ? '[SLOW_API]' : '[API]';
      console.log(`${tag} ${req.method} ${req.originalUrl || req.path} ${res.statusCode} ${ms}ms (${req.id})`);
    }
  });

  next();
}
