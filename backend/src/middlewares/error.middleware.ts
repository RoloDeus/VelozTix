import crypto from 'node:crypto';
import { Request, Response, NextFunction } from 'express';

/**
 * Manejo global de errores sin exposición de stack traces ni detalles internos (OWASP API8 / Information Disclosure).
 * Garantiza respuestas JSON limpias con `correlation_id` conforme a SUDEBAN 641.10 y 001-21 — VelozTix (Equipo 3).
 */
export function errorHandler(
  err: any,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  const correlationId = req.correlationId || `corr_${crypto.randomUUID()}`;
  res.setHeader('X-Correlation-ID', correlationId);

  // Detección segura de JSON malformado enviado a express.json() sin filtrar stack traces
  if (
    (err instanceof SyntaxError && 'body' in err) ||
    err?.type === 'entity.parse.failed' ||
    (err instanceof SyntaxError && (err as { status?: number })?.status === 400)
  ) {
    res.status(400).json({
      error: 'INVALID_JSON',
      error_code: 'INVALID_JSON',
      message: 'El cuerpo de la solicitud contiene JSON malformado.',
      correlation_id: correlationId,
    });
    return;
  }

  if (err?.type === 'entity.too.large') {
    res.status(413).json({
      error: 'PAYLOAD_TOO_LARGE',
      error_code: 'PAYLOAD_TOO_LARGE',
      message: 'El cuerpo de la solicitud excede el tamaño máximo permitido.',
      correlation_id: correlationId,
    });
    return;
  }

  const status =
    typeof err?.status === 'number' && err.status >= 400 && err.status < 600
      ? err.status
      : 500;

  if (status >= 500) {
    const internalName = err instanceof Error ? err.name : 'UnhandledException';
    console.error(
      `[AppSec ErrorHandler] correlation_id=${correlationId} path=${req.path} type=${internalName}`
    );

    res.status(500).json({
      error: 'INTERNAL_ERROR',
      error_code: 'INTERNAL_SERVER_ERROR',
      message: 'No se pudo procesar la solicitud',
      correlation_id: correlationId,
    });
    return;
  }

  res.status(status).json({
    error: err?.errorCode || 'BAD_REQUEST',
    error_code: err?.errorCode || 'BAD_REQUEST',
    message: err?.message || 'La solicitud no pudo ser procesada.',
    correlation_id: correlationId,
  });
}
