import crypto from 'node:crypto';
import { Request, Response, NextFunction } from 'express';

function safeAdminTokenMatch(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Middleware de autenticación Fail-Closed para la Consola Admin (`/api/v1/admin/*`).
 * Valida estrictamente la cabecera `X-Admin-Token` en tiempo constante (`crypto.timingSafeEqual`).
 */
export function createAdminAuthMiddleware(expectedAdminToken: string) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!expectedAdminToken || expectedAdminToken.trim().length === 0) {
      res.status(401).json({
        error_code: 'ADMIN_UNAUTHORIZED',
        message: 'Cabecera X-Admin-Token requerida o inválida.',
      });
      return;
    }

    const rawHeader = req.headers['x-admin-token'];
    const provided = (
      Array.isArray(rawHeader) ? rawHeader[0] : rawHeader || ''
    ).trim();

    if (safeAdminTokenMatch(provided, expectedAdminToken)) {
      next();
      return;
    }

    res.status(401).json({
      error_code: 'ADMIN_UNAUTHORIZED',
      message: 'Cabecera X-Admin-Token requerida o inválida.',
    });
  };
}
