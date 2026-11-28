import crypto from 'node:crypto';
import { Request, Response, NextFunction } from 'express';

export interface RateLimitOptions {
  windowMs: number;
  maxRequests: number;
  disabled?: boolean;
  keyPrefix?: string;
}

interface RateLimitBucket {
  count: number;
  resetAtMs: number;
}

/**
 * Middleware ligero de Rate Limiting en memoria por IP (OWASP API4 — Unrestricted Resource Consumption / Anti-Scalping).
 * Configurable por variables de entorno para no interferir con pruebas ni con el benchmark de 200 TXS
 * cuando NODE_ENV=test o DISABLE_RATE_LIMIT=true.
 */
export function createIpRateLimiter(options: RateLimitOptions) {
  const buckets = new Map<string, RateLimitBucket>();

  return (req: Request, res: Response, next: NextFunction): void => {
    if (options.disabled) {
      next();
      return;
    }

    const now = Date.now();
    const forwardedFor = req.headers['x-forwarded-for'];
    const clientIp =
      (Array.isArray(forwardedFor)
        ? forwardedFor[0]
        : forwardedFor?.split(',')[0]?.trim()) ||
      req.ip ||
      req.socket?.remoteAddress ||
      'unknown';

    const key = `${options.keyPrefix || 'global'}:${clientIp}`;
    let bucket = buckets.get(key);

    if (!bucket || bucket.resetAtMs <= now) {
      bucket = {
        count: 0,
        resetAtMs: now + options.windowMs,
      };
    }

    bucket.count += 1;
    buckets.set(key, bucket);

    const remaining = Math.max(0, options.maxRequests - bucket.count);
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((bucket.resetAtMs - now) / 1000)
    );

    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader(
      'X-RateLimit-Reset',
      String(Math.ceil(bucket.resetAtMs / 1000))
    );

    if (bucket.count > options.maxRequests) {
      const correlationId = req.correlationId || `corr_${crypto.randomUUID()}`;
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error: 'RATE_LIMIT_EXCEEDED',
        error_code: 'RATE_LIMIT_EXCEEDED',
        message:
          'Has excedido el límite de solicitudes permitidas. Intenta nuevamente en unos segundos.',
        retry_after_seconds: retryAfterSeconds,
        correlation_id: correlationId,
      });
      return;
    }

    // Limpieza periódica ligera para evitar crecimiento ilimitado en memoria
    if (buckets.size > 5000) {
      for (const [k, b] of buckets.entries()) {
        if (b.resetAtMs <= now) {
          buckets.delete(k);
        }
      }
    }

    next();
  };
}
