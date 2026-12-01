import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { ZodTypeAny } from 'zod';
import { badRequest } from '../utils/errors';

export function requireJsonContentType(req: Request, _res: Response, next: NextFunction): void {
  if (['GET', 'HEAD', 'OPTIONS', 'DELETE'].includes(req.method)) {
    next();
    return;
  }
  const hasBody =
    req.headers['content-length'] !== undefined && Number(req.headers['content-length']) > 0;
  if (!hasBody || req.is('application/json')) {
    next();
    return;
  }
  next(badRequest('Content-Type must be application/json'));
}

export function validateBody<T extends ZodTypeAny>(schema: T): RequestHandler {
  return (req, _res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      next(parsed.error);
      return;
    }
    req.body = parsed.data;
    next();
  };
}
