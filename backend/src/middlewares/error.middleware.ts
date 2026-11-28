import { Request, Response, NextFunction } from 'express';

export function errorHandler(
  err: any,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  // Handle malformed JSON from express.json() without leaking parser stack traces
  if (
    (err instanceof SyntaxError && 'body' in err) ||
    err?.type === 'entity.parse.failed'
  ) {
    res.status(400).json({
      error_code: 'INVALID_JSON',
      message: 'El cuerpo de la solicitud contiene JSON malformado.',
    });
    return;
  }

  if (err?.type === 'entity.too.large') {
    res.status(413).json({
      error_code: 'PAYLOAD_TOO_LARGE',
      message: 'El cuerpo de la solicitud excede el tamaño máximo permitido.',
    });
    return;
  }

  const status = typeof err?.status === 'number' && err.status >= 400 && err.status < 600
    ? err.status
    : 500;

  if (status >= 500) {
    res.status(500).json({
      error_code: 'INTERNAL_SERVER_ERROR',
      message: 'Ocurrió un error interno al procesar la solicitud.',
    });
    return;
  }

  res.status(status).json({
    error_code: err?.errorCode || 'BAD_REQUEST',
    message: err?.message || 'La solicitud no pudo ser procesada.',
  });
}
