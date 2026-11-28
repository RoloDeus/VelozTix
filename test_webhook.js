import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// 1. Leer secreto desde variables de entorno (WEBHOOK_HMAC_SECRET o WEBHOOK_SECRET) o backend/.env local
function resolveWebhookSecret() {
  if (process.env.WEBHOOK_HMAC_SECRET) return process.env.WEBHOOK_HMAC_SECRET.trim();
  if (process.env.WEBHOOK_SECRET) return process.env.WEBHOOK_SECRET.trim();

  const envPath = path.resolve(__dirname, 'backend', '.env');
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, 'utf8');
    const match = envContent.match(/(?:WEBHOOK_HMAC_SECRET|WEBHOOK_SECRET)=(.*)/);
    if (match && match[1]) return match[1].trim();
  }
  return null;
}

const secret = resolveWebhookSecret();
if (!secret) {
  console.error(
    'Error: define WEBHOOK_HMAC_SECRET (o WEBHOOK_SECRET) en el entorno o en backend/.env antes de ejecutar este script.'
  );
  process.exit(1);
}

// 2. Parámetros de la orden de prueba en [SIMULADO - SANDBOX ACADÉMICO INSTAPAGO]
const ORDER_ID = process.env.ORDER_ID || 'ord_vz_87878893';
const IDEMPOTENCY_KEY = process.env.IDEMPOTENCY_KEY || crypto.randomUUID();

// 3. Payload exacto del Webhook (formato openapi.yaml)
const payloadObj = {
  event_type: 'payment.captured',
  order_id: ORDER_ID,
  payment_reference: '0094828888',
  amount_bs: 450.0,
  timestamp: new Date().toISOString(),
  iso8583_settlement: {
    mti: '0210',
    de11_stan: '482910',
    de37_rrn: '631200482910',
    de39_response_code: '00',
  },
};

const payload = JSON.stringify(payloadObj);

// 4. Calcular la firma HMAC-SHA256 con el payload exacto
// [SIMULADO - SANDBOX ACADÉMICO INSTAPAGO]
// Simulador propio que emula el contrato de mediación sin utilizar endpoints privados de la API real de InstaPago.
const signature = crypto.createHmac('sha256', secret).update(payload).digest('hex');

console.log('--- Enviando Webhook de Captura ([SIMULADO - SANDBOX ACADÉMICO INSTAPAGO]) ---');
console.log('Secreto empleado: [REDACTED]');
console.log('Firma calculada (prefix):', `${signature.slice(0, 12)}...`);

const req = http.request(
  {
    hostname: 'localhost',
    port: Number(process.env.PORT) || 8000,
    path: '/api/v1/webhooks/pago-movil',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Signature': signature,
      'Idempotency-Key': IDEMPOTENCY_KEY,
      'Content-Length': Buffer.byteLength(payload),
    },
  },
  (res) => {
    let body = '';
    res.on('data', (chunk) => {
      body += chunk;
    });
    res.on('end', () => {
      console.log('\nSTATUS HTTP:', res.statusCode);
      try {
        console.log('RESPUESTA:', JSON.parse(body));
      } catch {
        console.log('RESPUESTA RAW:', body);
      }
    });
  }
);

req.on('error', (err) => console.error('Error de red:', err.message));
req.write(payload);
req.end();
