import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

declare global {
  namespace Express {
    interface Request {
      requestId?: string;
    }
  }
}

export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header('x-request-id');
  const valid = incoming && /^[a-zA-Z0-9_-]{8,64}$/.test(incoming) ? incoming : randomUUID();
  req.requestId = valid;
  res.setHeader('X-Request-Id', valid);
  next();
}
