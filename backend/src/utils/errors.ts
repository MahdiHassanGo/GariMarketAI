export type ErrorCode =
  | 'BAD_REQUEST'
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'SERVICE_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: ErrorCode,
    message: string,
    public readonly fields?: Record<string, string>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (msg: string, fields?: Record<string, string>) =>
  new AppError(400, 'BAD_REQUEST', msg, fields);
export const unauthorized = (msg = 'Authentication required') =>
  new AppError(401, 'UNAUTHORIZED', msg);
export const forbidden = (msg = 'Insufficient permissions') =>
  new AppError(403, 'FORBIDDEN', msg);
export const notFound = (msg = 'Resource not found') =>
  new AppError(404, 'NOT_FOUND', msg);
export const conflict = (msg: string) =>
  new AppError(409, 'CONFLICT', msg);
export const serviceUnavailable = (msg = 'Service temporarily unavailable') =>
  new AppError(503, 'SERVICE_UNAVAILABLE', msg);
