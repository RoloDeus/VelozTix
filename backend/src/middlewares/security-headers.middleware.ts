import crypto from 'node:crypto';
import { Request, Response, NextFunction } from 'express';

/**
 * Middleware global de Cabeceras de Seguridad HTTP en Express (OWASP API8 / DAST / OWASP ZAP)
 * Alineado con PCI-DSS v4.0 (Alcance Delegador) y SUDEBAN 641.10 y 001-21 — VelozTix (Equipo 3).
 */
export function securityHeadersMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  // Correlation ID seguro para trazabilidad sin exponer PII
  const incomingCorrelation = req.headers['x-correlation-id'];
  const rawCorrelation = Array.isArray(incomingCorrelation)
    ? incomingCorrelation[0]
    : incomingCorrelation;
  const safeCorrelation =
    rawCorrelation && /^[a-zA-Z0-9_-]{8,80}$/.test(rawCorrelation)
      ? rawCorrelation
      : `corr_${crypto.randomUUID()}`;

  req.correlationId = safeCorrelation;
  res.setHeader('X-Correlation-ID', safeCorrelation);

  // Cabeceras defensivas HTTP (OWASP API8 / DAST)
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
  );
  res.setHeader(
    'Strict-Transport-Security',
    'max-age=63072000; includeSubDomains; preload'
  );
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=()'
  );
  res.setHeader(
    'Cache-Control',
    'no-store, no-cache, must-revalidate, proxy-revalidate'
  );
  res.setHeader('Pragma', 'no-cache');

  next();
}
