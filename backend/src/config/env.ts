import dotenv from 'dotenv';
import crypto from 'node:crypto';
import path from 'node:path';

dotenv.config();

export interface AppConfig {
  port: number;
  host?: string;
  nodeEnv: string;
  bcvExchangeRate: number;
  bcvRateApiUrl?: string;
  bcvFallbackRate?: number;
  bcvCacheTtlMs?: number;
  privacySalt: string;
  vaultMasterKey: Buffer;
  jwtHmacSecret: string;
  webhookSecret: string;
  dbPath: string;
  apiKey: string;
  bearerToken: string;
  aiServiceUrl?: string;
  aiTimeoutMs?: number;
  aiInternalToken?: string;
  adminInternalToken?: string;
  corsOrigins?: string[];
  adminAllowedOrigins?: string[];
  smtp?: {
    host?: string;
    port?: number;
    user?: string;
    pass?: string;
    from?: string;
  };
}

const nodeEnv = process.env.NODE_ENV || 'development';

/**
 * Resuelve variables criptográficas priorizando nombres explícitos del sistema
 * (`PII_VAULT_MASTER_KEY`, `WEBHOOK_HMAC_SECRET`, `JWT_TICKET_SECRET`, `PII_HASH_SALT`)
 * con retrocompatibilidad para alias heredados. En producción exige definición explícita
 * en entorno; fuera de producción utiliza valores sandbox no productivos.
 */
function resolveSecret(
  primaryVar: string,
  aliasVar: string | null,
  sandboxFallback: string
): string {
  const value =
    process.env[primaryVar] || (aliasVar ? process.env[aliasVar] : undefined);
  if (value && value.trim().length > 0) {
    return value.trim();
  }
  if (nodeEnv === 'production') {
    throw new Error(
      `[Security Config] Missing required cryptographic secret in production: ${primaryVar}`
    );
  }
  return sandboxFallback;
}

const rawMasterKey = resolveSecret(
  'PII_VAULT_MASTER_KEY',
  'VAULT_MASTER_KEY',
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
);

const defaultCorsOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'http://localhost:8000',
  'http://127.0.0.1:8000',
];

const corsOrigins = process.env.CORS_ORIGINS
  ? process.env.CORS_ORIGINS.split(',')
      .map((o) => o.trim())
      .filter(Boolean)
  : defaultCorsOrigins;

const defaultAdminAllowedOrigins = [
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  'http://localhost:4174',
  'http://127.0.0.1:4174',
];

const adminAllowedOrigins = process.env.ADMIN_ALLOWED_ORIGINS
  ? process.env.ADMIN_ALLOWED_ORIGINS.split(',')
      .map((o) => o.trim())
      .filter(Boolean)
  : defaultAdminAllowedOrigins;

const fallbackBcvRate =
  Math.round(
    (Number(process.env.BCV_FALLBACK_RATE || process.env.BCV_EXCHANGE_RATE) ||
      55.0) * 100
  ) / 100;

// Author's anti-vibecoding note: fail-closed si NODE_ENV=production no define AI_INTERNAL_TOKEN; token efímero en dev/test
function resolveAiInternalToken(): string {
  const envToken = process.env.AI_INTERNAL_TOKEN?.trim();
  if (nodeEnv === 'production' && !envToken) {
    throw new Error('AI_INTERNAL_TOKEN is required in production (fail-closed).');
  }
  return envToken || crypto.randomBytes(24).toString('hex');
}

// Fail-closed si NODE_ENV=production no define ADMIN_INTERNAL_TOKEN (o alias ADMIN_API_TOKEN); token efímero en dev/test
function resolveAdminInternalToken(): string {
  const envToken =
    process.env.ADMIN_INTERNAL_TOKEN?.trim() ||
    process.env.ADMIN_API_TOKEN?.trim();
  if (nodeEnv === 'production' && !envToken) {
    throw new Error('ADMIN_INTERNAL_TOKEN is required in production (fail-closed).');
  }
  return envToken || crypto.randomBytes(24).toString('hex');
}

function resolveOptionalEnv(varName: string): string | undefined {
  const raw = process.env[varName]?.trim();
  if (!raw || (raw.startsWith('<') && raw.endsWith('>'))) {
    return undefined;
  }
  return raw;
}

const rawSmtpPort = resolveOptionalEnv('SMTP_PORT');
const parsedSmtpPort = rawSmtpPort ? Number(rawSmtpPort) : undefined;

export const config: AppConfig = {
  port: Number(process.env.PORT) || 8000,
  host: process.env.HOST || '0.0.0.0',
  nodeEnv,
  bcvExchangeRate: fallbackBcvRate,
  bcvRateApiUrl:
    process.env.BCV_RATE_API_URL || 'https://ve.dolarapi.com/v1/dolares/oficial',
  bcvFallbackRate: fallbackBcvRate,
  bcvCacheTtlMs: Number(process.env.BCV_CACHE_TTL_MS) || 3_600_000,
  privacySalt: resolveSecret(
    'PII_HASH_SALT',
    'PRIVACY_SALT',
    'vt_sandbox_2026_salt'
  ),
  vaultMasterKey: Buffer.from(rawMasterKey, 'hex'),
  jwtHmacSecret: resolveSecret(
    'JWT_TICKET_SECRET',
    'JWT_HMAC_SECRET',
    'veloztix_sandbox_jwt_ticket_secret_2026'
  ),
  webhookSecret: resolveSecret(
    'WEBHOOK_HMAC_SECRET',
    'WEBHOOK_SECRET',
    'sandbox_webhook_hmac_secret_2026'
  ),
  dbPath: process.env.DB_PATH || path.join(process.cwd(), 'data', 'veloztix.sqlite'),
  apiKey: resolveSecret('API_KEY', null, 'test_api_key_ucab_2026'),
  bearerToken: resolveSecret('BEARER_TOKEN', null, 'test_bearer_token_ucab_2026'),
  aiServiceUrl: process.env.AI_SERVICE_URL || 'http://127.0.0.1:8001',
  aiTimeoutMs: Number(process.env.AI_TIMEOUT_MS) || 60,
  aiInternalToken: resolveAiInternalToken(),
  adminInternalToken: resolveAdminInternalToken(),
  corsOrigins,
  adminAllowedOrigins,
  smtp: {
    host: resolveOptionalEnv('SMTP_HOST'),
    port: parsedSmtpPort && Number.isFinite(parsedSmtpPort) ? parsedSmtpPort : undefined,
    user: resolveOptionalEnv('SMTP_USER'),
    pass: resolveOptionalEnv('SMTP_PASS'),
    from: resolveOptionalEnv('SMTP_FROM'),
  },
};
