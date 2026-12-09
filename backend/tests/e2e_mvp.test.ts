import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { DatabaseSync } from 'node:sqlite';
import { createDatabaseConnection } from '../src/db/connection.js';
import { runSeed } from '../src/db/seed.js';
import { createContainer } from '../src/container.js';
import { createApp } from '../src/app.js';
import { SimulatedClock } from '../src/services/clock.js';
import { AppConfig } from '../src/config/env.js';

/**
 * Validación Automatizada E2E del MVP de VelozTix (Equipo 3 — Sesión 3)
 * Cumplimiento: SUDEBAN 641.10 y 001-21 · PCI-DSS v4.0 (Alcance Delegador)
 * Proveedor Simulado: [SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]
 */
describe('VelozTix MVP — Validación E2E Completa (Sesión 3)', () => {
  let db: DatabaseSync;
  let clock: SimulatedClock;
  let testConfig: AppConfig;
  let container: ReturnType<typeof createContainer>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = createDatabaseConnection(':memory:');
    clock = new SimulatedClock(Date.parse('2026-11-28T00:00:00Z'));

    testConfig = {
      port: 8000,
      nodeEnv: 'test',
      bcvExchangeRate: 55.0,
      privacySalt: 'vt_e2e_salt_equipo3_2026',
      vaultMasterKey: Buffer.from(
        '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        'hex'
      ),
      jwtHmacSecret: 'vt_e2e_jwt_hmac_secret_2026',
      webhookSecret: 'vt_e2e_webhook_secret_instapago_2026',
      dbPath: ':memory:',
      apiKey: 'test_api_key_ucab_2026',
      bearerToken: 'test_bearer_token_ucab_2026',
    };

    container = createContainer(db, testConfig, clock, {
      startAutoSweep: false,
    });
    runSeed(db, container.redis);
    app = createApp(container);
  });

  it('Ejecuta el ciclo E2E completo: Bot 403 -> Compra Humana 201 (TTL 300s) -> Captura InstaPago -> Reverso TTL -> Conciliación 3 Vías -> Analítica Real IA', async () => {
    const eventId = 'evt-cyberfest-26';
    const initialStock = container.redis.getStock(eventId);
    assert.ok(initialStock, 'El evento debe tener inventario inicializado');
    const initialAvailable = initialStock.availableStock;

    // Registrar una visita orgánica inicial al evento
    const viewRes = await request(app)
      .post('/api/v1/analytics/event-view')
      .send({ event_id: eventId });
    assert.strictEqual(viewRes.status, 200);

    // =========================================================================
    // PASO 1: Intento de Bot / Scalper -> HTTP 403 REJECT_BOT (< 80 ms)
    // Stock intacto + incremento inmediato en /api/v1/analytics/merchant-insights
    // =========================================================================
    const botStart = performance.now();
    const botRes = await request(app)
      .post('/api/v1/orders/authorize')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .set('Idempotency-Key', 'e2e_idemp_bot_001')
      .send({
        event_id: eventId,
        items: [{ ticket_tier_id: 'general', quantity: 4, unit_price_bs: 360.0 }],
        buyer_pii: {
          national_id: 'V-19000111',
          phone_number: '+584129990000',
          email: 'scalper.bot@invalid-demo.com',
        },
        telemetry: {
          dwell_time: 1200,
          scroll_depth: 5,
          checkout_fill_time_ms: 340, // < 800 ms (Bot)
          keystroke_dynamics: {
            avg_flight_time_ms: 8,
            cursor_linearity_index: 0.96,
          },
          copy_paste_flag: true,
          tab_switch_count: 0,
          device_fingerprint: 'dfp_e2e_bot_01',
        },
      });
    const botDurationMs = performance.now() - botStart;

    assert.strictEqual(botRes.status, 403);
    assert.strictEqual(botRes.body.verdict, 'REJECT_BOT');
    assert.ok(
      botDurationMs < 250,
      `Respuesta HTTP anti-bot demasiado lenta: ${botDurationMs}ms`
    );

    // Verificar inventario 100% intacto tras rechazo de bot
    const stockAfterBot = container.redis.getStock(eventId);
    assert.strictEqual(stockAfterBot?.availableStock, initialAvailable);
    assert.strictEqual(stockAfterBot?.reservedStock, 0);

    // Verificar que /api/v1/analytics/merchant-insights ya refleja el bloqueo +1
    const insightsAfterBot = await request(app).get(
      '/api/v1/analytics/merchant-insights'
    );
    assert.strictEqual(insightsAfterBot.status, 200);
    assert.strictEqual(insightsAfterBot.body.total_sessions_evaluated, 1);
    assert.strictEqual(
      insightsAfterBot.body.anti_bot_protection.rejected_bot_attempts,
      1
    );
    assert.strictEqual(
      insightsAfterBot.body.anti_bot_protection.protected_tickets_count,
      4
    );
    assert.strictEqual(
      insightsAfterBot.body.profile_distribution.by_label['Bot / Scalper'],
      1
    );
    assert.ok(insightsAfterBot.body.ai_latency_ms.p95_ms < 80);

    // =========================================================================
    // PASO 2: Compra Humana Legítima -> HTTP 201 AUTHORIZED (TTL 300s + profile_tag)
    // =========================================================================
    const humanBuyerPii = {
      national_id: 'V-28445892',
      phone_number: '+584145524821',
      email: 'maria.gomez@ucab.edu.ve',
    };

    const humanAuthRes = await request(app)
      .post('/api/v1/orders/authorize')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .set('Idempotency-Key', 'e2e_idemp_human_001')
      .send({
        event_id: eventId,
        items: [{ ticket_tier_id: 'general', quantity: 2, unit_price_bs: 360.0 }],
        buyer_pii: humanBuyerPii,
        telemetry: {
          dwell_time: 18500,
          scroll_depth: 82,
          checkout_fill_time_ms: 8600,
          keystroke_dynamics: {
            avg_flight_time_ms: 118,
            cursor_linearity_index: 0.28,
          },
          copy_paste_flag: false,
          tab_switch_count: 0,
          device_fingerprint: 'dfp_e2e_human_decidido',
        },
      });

    assert.strictEqual(humanAuthRes.status, 201);
    assert.strictEqual(humanAuthRes.body.status, 'AUTHORIZED');
    assert.strictEqual(humanAuthRes.body.amount_bs, 720.0);
    assert.strictEqual(humanAuthRes.body.ai_evaluation.verdict, 'APPROVE');
    assert.strictEqual(humanAuthRes.body.ai_evaluation.profile_tag, 'FAN_DECIDIDO');
    assert.strictEqual(humanAuthRes.body.qr_dynamic_payload.ttl_seconds, 300);
    assert.ok(humanAuthRes.body.qr_dynamic_payload.hmac_signature);

    const paidOrderId: string = humanAuthRes.body.order_id;
    const stockAfterAuth = container.redis.getStock(eventId);
    assert.strictEqual(stockAfterAuth?.availableStock, initialAvailable - 2);
    assert.strictEqual(stockAfterAuth?.reservedStock, 2);

    // =========================================================================
    // PASO 3: Confirmación vía Webhook Firmado [SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]
    // -> HTTP 200 captured + Emisión de Boleto QR JWT con Cero PII
    // =========================================================================
    const sandboxCaptureRes = await request(app)
      .post('/api/v1/sandbox/trigger-webhook')
      .set('Idempotency-Key', 'e2e_idemp_capture_001')
      .send({
        order_id: paidOrderId,
        event_type: 'payment.captured',
      });

    assert.strictEqual(sandboxCaptureRes.status, 200);
    assert.strictEqual(
      sandboxCaptureRes.headers['x-sandbox-provider'],
      '[SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]'
    );
    assert.strictEqual(sandboxCaptureRes.body.status, 'captured');
    assert.strictEqual(sandboxCaptureRes.body.order_id, paidOrderId);
    assert.ok(sandboxCaptureRes.body.ticket_id);

    // Consultar estatus de la orden y decodificar JWT del QR para certificar CERO PII
    const statusRes = await request(app)
      .get(`/api/v1/orders/${paidOrderId}/status`)
      .set('X-VelozTix-API-Key', testConfig.apiKey);

    assert.strictEqual(statusRes.status, 200);
    assert.strictEqual(statusRes.body.status, 'SETTLED');
    assert.ok(
      typeof statusRes.body.ticket_qr === 'string' &&
        statusRes.body.ticket_qr.split('.').length === 3,
      'Debe emitir un boleto QR firmado en formato JWT de 3 segmentos'
    );

    const jwtPayloadBase64 = statusRes.body.ticket_qr.split('.')[1];
    const jwtPayloadDecoded = Buffer.from(jwtPayloadBase64, 'base64url').toString(
      'utf8'
    );
    assert.ok(!jwtPayloadDecoded.includes(humanBuyerPii.national_id));
    assert.ok(!jwtPayloadDecoded.includes(humanBuyerPii.phone_number));
    assert.ok(!jwtPayloadDecoded.includes(humanBuyerPii.email));
    const parsedTicketPayload = JSON.parse(jwtPayloadDecoded);
    assert.ok(parsedTicketPayload.ticket_id);
    assert.strictEqual(parsedTicketPayload.event_id, eventId);
    assert.ok(parsedTicketPayload.nonce);

    // =========================================================================
    // PASO 4: Segunda Orden (Comprador Indeciso) -> Reverso por Expiración TTL 300s
    // -> REVERSED + Liberación Atómica de Stock
    // =========================================================================
    const secondAuthRes = await request(app)
      .post('/api/v1/orders/authorize')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .set('Idempotency-Key', 'e2e_idemp_human_indeciso_002')
      .send({
        event_id: eventId,
        items: [{ ticket_tier_id: 'general', quantity: 3, unit_price_bs: 360.0 }],
        buyer_pii: {
          national_id: 'V-27331100',
          phone_number: '+584241112233',
          email: 'indeciso@ucab.edu.ve',
        },
        telemetry: {
          dwell_time: 42000, // > 35s + cambios de pestaña -> Comprador Indeciso
          scroll_depth: 94,
          checkout_fill_time_ms: 14500,
          keystroke_dynamics: {
            avg_flight_time_ms: 165,
            cursor_linearity_index: 0.31,
          },
          copy_paste_flag: false,
          tab_switch_count: 3,
          device_fingerprint: 'dfp_e2e_human_indeciso',
        },
      });

    assert.strictEqual(secondAuthRes.status, 201);
    assert.strictEqual(
      secondAuthRes.body.ai_evaluation.profile_tag,
      'COMPRADOR_INDECISO'
    );
    const expiredOrderId: string = secondAuthRes.body.order_id;

    // Verificar bloqueo temporal de los 3 cupos adicionales
    const stockWhileReserved = container.redis.getStock(eventId);
    assert.strictEqual(stockWhileReserved?.availableStock, initialAvailable - 5);
    assert.strictEqual(stockWhileReserved?.reservedStock, 3);
    assert.strictEqual(stockWhileReserved?.soldStock, 2);

    // Avanzar reloj 301 segundos (> 300s Nivel 1 Payment TTL) para disparar expiración y reverso automático
    // El cupo permanece apartado en Nivel 2 (Soft-Lock 1200s) hasta completar los 20 min
    clock.advanceSeconds(301);

    const expiredStatusRes = await request(app)
      .get(`/api/v1/orders/${expiredOrderId}/status`)
      .set('X-VelozTix-API-Key', testConfig.apiKey);

    assert.strictEqual(expiredStatusRes.status, 200);
    assert.strictEqual(expiredStatusRes.body.status, 'REVERSED');
    assert.ok(expiredStatusRes.body.inventory_hold_ttl_seconds > 0);

    // Avanzar 900s adicionales (> 1200s Nivel 2 Soft-Lock TTL) y verificar vía GET /api/v1/events la restitución
    clock.advanceSeconds(900);
    const eventsRes = await request(app).get('/api/v1/events');
    assert.strictEqual(eventsRes.status, 200);
    const cyberEvent = eventsRes.body.find((e: any) => e.event_id === eventId);
    assert.ok(cyberEvent);
    assert.strictEqual(cyberEvent.available_stock, initialAvailable - 2);
    assert.strictEqual(cyberEvent.reserved_stock, 0);
    assert.strictEqual(cyberEvent.sold_stock, 2);

    // =========================================================================
    // PASO 5: Conciliación Comercial de 3 Vías (POST /api/v1/settlements/reconcile)
    // -> RECONCILED con cálculo 4.5% + $0.20
    // =========================================================================
    const reconcileRes = await request(app)
      .post('/api/v1/settlements/reconcile')
      .send({ merchant_id: 'MRC_UCAB_00129' });

    assert.strictEqual(reconcileRes.status, 200);
    assert.strictEqual(reconcileRes.body.total_orders_matched, 1);
    assert.ok(reconcileRes.body.details.matched_order_ids.includes(paidOrderId));
    assert.strictEqual(reconcileRes.body.total_gross_bs, 720.0);
    // 4.5% de 720 Bs = 32.40 Bs + ($0.20 * 55 Bs/USD = 11.00 Bs) = 43.40 Bs
    assert.strictEqual(reconcileRes.body.total_commission_bs, 43.4);
    assert.strictEqual(reconcileRes.body.total_net_bs, 676.6);

    const reconciledStatusRes = await request(app)
      .get(`/api/v1/orders/${paidOrderId}/status`)
      .set('X-VelozTix-API-Key', testConfig.apiKey);
    assert.strictEqual(reconciledStatusRes.body.status, 'RECONCILED');

    // =========================================================================
    // PASO 6: Verificación Final de GET /api/v1/analytics/merchant-insights
    // =========================================================================
    const finalInsightsRes = await request(app).get(
      '/api/v1/analytics/merchant-insights'
    );
    assert.strictEqual(finalInsightsRes.status, 200);

    const insights = finalInsightsRes.body;
    assert.strictEqual(insights.data_source, 'live_sqlite_ai_engine');
    assert.strictEqual(insights.total_sessions_evaluated, 3);
    assert.strictEqual(insights.settled_orders_count, 1);
    assert.strictEqual(insights.total_tickets_sold, 2);
    assert.strictEqual(insights.conversion_rate_pct, 33.3);

    // Distribución real por profile_tag
    assert.strictEqual(insights.profile_distribution.direct_fans_count, 1);
    assert.strictEqual(insights.profile_distribution.direct_fans_pct, 50);
    assert.strictEqual(insights.profile_distribution.indecisive_buyers_count, 1);
    assert.strictEqual(insights.profile_distribution.indecisive_buyers_pct, 50);
    assert.strictEqual(
      insights.profile_distribution.by_label['Comprador Humano Decidido'],
      1
    );
    assert.strictEqual(
      insights.profile_distribution.by_label['Comprador Indeciso'],
      1
    );
    assert.strictEqual(
      insights.profile_distribution.by_label['Bot / Scalper'],
      1
    );

    // Contadores anti-bot y SLA de latencia IA (< 80 ms)
    assert.strictEqual(insights.anti_bot_protection.rejected_bot_attempts, 1);
    assert.strictEqual(insights.anti_bot_protection.protected_tickets_count, 4);
    assert.ok(insights.ai_latency_ms.avg_ms < 80);
    assert.ok(insights.ai_latency_ms.p95_ms < 80);
    assert.strictEqual(insights.ai_latency_ms.sla_compliant, true);

    // Garantía Zero PII en la respuesta de analítica
    const serializedInsights = JSON.stringify(insights);
    assert.ok(!serializedInsights.includes('V-28445892'));
    assert.ok(!serializedInsights.includes('+584145524821'));
    assert.ok(!serializedInsights.includes('maria.gomez@ucab.edu.ve'));
    assert.ok(!serializedInsights.includes('V-19000111'));
  });

  it('Valida controles AppSec / DevSecOps (OWASP API4 & API8): Cabeceras HTTP, Rate Limiting 429 y Error Handler sin stack traces', async () => {
    // 1. Verificar Cabeceras de Seguridad HTTP en /api/v1/* y ausencia de X-Powered-By
    const res = await request(app).get('/api/v1/events');
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers['x-powered-by'], undefined);
    assert.strictEqual(res.headers['x-content-type-options'], 'nosniff');
    assert.strictEqual(res.headers['x-frame-options'], 'DENY');
    assert.strictEqual(
      res.headers['strict-transport-security'],
      'max-age=63072000; includeSubDomains; preload'
    );
    assert.strictEqual(
      res.headers['referrer-policy'],
      'no-referrer'
    );
    assert.ok(String(res.headers['cache-control'] || '').includes('no-store'));
    assert.ok(res.headers['x-correlation-id']);

    // 2. Verificar Rate Limiting por IP (HTTP 429 Too Many Requests) en endpoints sensibles
    const rateLimitedApp = createApp(container, {
      rateLimitOverride: {
        disabled: false,
        windowMs: 60_000,
        ordersMax: 2,
        webhooksMax: 2,
      },
    });

    for (let i = 0; i < 2; i += 1) {
      const okAttempt = await request(rateLimitedApp)
        .post('/api/v1/webhooks/pago-movil')
        .send({});
      assert.strictEqual(okAttempt.status, 401); // Rechazo de firma, aún dentro del límite
    }

    const throttledWebhook = await request(rateLimitedApp)
      .post('/api/v1/webhooks/pago-movil')
      .send({});
    assert.strictEqual(throttledWebhook.status, 429);
    assert.strictEqual(throttledWebhook.body.error, 'RATE_LIMIT_EXCEEDED');
    assert.ok(throttledWebhook.body.correlation_id);

    for (let i = 0; i < 2; i += 1) {
      const okOrderAttempt = await request(rateLimitedApp)
        .post('/api/v1/orders/authorize')
        .set('X-VelozTix-API-Key', testConfig.apiKey)
        .set('Idempotency-Key', `rl_test_${i}`)
        .send({});
      assert.strictEqual(okOrderAttempt.status, 400);
    }

    const throttledOrder = await request(rateLimitedApp)
      .post('/api/v1/orders/authorize')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .set('Idempotency-Key', 'rl_test_3')
      .send({});
    assert.strictEqual(throttledOrder.status, 429);
    assert.strictEqual(throttledOrder.body.error, 'RATE_LIMIT_EXCEEDED');

    // 3. Verificar Global Error Handler sin stack traces ni detalles SQL/rutas internas
    const originalFindAll = container.eventRepo.findAll.bind(container.eventRepo);
    container.eventRepo.findAll = () => {
      throw new Error(
        'SQLITE_ERROR: SELECT * FROM EVENTS at C:\\secret\\path\\event.repository.ts:42'
      );
    };

    try {
      const errRes = await request(app).get('/api/v1/events');
      assert.strictEqual(errRes.status, 500);
      assert.strictEqual(errRes.body.error, 'INTERNAL_ERROR');
      assert.strictEqual(
        errRes.body.message,
        'No se pudo procesar la solicitud'
      );
      assert.ok(errRes.body.correlation_id);
      assert.strictEqual(errRes.body.stack, undefined);
      assert.strictEqual(errRes.body.details, undefined);
      const rawBodyStr = JSON.stringify(errRes.body);
      assert.ok(!rawBodyStr.includes('SQLITE_ERROR'));
      assert.ok(!rawBodyStr.includes('SELECT * FROM'));
      assert.ok(!rawBodyStr.includes('event.repository.ts'));
    } finally {
      container.eventRepo.findAll = originalFindAll;
    }
  });
});
