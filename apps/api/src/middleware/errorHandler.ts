import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../utils/errors';
import { TenantViolationError } from '@enterprise-hms/database';

export function errorHandler(
  err: any,
  req: Request,
  res: Response,
  next: NextFunction
) {
  const requestId = req.id || 'unknown';

  if (err instanceof AppError) {
    return res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        details: err.details,
        requestId,
      },
    });
  }

  if (err instanceof ZodError || err?.name === 'ZodError' || Array.isArray(err?.issues)) {
    const issues = err.issues || [];
    const details = issues.map((issue: any) => ({
      field: Array.isArray(issue.path) ? issue.path.join('.') : undefined,
      message: issue.message || 'Validation error',
      code: issue.code,
    }));

    const fieldSummary = details
      .map((d: any) => (d.field ? `${d.field}: ${d.message}` : d.message))
      .filter(Boolean)
      .slice(0, 3)
      .join('; ');

    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: fieldSummary || 'Invalid input parameters',
        details,
        requestId,
      },
    });
  }

  if (err instanceof TenantViolationError) {
    return res.status(403).json({
      error: {
        code: 'TENANT_VIOLATION',
        message: err.message,
        requestId,
      },
    });
  }

  // Map known Prisma client errors to clean HTTP status codes without leaking raw schema/SQL
  const prismaCode = typeof err?.code === 'string' ? err.code : '';
  if (prismaCode === 'P2002') {
    return res.status(409).json({
      error: {
        code: 'CONFLICT',
        message: 'A record with these unique details already exists.',
        requestId,
      },
    });
  }
  if (prismaCode === 'P2003') {
    return res.status(400).json({
      error: {
        code: 'INVALID_REFERENCE',
        message: 'Referenced record does not exist or cannot be linked.',
        requestId,
      },
    });
  }
  if (prismaCode === 'P2025') {
    return res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'Requested record was not found.',
        requestId,
      },
    });
  }
  if (prismaCode === 'P1001' || prismaCode === 'P1017' || prismaCode === 'P2024') {
    return res.status(503).json({
      error: {
        code: 'DATABASE_UNAVAILABLE',
        message: 'Database connection temporarily interrupted. Please retry.',
        requestId,
      },
    });
  }

  // Fallback for unhandled errors — never log raw error objects that may contain patient PII/PHI
  const safeErrorName = err?.name || 'Error';
  const safeErrorCode = err?.code || 'UNKNOWN';
  console.error(`[UnhandledError] [RequestId: ${requestId}] ${safeErrorName} (${safeErrorCode})`);

  const isDev = process.env.NODE_ENV !== 'production';
  return res.status(500).json({
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: isDev ? (err?.name || 'An unexpected error occurred') : 'An unexpected error occurred',
      requestId,
    },
  });
}
