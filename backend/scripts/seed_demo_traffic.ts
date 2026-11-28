/**
 * Author's anti-vibecoding note:
 * Script exclusivamente de demostración sandbox contra el servidor HTTP vivo (http://localhost:8000).
 * No altera `src/db/seed.ts` ni se importa desde rutas de producción ni desde la suite de pruebas.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });
dotenv.config();

const BASE_URL = (
  process.env.DEMO_API_BASE_URL || 'http://localhost:8000/api/v1'
).replace(/\/+$/, '');
const apiKey = process.env.API_KEY?.trim();
if (!apiKey) {
  throw new Error(
    '[DemoTraffic] Missing required API_KEY. Define API_KEY in backend/.env or environment variables before running demo:traffic.'
  );
}
const API_KEY: string = apiKey;

// Llave efímera de firma cliente en memoria para simular cabeceras AppSec del Front-End
const ephemeralClientHmacKey = crypto.randomBytes(24).toString('hex');

interface EventApiRecord {
  event_id: string;
  event_name: string;
  ticket_price_bs: number;
  available_stock: number;
  status: string;
}

interface BcvRateApiResponse {
  currency_pair: string;
  rate_bs: number;
  source: string;
}

function buildSignedHeaders(payload: unknown): Record<string, string> {
  const timestamp = String(Date.now());
  const nonce = crypto.randomBytes(12).toString('hex');
  const idempotencyKey = crypto.randomUUID();
  const serialized = JSON.stringify(payload ?? {});
  const signature = crypto
    .createHmac('sha256', ephemeralClientHmacKey)
    .update(`${timestamp}.${nonce}.${serialized}`)
    .digest('hex');

  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'X-VelozTix-API-Key': API_KEY,
    'X-Request-Timestamp': timestamp,
    'X-Nonce': nonce,
    'X-Client-Signature': signature,
    'Idempotency-Key': idempotencyKey,
  };
}

function randomBetween(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function randomInt(min: number, max: number): number {
  return Math.floor(randomBetween(min, max + 1));
}

async function main(): Promise<void> {
  console.log('================================================================');
  console.log('  VELOZTIX — GENERADOR DE TRÁFICO DEMO SANDBOX');
  console.log(`  Target API: ${BASE_URL}`);
  console.log('================================================================');

  // 1. Obtener tasa BCV vigente
  let rateBs = 55.0;
  let rateSource = 'FALLBACK_ENV';
  try {
    const rateRes = await fetch(`${BASE_URL}/exchange-rate/bcv`);
    if (!rateRes.ok) {
      throw new Error(`HTTP ${rateRes.status}`);
    }
    const rateData = (await rateRes.json()) as BcvRateApiResponse;
    rateBs = Math.round(Number(rateData.rate_bs) * 100) / 100;
    rateSource = rateData.source || 'BCV_API_LIVE';
  } catch (err) {
    console.error(
      `[DemoTraffic] No se pudo conectar a ${BASE_URL}. Asegúrate de tener el backend encendido (npm run dev:all o npm run dev:backend).`
    );
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }

  // 2. Obtener eventos reales sembrados
  const eventsRes = await fetch(`${BASE_URL}/events`);
  if (!eventsRes.ok) {
    throw new Error(`Error consultando GET /events: HTTP ${eventsRes.status}`);
  }
  const allEvents = (await eventsRes.json()) as EventApiRecord[];
  const targetEventIds = [
    'evt-cyberfest-26',
    'evt-sunset-vinyl',
    'evt-standup-chacao',
    'evt-neon-rave',
  ];
  const catalogEvents = allEvents.filter(
    (ev) => targetEventIds.includes(ev.event_id) && ev.status === 'ACTIVE'
  );

  if (catalogEvents.length === 0) {
    throw new Error('No se encontraron eventos activos en el catálogo del backend.');
  }

  console.log(
    `[1] Tasa BCV vigente: Bs. ${rateBs.toFixed(2)} / USD (${rateSource})`
  );
  console.log(
    `[2] Eventos objetivo detectados: ${catalogEvents.map((e) => e.event_id).join(', ')}`
  );

  // 3. Simular 20 compras legítimas (13 Fans Directos + 7 Compradores Indecisos), 5 por evento
  let authorizedCount = 0;
  let settledCount = 0;
  let totalTicketsSold = 0;
  let fanCount = 0;
  let indecisiveCount = 0;

  for (let i = 0; i < 20; i += 1) {
    const ev = catalogEvents[i % catalogEvents.length];
    const quantity = (i % 4) + 1;
    const isIndecisive = i % 3 === 1; // 7 indecisos, 13 fans directos

    const basePriceUsd = Number((ev.ticket_price_bs / 45.0).toFixed(2));
    const unitPriceBs = Math.round(basePriceUsd * rateBs * 100) / 100;

    const telemetry = isIndecisive
      ? {
          dwell_time: randomInt(40_000, 75_000),
          scroll_depth: Number(randomBetween(72, 98).toFixed(1)),
          checkout_fill_time_ms: randomInt(9_000, 18_000),
          keystroke_dynamics: {
            avg_flight_time_ms: Number(randomBetween(155, 260).toFixed(1)),
            cursor_linearity_index: Number(randomBetween(0.15, 0.42).toFixed(4)),
          },
          copy_paste_flag: false,
          tab_switch_count: randomInt(2, 4),
          device_fingerprint: `dfp_demo_indecisive_${i + 1}_${crypto.randomBytes(2).toString('hex')}`,
        }
      : {
          dwell_time: randomInt(8_000, 20_000),
          scroll_depth: Number(randomBetween(35, 80).toFixed(1)),
          checkout_fill_time_ms: randomInt(3_000, 7_500),
          keystroke_dynamics: {
            avg_flight_time_ms: Number(randomBetween(95, 170).toFixed(1)),
            cursor_linearity_index: Number(randomBetween(0.12, 0.38).toFixed(4)),
          },
          copy_paste_flag: false,
          tab_switch_count: 0,
          device_fingerprint: `dfp_demo_fan_${i + 1}_${crypto.randomBytes(2).toString('hex')}`,
        };

    const syntheticSuffix = String(1000 + i).padStart(4, '0');
    const authorizePayload = {
      event_id: ev.event_id,
      items: [
        {
          ticket_tier_id: 'general',
          quantity,
          unit_price_bs: unitPriceBs,
        },
      ],
      buyer_pii: {
        national_id: `V-9000${syntheticSuffix}`,
        phone_number: `+58414000${syntheticSuffix}`,
        email: `demo.asistente.${i + 1}@example.test`,
      },
      telemetry,
    };

    const authRes = await fetch(`${BASE_URL}/orders/authorize`, {
      method: 'POST',
      headers: buildSignedHeaders(authorizePayload),
      body: JSON.stringify(authorizePayload),
    });

    if (authRes.status !== 201) {
      const errBody = await authRes.text();
      console.warn(
        `[Warn] Orden #${i + 1} (${ev.event_id}) devolvió HTTP ${authRes.status}: ${errBody}`
      );
      continue;
    }

    const authData = (await authRes.json()) as {
      order_id: string;
      ai_evaluation?: { profile_tag?: string; verdict?: string };
    };
    authorizedCount += 1;
    if (authData.ai_evaluation?.profile_tag === 'COMPRADOR_INDECISO') {
      indecisiveCount += 1;
    } else {
      fanCount += 1;
    }

    // Confirmar pago mediante webhook sandbox firmado del lado del servidor
    const webhookPayload = {
      order_id: authData.order_id,
      event_type: 'payment.captured',
    };
    const whRes = await fetch(`${BASE_URL}/sandbox/trigger-webhook`, {
      method: 'POST',
      headers: buildSignedHeaders(webhookPayload),
      body: JSON.stringify(webhookPayload),
    });

    if (whRes.ok) {
      settledCount += 1;
      totalTicketsSold += quantity;
    } else {
      console.warn(
        `[Warn] Webhook sandbox para ${authData.order_id} devolvió HTTP ${whRes.status}`
      );
    }
  }

  // 4. Simular 3 intentos automatizados de Bot / Scalper -> deben ser bloqueados (403 REJECT_BOT)
  let botsBlocked = 0;
  for (let b = 0; b < 3; b += 1) {
    const ev = catalogEvents[b % catalogEvents.length];
    const basePriceUsd = Number((ev.ticket_price_bs / 45.0).toFixed(2));
    const unitPriceBs = Math.round(basePriceUsd * rateBs * 100) / 100;

    const botPayload = {
      event_id: ev.event_id,
      items: [
        {
          ticket_tier_id: 'general',
          quantity: 4,
          unit_price_bs: unitPriceBs,
        },
      ],
      buyer_pii: {
        national_id: `V-9999000${b + 1}`,
        phone_number: `+58412999000${b + 1}`,
        email: `bot.scalper.${b + 1}@example.test`,
      },
      telemetry: {
        dwell_time: 500,
        scroll_depth: 5,
        checkout_fill_time_ms: 140,
        keystroke_dynamics: {
          avg_flight_time_ms: 10,
          cursor_linearity_index: 0.97,
        },
        copy_paste_flag: true,
        tab_switch_count: 0,
        device_fingerprint: 'dfp_demo_bot_scalper',
      },
    };

    const botRes = await fetch(`${BASE_URL}/orders/authorize`, {
      method: 'POST',
      headers: buildSignedHeaders(botPayload),
      body: JSON.stringify(botPayload),
    });

    if (botRes.status === 403) {
      const botData = (await botRes.json()) as { verdict?: string };
      if (botData.verdict === 'REJECT_BOT') {
        botsBlocked += 1;
      }
    }
  }

  // 5. Consultar snapshot final de telemetría
  const analyticsRes = await fetch(`${BASE_URL}/analytics/telemetry`);
  const analyticsSnapshot = analyticsRes.ok ? await analyticsRes.json() : null;

  console.log('----------------------------------------------------------------');
  console.log(`  Órdenes autorizadas   : ${authorizedCount} / 20`);
  console.log(`  Órdenes liquidadas    : ${settledCount} (SETTLED)`);
  console.log(`  Entradas vendidas     : ${totalTicketsSold}`);
  console.log(`  Perfiles clasificados : ${fanCount} FAN_DECIDIDO · ${indecisiveCount} COMPRADOR_INDECISO`);
  console.log(`  Bots bloqueados (403) : ${botsBlocked} / 3`);
  if (analyticsSnapshot) {
    console.log('  Analítica SQLite en vivo:', JSON.stringify(analyticsSnapshot));
  }
  console.log('================================================================');
}

main().catch((err) => {
  console.error('[DemoTraffic] Error fatal:', err);
  process.exit(1);
});
