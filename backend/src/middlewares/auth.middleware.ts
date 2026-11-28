import crypto from 'node:crypto';
import { Request, Response, NextFunction } from 'express';

function safeSecretMatch(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function createAuthMiddleware(expectedApiKey: string, expectedBearer: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const authHeader = req.headers['authorization'];
    const apiKeyHeader = req.headers['x-veloztix-api-key'];

    // Check Bearer token using constant-time comparison
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim();
      if (safeSecretMatch(token, expectedBearer)) {
        return next();
      }
    }

    // Check API Key using constant-time comparison
    if (apiKeyHeader) {
      const key = String(Array.isArray(apiKeyHeader) ? apiKeyHeader[0] : apiKeyHeader).trim();
      if (safeSecretMatch(key, expectedApiKey)) {
        return next();
      }
    }

    res.status(401).json({
      error_code: 'UNAUTHORIZED',
      message:
        'Credenciales inválidas o no proporcionadas (BearerAuth o X-VelozTix-API-Key requerido).',
    });
  };
}
