import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { Logger } from 'pino';
import { safeError } from './logger.js';

/** An error that is safe to show to the client (status + public message + stable code). */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly publicMessage: string,
    options?: { cause?: unknown },
  ) {
    super(publicMessage, options);
    this.name = 'AppError';
  }
}

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(new AppError(404, 'not_found', 'Not found'));
};

/**
 * Central error handler. Clients only ever see { error: { code, message } };
 * stack traces and internal messages go to the (redacted) log only.
 */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err, req, res, _next) => {
    // Body-parser errors (malformed JSON, too large) carry a status and type.
    const bodyErr = err as { status?: number; type?: string };
    let appErr: AppError;
    if (err instanceof AppError) {
      appErr = err;
    } else if (bodyErr.type === 'entity.parse.failed') {
      appErr = new AppError(400, 'invalid_json', 'Request body is not valid JSON');
    } else if (bodyErr.type === 'entity.too.large') {
      appErr = new AppError(413, 'payload_too_large', 'Request body is too large');
    } else {
      appErr = new AppError(500, 'internal_error', 'Something went wrong. Please try again later.');
    }

    // Error messages are never logged (they can echo user content); type/code/stack frames are.
    const logFields = { error: safeError(err), method: req.method, path: req.path, status: appErr.status, errorCode: appErr.code };
    if (appErr.status >= 500) logger.error(logFields, 'request failed');
    else logger.warn(logFields, 'request rejected');

    if (res.headersSent) return;
    res.status(appErr.status).json({ error: { code: appErr.code, message: appErr.publicMessage } });
  };
}
