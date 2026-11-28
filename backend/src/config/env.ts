import dotenv from 'dotenv';
import path from 'node:path';

dotenv.config();

export interface AppConfig {
  port: number;
  host?: string;
  nodeEnv: string;
  bcvExchangeRate: number;
  privacySalt: string;
  vaultMasterKey: Buffer;
  jwtHmacSecret: string;
  webhookSecret: string;
  dbPath: string;
  apiKey: string;
  bearerToken: string;
  corsOrigins?: string[];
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

export const config: AppConfig = {
  port: Number(process.env.PORT) || 8000,
  host: process.env.HOST || '0.0.0.0',
  nodeEnv,
  bcvExchangeRate: Number(process.env.BCV_EXCHANGE_RATE) || 55.0,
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
  corsOrigins,
};
