import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { AppError } from '../utils/errors';

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    error: { code: 'NOT_FOUND', message: 'Endpoint not found', requestId: req.requestId ?? 'unknown' },
  });
}

export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const requestId = req.requestId ?? 'unknown';

  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        requestId,
        ...(err.fields ? { fields: err.fields } : {}),
      },
    });
    return;
  }

  if (err instanceof ZodError) {
    const fields: Record<string, string> = {};
    for (const issue of err.issues) fields[issue.path.join('.') || 'body'] = issue.message;
    res.status(400).json({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid request payload', requestId, fields },
    });
    return;
  }

  if (typeof err === 'object' && err !== null && 'code' in err && (err as { code?: unknown }).code === 'P2002') {
    res.status(409).json({
      error: { code: 'CONFLICT', message: 'A record with that unique identifier already exists', requestId },
    });
    return;
  }

  if (typeof err === 'object' && err !== null && 'type' in err) {
    const bodyErr = err as { type?: string; status?: number };
    if (bodyErr.type === 'entity.parse.failed') {
      res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Malformed JSON body', requestId } });
      return;
    }
    if (bodyErr.type === 'entity.too.large' || bodyErr.status === 413) {
      res.status(413).json({
        error: { code: 'BAD_REQUEST', message: 'Request payload exceeds 64 KiB limit', requestId },
      });
      return;
    }
  }

  res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred', requestId },
  });
}
