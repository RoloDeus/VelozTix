import dotenv from 'dotenv';
import crypto from 'node:crypto';
import path from 'node:path';

dotenv.config();

export interface AppConfig {
  port: number;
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
  aiServiceUrl: string;
  aiTimeoutMs: number;
  aiInternalToken: string;
}

const rawMasterKey =
  process.env.VAULT_MASTER_KEY ||
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const fallbackBcvRate =
  Math.round(
    (Number(process.env.BCV_FALLBACK_RATE || process.env.BCV_EXCHANGE_RATE) ||
      55.0) * 100
  ) / 100;

const nodeEnv = process.env.NODE_ENV || 'development';

// Author's anti-vibecoding note: fail-closed si NODE_ENV=production no define AI_INTERNAL_TOKEN; token efímero en dev/test
function resolveAiInternalToken(): string {
  const envToken = process.env.AI_INTERNAL_TOKEN?.trim();
  if (nodeEnv === 'production' && !envToken) {
    throw new Error('AI_INTERNAL_TOKEN is required in production (fail-closed).');
  }
  return envToken || crypto.randomBytes(24).toString('hex');
}

export const config: AppConfig = {
  port: Number(process.env.PORT) || 8000,
  nodeEnv,
  bcvExchangeRate: fallbackBcvRate,
  bcvRateApiUrl:
    process.env.BCV_RATE_API_URL || 'https://ve.dolarapi.com/v1/dolares/oficial',
  bcvFallbackRate: fallbackBcvRate,
  bcvCacheTtlMs: Number(process.env.BCV_CACHE_TTL_MS) || 3_600_000,
  privacySalt: process.env.PRIVACY_SALT || 'vt_ucab_2026_salt',
  vaultMasterKey: Buffer.from(rawMasterKey, 'hex'),
  jwtHmacSecret:
    process.env.JWT_HMAC_SECRET || 'veloztix_super_secret_jwt_hmac_2026',
  webhookSecret:
    process.env.WEBHOOK_SECRET || 'secret_webhook_pago_movil_2026',
  dbPath: process.env.DB_PATH || path.join(process.cwd(), 'data', 'veloztix.sqlite'),
  apiKey: process.env.API_KEY || 'test_api_key_ucab_2026',
  bearerToken: process.env.BEARER_TOKEN || 'test_bearer_token_ucab_2026',
  aiServiceUrl: process.env.AI_SERVICE_URL || 'http://127.0.0.1:8001',
  aiTimeoutMs: Number(process.env.AI_TIMEOUT_MS) || 60,
  aiInternalToken: resolveAiInternalToken(),
};

