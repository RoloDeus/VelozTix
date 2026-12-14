import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { DatabaseSync } from 'node:sqlite';
import { createDatabaseConnection } from '../src/db/connection.js';
import { runSeed } from '../src/db/seed.js';
import { createContainer } from '../src/container.js';
import { createApp } from '../src/app.js';
import { SimulatedClock } from '../src/services/clock.js';
import { AppConfig } from '../src/config/env.js';
import {
  InstaWebAdapterService,
  INSTAWEB_SANDBOX_LABEL,
} from '../src/services/instaweb-adapter.service.js';
import { sanitizeCsvCell } from '../src/routes/admin.routes.js';

describe('VelozTix Sesión 4 (Entrega 4) — Cumplimiento RBAC Admin, RegTech, InstaWeb y Flujo E2E', () => {
  let db: DatabaseSync;
  let clock: SimulatedClock;
  let adminToken: string;
  let testConfig: AppConfig;
  let container: ReturnType<typeof createContainer>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = createDatabaseConnection(':memory:');
    clock = new SimulatedClock(Date.parse('2026-12-09T18:00:00Z'));
    adminToken = crypto.randomBytes(24).toString('hex');

    testConfig = {
      port: 8000,
      nodeEnv: 'test',
      bcvExchangeRate: 55.0,
      privacySalt: crypto.randomBytes(12).toString('hex'),
      vaultMasterKey: crypto.randomBytes(32),
      jwtHmacSecret: crypto.randomBytes(24).toString('hex'),
      webhookSecret: crypto.randomBytes(24).toString('hex'),
      dbPath: ':memory:',
      apiKey: crypto.randomBytes(16).toString('hex'),
      bearerToken: crypto.randomBytes(16).toString('hex'),
      adminInternalToken: adminToken,
      aiInternalToken: crypto.randomBytes(16).toString('hex'),
      corsOrigins: ['http://localhost:5173', 'http://localhost:5174'],
    };

    container = createContainer(db, testConfig, clock, {
      startAutoSweep: false,
    });
    runSeed(db, container.redis);
    app = createApp(container);
  });

  // ==========================================================================
  // 1. RBAC y Fail-Closed + CORS Estricto en /api/v1/admin/*
  // ==========================================================================
  it('S4-01: RBAC fail-closed en /api/v1/admin/* (401 sin/con token inválido, 403 rol AUDITOR, 200 desde :5174 y CORS estricto)', async () => {
    // a) Sin X-Admin-Token -> 401 con correlation_id
    const noTokenRes = await request(app).get('/api/v1/admin/audit-ledger');
    assert.strictEqual(noTokenRes.status, 401);
    assert.strictEqual(noTokenRes.body.error_code, 'ADMIN_UNAUTHORIZED');
    assert.ok(noTokenRes.body.correlation_id);

    // b) X-Admin-Token inválido de distinta longitud y de igual longitud (timingSafeEqual) -> 401 con correlation_id
    const badTokenRes = await request(app)
      .get('/api/v1/admin/ai-governance')
      .set('X-Admin-Token', 'malformed-token-!@#');
    assert.strictEqual(badTokenRes.status, 401);
    assert.strictEqual(badTokenRes.body.error_code, 'ADMIN_UNAUTHORIZED');
    assert.ok(badTokenRes.body.correlation_id);

    const sameLengthWrongToken =
      adminToken.slice(0, -1) + (adminToken.endsWith('a') ? 'b' : 'a');
    const sameLenRes = await request(app)
      .get('/api/v1/admin/overview')
      .set('X-Admin-Token', sameLengthWrongToken);
    assert.strictEqual(sameLenRes.status, 401);
    assert.strictEqual(sameLenRes.body.error_code, 'ADMIN_UNAUTHORIZED');
    assert.ok(sameLenRes.body.correlation_id);

    // b2) Fail-closed: instancia sin adminInternalToken configurado debe rechazar siempre con 401
    const unconfiguredContainer = createContainer(
      db,
      { ...testConfig, adminInternalToken: '' },
      clock,
      { startAutoSweep: false }
    );
    const unconfiguredApp = createApp(unconfiguredContainer);
    const failClosedRes = await request(unconfiguredApp)
      .get('/api/v1/admin/overview')
      .set('X-Admin-Token', adminToken);
    assert.strictEqual(failClosedRes.status, 401);
    assert.strictEqual(failClosedRes.body.error_code, 'ADMIN_UNAUTHORIZED');
    assert.ok(failClosedRes.body.correlation_id);

    // c) Rol no autorizado (AUDITOR) en operación privilegiada HITL -> 403 Forbidden
    const forbiddenRes = await request(app)
      .post('/api/v1/admin/hitl/review')
      .set('X-Admin-Token', adminToken)
      .set('X-Admin-Role', 'AUDITOR')
      .send({
        session_id: 'ses_any_session',
        decision: 'CONFIRMED_BOT',
      });
    assert.strictEqual(forbiddenRes.status, 403);
    assert.strictEqual(forbiddenRes.body.error_code, 'ADMIN_FORBIDDEN');

    // d) Petición autenticada válida desde origen permitido (http://localhost:5174) -> 200 OK sin PII
    const allowedOrigin = 'http://localhost:5174';
    const [ledgerRes, aiGovRes, hitlRes] = await Promise.all([
      request(app)
        .get('/api/v1/admin/audit-ledger')
        .set('Origin', allowedOrigin)
        .set('X-Admin-Token', adminToken),
      request(app)
        .get('/api/v1/admin/ai-governance')
        .set('Origin', allowedOrigin)
        .set('X-Admin-Token', adminToken),
      request(app)
        .get('/api/v1/admin/hitl/rejections')
        .set('Origin', allowedOrigin)
        .set('X-Admin-Token', adminToken),
    ]);

    assert.strictEqual(ledgerRes.status, 200);
    assert.strictEqual(ledgerRes.headers['access-control-allow-origin'], allowedOrigin);
    assert.strictEqual(ledgerRes.body.pii_exposed, false);

    assert.strictEqual(aiGovRes.status, 200);
    assert.strictEqual(aiGovRes.headers['access-control-allow-origin'], allowedOrigin);
    assert.ok(aiGovRes.body.circuit_breaker);

    assert.strictEqual(hitlRes.status, 200);
    assert.strictEqual(hitlRes.headers['access-control-allow-origin'], allowedOrigin);
    assert.strictEqual(hitlRes.body.pii_exposed, false);

    // e) Política CORS estricta: origen no autorizado y portal comprador (:5173) NO reciben Access-Control-Allow-Origin en /api/v1/admin/*
    const evilOriginRes = await request(app)
      .get('/api/v1/admin/overview')
      .set('Origin', 'https://evil.example.com')
      .set('X-Admin-Token', adminToken);
    assert.strictEqual(evilOriginRes.headers['access-control-allow-origin'], undefined);

    const buyerPortalGetRes = await request(app)
      .get('/api/v1/admin/overview')
      .set('Origin', 'http://localhost:5173')
      .set('X-Admin-Token', adminToken);
    assert.strictEqual(buyerPortalGetRes.headers['access-control-allow-origin'], undefined);

    const buyerPortalPreflightRes = await request(app)
      .options('/api/v1/admin/overview')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Headers', 'X-Admin-Token');
    assert.strictEqual(
      buyerPortalPreflightRes.headers['access-control-allow-origin'],
      undefined
    );
  });

  // ==========================================================================
  // 2. Exportación RegTech (SUDEBAN 641.10 y 001-21) JSON + CSV + Zero PII
  // ==========================================================================
  it('S4-02: Exportación RegTech requiere autenticación admin, incluye marca InstaWeb/SUDEBAN, 0% PII y protege contra CSV Injection', async () => {
    // a) Acceso anónimo rechazado con 401
    const anonJson = await request(app).get('/api/v1/admin/regtech/report?format=json');
    const anonCsv = await request(app).get('/api/v1/admin/regtech/report?format=csv');
    assert.strictEqual(anonJson.status, 401);
    assert.strictEqual(anonCsv.status, 401);

    // Generar una orden legítima con PII conocido para validar 0% fuga en el reporte
    const plainDni = 'V-29444555';
    const plainPhone = '+584144445555';
    const plainEmail = 'regtech.privado@ucab.edu.ve';
    const plainName = 'Camila Andrea Mendoza';

    const authRes = await request(app)
      .post('/api/v1/orders/authorize')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .set('Idempotency-Key', 's4-regtech-order-1')
      .send({
        event_id: 'evt-cyberfest-26',
        items: [{ ticket_tier_id: 'general', quantity: 1, unit_price_bs: 360.0 }],
        buyer_pii: {
          full_name: plainName,
          national_id: plainDni,
          phone_number: plainPhone,
          email: plainEmail,
        },
        telemetry: {
          dwell_time: 24000,
          scroll_depth: 80,
          checkout_fill_time_ms: 8100,
          keystroke_dynamics: { avg_flight_time_ms: 112, cursor_linearity_index: 0.24 },
          copy_paste_flag: false,
          tab_switch_count: 0,
          device_fingerprint: 'dfp_s4_regtech',
        },
      });
    assert.strictEqual(authRes.status, 201);
    const createdOrderId = authRes.body.order_id as string;

    // b) Reporte JSON autenticado
    const jsonRes = await request(app)
      .get('/api/v1/admin/regtech/report?format=json')
      .set('X-Admin-Token', adminToken);
    assert.strictEqual(jsonRes.status, 200);
    assert.strictEqual(jsonRes.body.pii_exposed, false);
    assert.match(jsonRes.body.compliance_framework, /641\.10.*001-21/);
    assert.strictEqual(jsonRes.body.gateway_mode, INSTAWEB_SANDBOX_LABEL);
    assert.ok(jsonRes.headers['x-report-sha256']);
    assert.ok(
      jsonRes.body.audit_rows.some(
        (r: { order_id: string | null; customer_hash: string; event_type: string }) =>
          r.order_id === createdOrderId &&
          Boolean(r.customer_hash) &&
          r.event_type === 'AUTHORIZED'
      )
    );

    const jsonText = JSON.stringify(jsonRes.body);
    assert.strictEqual(jsonText.includes(plainDni), false);
    assert.strictEqual(jsonText.includes(plainPhone), false);
    assert.strictEqual(jsonText.includes(plainEmail), false);
    assert.strictEqual(jsonText.includes(plainName), false);

    // c) Reporte CSV autenticado + verificación SHA-256 + 0% PII
    const csvRes = await request(app)
      .get('/api/v1/admin/regtech/report?format=csv')
      .set('X-Admin-Token', adminToken);
    assert.strictEqual(csvRes.status, 200);
    assert.match(csvRes.headers['content-type'], /text\/csv/i);
    assert.strictEqual(csvRes.headers['x-gateway-mode'], INSTAWEB_SANDBOX_LABEL);
    const computedHash = crypto
      .createHash('sha256')
      .update(csvRes.text, 'utf8')
      .digest('hex');
    assert.strictEqual(csvRes.headers['x-report-sha256'], computedHash);
    assert.strictEqual(csvRes.text.includes(createdOrderId), true);
    assert.strictEqual(csvRes.text.includes(plainDni), false);
    assert.strictEqual(csvRes.text.includes(plainPhone), false);
    assert.strictEqual(csvRes.text.includes(plainEmail), false);
    assert.strictEqual(csvRes.text.includes(plainName), false);

    // d) Defensa en profundidad anti-CSV/Formula Injection y HTML markup
    assert.strictEqual(sanitizeCsvCell('=CMD|\' /C calc\'!A0').startsWith("'="), true);
    assert.strictEqual(sanitizeCsvCell('+SUM(1+1)').startsWith("'+"), true);
    assert.strictEqual(sanitizeCsvCell('-2+3').startsWith("'-"), true);
    assert.strictEqual(sanitizeCsvCell('@HYPERLINK("http://evil")').startsWith('"\'@'), true);
    assert.strictEqual(sanitizeCsvCell('<script>alert(1)</script>ok'), 'alert(1)ok');
  });

  // ==========================================================================
  // 3. Cobertura del Adaptador InstaWeb (InstaWebAdapterService)
  // ==========================================================================
  it('S4-03: InstaWebAdapterService expone contrato REST/JSON firmado HMAC-SHA256, encapsula ISO 8583 y etiqueta el sandbox', async () => {
    const adapter = new InstaWebAdapterService(container.cryptoService);

    // a) Registro de intención de cobro Pago Móvil vía interfaz REST/JSON
    const intent = await adapter.registerMobilePaymentIntent({
      orderId: 'ord_vz_instaweb_01',
      merchantId: 'MRC_UCAB_00129',
      merchantBankCode: '0102',
      merchantTaxIdMasked: 'J-5012****-7',
      merchantPhoneMasked: '0414-***-4589',
      amountBs: 360.0,
      ttlSeconds: 300,
    });

    assert.strictEqual(intent.provider, INSTAWEB_SANDBOX_LABEL);
    assert.match(intent.commercial_reference, /^IW-\d{12}$/);
    assert.strictEqual(intent.amount_bs, 360.0);
    assert.strictEqual(intent.ttl_seconds, 300);
    assert.strictEqual(intent.merchant_destination.bank_code, '0102');
    // Emulación ISO 8583 encapsulada dentro de bank_trace detrás de la frontera InstaWeb
    assert.strictEqual(intent.bank_trace.mti_request, '0100');
    assert.strictEqual(intent.bank_trace.mti_response, '0110');
    assert.strictEqual(intent.bank_trace.de39_response_code, '00');

    // b) Validación HMAC-SHA256 de notificaciones webhook
    const webhookBody = {
      event_type: 'payment.captured',
      order_id: 'ord_vz_instaweb_01',
      payment_reference: '0099887766',
      amount_bs: 360.0,
      iso8583_settlement: {
        mti: '0200',
        de37_rrn: intent.bank_trace.de37_rrn,
        de39_response_code: '00',
      },
      timestamp: clock.toISOString(),
    };
    const rawBody = Buffer.from(JSON.stringify(webhookBody), 'utf8');
    const validSig = container.cryptoService.generateWebhookSignature(rawBody);

    const okValidation = adapter.validateWebhookNotification({
      body: webhookBody,
      rawBody,
      signatureHeader: validSig,
    });
    assert.strictEqual(okValidation.valid, true);

    const badSigValidation = adapter.validateWebhookNotification({
      body: webhookBody,
      rawBody,
      signatureHeader: 'sha256=0000000000000000000000000000000000000000000000000000000000000000',
    });
    assert.strictEqual(badSigValidation.valid, false);
    if (!badSigValidation.valid) {
      assert.strictEqual(badSigValidation.status, 401);
      assert.strictEqual(badSigValidation.errorCode, 'INVALID_SIGNATURE');
    }

    // c) Etiquetado explícito en liquidaciones simuladas y /api/v1/health
    adapter.recordSettledPayment({
      order_id: 'ord_vz_instaweb_01',
      merchant_id: 'MRC_UCAB_00129',
      payment_reference: '0099887766',
      de37_rrn: intent.bank_trace.de37_rrn,
      amount_bs: 360.0,
      status: 'SETTLED',
      paid_at: clock.toISOString(),
    });
    const report = adapter.fetchSettlementReport('MRC_UCAB_00129');
    assert.strictEqual(report.length, 1);
    assert.strictEqual(report[0].gateway_provider, INSTAWEB_SANDBOX_LABEL);

    const healthRes = await request(app).get('/api/v1/health');
    assert.strictEqual(healthRes.status, 200);
    assert.strictEqual(healthRes.body.gateway_mode, INSTAWEB_SANDBOX_LABEL);
  });

  // ==========================================================================
  // 4. Verificación E2E Integrada de Sesión 4
  // ==========================================================================
  it('S4-04: Flujo E2E completo (TC-11 400 -> Bot 403 -> Humano 201 TTL 300s -> Webhook InstaWeb 200 SETTLED -> Reconcile RECONCILED -> Admin Ledger & RegTech)', async () => {
    const initialStock = container.redis.getStock('evt-cyberfest-26')?.availableStock ?? 0;

    // Paso 1: Rechazo TC-11 (HTTP 400 INVALID_FULL_NAME)
    const tc11Res = await request(app)
      .post('/api/v1/orders/authorize')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .set('Idempotency-Key', 's4-e2e-tc11')
      .send({
        event_id: 'evt-cyberfest-26',
        items: [{ ticket_tier_id: 'general', quantity: 1, unit_price_bs: 360.0 }],
        buyer_pii: {
          full_name: '=CMD|calc Perez',
          national_id: 'V-29000101',
          phone_number: '+584140000101',
          email: 'tc11@ucab.edu.ve',
        },
        telemetry: {
          dwell_time: 22000,
          scroll_depth: 80,
          checkout_fill_time_ms: 7500,
          keystroke_dynamics: { avg_flight_time_ms: 110, cursor_linearity_index: 0.2 },
          copy_paste_flag: false,
          tab_switch_count: 0,
          device_fingerprint: 'dfp_s4_e2e_tc11',
        },
      });
    assert.strictEqual(tc11Res.status, 400);
    assert.strictEqual(tc11Res.body.error_code, 'INVALID_FULL_NAME');
    assert.strictEqual(
      container.redis.getStock('evt-cyberfest-26')?.availableStock,
      initialStock
    );

    // Paso 2: Bloqueo Bot (HTTP 403 REJECT_BOT)
    const botRes = await request(app)
      .post('/api/v1/orders/authorize')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .set('Idempotency-Key', 's4-e2e-bot')
      .send({
        event_id: 'evt-cyberfest-26',
        items: [{ ticket_tier_id: 'general', quantity: 2, unit_price_bs: 360.0 }],
        buyer_pii: {
          full_name: 'Carlos Eduardo Bot',
          national_id: 'V-29000102',
          phone_number: '+584140000102',
          email: 'bot_s4@ucab.edu.ve',
        },
        telemetry: {
          dwell_time: 300,
          scroll_depth: 5,
          checkout_fill_time_ms: 110,
          keystroke_dynamics: { avg_flight_time_ms: 6, cursor_linearity_index: 0.99 },
          copy_paste_flag: true,
          tab_switch_count: 0,
          device_fingerprint: 'dfp_s4_e2e_bot',
        },
      });
    assert.strictEqual(botRes.status, 403);
    assert.strictEqual(botRes.body.verdict, 'REJECT_BOT');
    assert.strictEqual(
      container.redis.getStock('evt-cyberfest-26')?.availableStock,
      initialStock
    );

    // Paso 3: Autorización humana válida (HTTP 201, TTL 300s)
    const humanRes = await request(app)
      .post('/api/v1/orders/authorize')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .set('Idempotency-Key', 's4-e2e-human')
      .send({
        event_id: 'evt-cyberfest-26',
        items: [{ ticket_tier_id: 'general', quantity: 1, unit_price_bs: 360.0 }],
        buyer_pii: {
          full_name: 'María José Peña',
          national_id: 'V-29000103',
          phone_number: '+584140000103',
          email: 'maria.e2e@ucab.edu.ve',
        },
        telemetry: {
          dwell_time: 29000,
          scroll_depth: 88,
          checkout_fill_time_ms: 8600,
          keystroke_dynamics: { avg_flight_time_ms: 118, cursor_linearity_index: 0.21 },
          copy_paste_flag: false,
          tab_switch_count: 0,
          device_fingerprint: 'dfp_s4_e2e_human',
        },
      });
    assert.strictEqual(humanRes.status, 201);
    assert.strictEqual(humanRes.body.status, 'AUTHORIZED');
    assert.strictEqual(humanRes.body.qr_dynamic_payload.ttl_seconds, 300);

    const orderId = humanRes.body.order_id as string;
    const rrn = humanRes.body.iso8583_trace.de37_rrn as string;

    // Paso 4: Captura webhook HMAC-SHA256 vía InstaWeb -> SETTLED + boleto QR JWT sin PII
    const webhookPayload = {
      event_type: 'payment.captured',
      order_id: orderId,
      payment_reference: '0044556677',
      amount_bs: 360.0,
      iso8583_settlement: {
        mti: '0200',
        de37_rrn: rrn,
        de39_response_code: '00',
      },
      timestamp: clock.toISOString(),
    };
    const rawWebhook = JSON.stringify(webhookPayload);
    const sig = container.cryptoService.generateWebhookSignature(rawWebhook);

    const whRes = await request(app)
      .post('/api/v1/webhooks/pago-movil')
      .set('X-Signature', sig)
      .set('Content-Type', 'application/json')
      .send(rawWebhook);
    assert.strictEqual(whRes.status, 200);
    assert.strictEqual(whRes.body.status, 'captured');

    const statusRes = await request(app)
      .get(`/api/v1/orders/${orderId}/status`)
      .set('X-VelozTix-API-Key', testConfig.apiKey);
    assert.strictEqual(statusRes.status, 200);
    assert.strictEqual(statusRes.body.status, 'SETTLED');
    assert.ok(statusRes.body.ticket_qr);
    // Verificar 0% PII dentro del payload JWT del boleto
    const jwtPayloadPart = (statusRes.body.ticket_qr as string).split('.')[1];
    const decodedJwt = Buffer.from(jwtPayloadPart, 'base64url').toString('utf8');
    assert.strictEqual(decodedJwt.includes('V-29000103'), false);
    assert.strictEqual(decodedJwt.includes('María'), false);

    // Paso 5: Conciliación 3 vías -> RECONCILED
    const recRes = await request(app)
      .post('/api/v1/settlements/reconcile')
      .send({
        merchant_id: 'MRC_UCAB_00129',
        external_report: [
          {
            order_id: orderId,
            merchant_id: 'MRC_UCAB_00129',
            payment_reference: '0044556677',
            de37_rrn: rrn,
            amount_bs: 360.0,
            status: 'SETTLED',
            paid_at: clock.toISOString(),
          },
        ],
      });
    assert.strictEqual(recRes.status, 200);
    assert.strictEqual(recRes.body.total_orders_matched, 1);
    assert.strictEqual(container.orderRepo.findById(orderId)?.status, 'RECONCILED');

    // Paso 6: Consulta en Consola Admin (AUDIT_LEDGER + Exportación RegTech JSON/CSV)
    const adminLedger = await request(app)
      .get(`/api/v1/admin/audit-ledger?order_id=${orderId}`)
      .set('Origin', 'http://localhost:5174')
      .set('X-Admin-Token', adminToken);
    assert.strictEqual(adminLedger.status, 200);
    const ledgerTypes = adminLedger.body.items.map((r: { event_type: string }) => r.event_type);
    assert.ok(ledgerTypes.includes('AUTHORIZED'));
    assert.ok(ledgerTypes.includes('CAPTURED'));
    assert.ok(ledgerTypes.includes('RECONCILED'));

    const regtechJson = await request(app)
      .get('/api/v1/admin/regtech/report?format=json')
      .set('Origin', 'http://localhost:5174')
      .set('X-Admin-Token', adminToken);
    assert.strictEqual(regtechJson.status, 200);
    assert.strictEqual(regtechJson.body.gateway_mode, INSTAWEB_SANDBOX_LABEL);
    assert.strictEqual(regtechJson.body.pii_exposed, false);
    assert.strictEqual(JSON.stringify(regtechJson.body).includes('V-29000103'), false);
  });

  // ==========================================================================
  // 5. Soft-Lock 20 min descontado del stock, recuperación por mismo comprador, Sold Out y Restock
  // ==========================================================================
  it('S4-05: Expiración 5 min conserva descuento Soft-Lock 20 min, mismo comprador retoma sin duplicar, Sold Out bloquea (409) y Restock restaura aforo', async () => {
    const initialStock = container.redis.getStock('evt-standup-chacao')!;
    const buyerPii = {
      full_name: 'Sofía Alejandra Torres',
      national_id: 'V-29555111',
      phone_number: '+584145551111',
      email: 'sofia.hold@ucab.edu.ve',
    };
    const humanTelemetry = {
      dwell_time: 26000,
      scroll_depth: 84,
      checkout_fill_time_ms: 8200,
      keystroke_dynamics: { avg_flight_time_ms: 115, cursor_linearity_index: 0.22 },
      copy_paste_flag: false,
      tab_switch_count: 0,
      device_fingerprint: 'dfp_s4_hold_flow',
    };

    // 1. Primera orden de 2 entradas -> availableStock baja en 2, reservedStock = 2
    const firstOrder = await request(app)
      .post('/api/v1/orders/authorize')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .set('Idempotency-Key', 's4-hold-1')
      .send({
        event_id: 'evt-standup-chacao',
        items: [{ ticket_tier_id: 'general', quantity: 2, unit_price_bs: 270.0 }],
        buyer_pii: buyerPii,
        telemetry: humanTelemetry,
      });
    assert.strictEqual(firstOrder.status, 201);
    assert.strictEqual(firstOrder.body.soft_lock_resumed, false);
    const stockAfterFirst = container.redis.getStock('evt-standup-chacao')!;
    assert.strictEqual(stockAfterFirst.availableStock, initialStock.availableStock - 2);
    assert.strictEqual(stockAfterFirst.reservedStock, 2);

    // 2. Expirar TTL de 5 min vía /sandbox/expire-payment -> orden REVERSED pero cupo SIGUE descontado (Soft-Lock 20 min)
    const expRes = await request(app)
      .post('/api/v1/sandbox/expire-payment')
      .send({ order_id: firstOrder.body.order_id });
    assert.strictEqual(expRes.status, 200);
    assert.strictEqual(expRes.body.hold_active, true);
    assert.strictEqual(container.orderRepo.findById(firstOrder.body.order_id)?.status, 'REVERSED');
    const stockAfterExpire = container.redis.getStock('evt-standup-chacao')!;
    assert.strictEqual(stockAfterExpire.availableStock, initialStock.availableStock - 2);
    assert.strictEqual(stockAfterExpire.reservedStock, 2);

    // 3. Mismo comprador vuelve a ingresar mismos datos y 2 entradas -> retoma Soft-Lock sin descontar doble
    const resumedOrder = await request(app)
      .post('/api/v1/orders/authorize')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .set('Idempotency-Key', 's4-hold-2')
      .send({
        event_id: 'evt-standup-chacao',
        items: [{ ticket_tier_id: 'general', quantity: 2, unit_price_bs: 270.0 }],
        buyer_pii: buyerPii,
        telemetry: humanTelemetry,
      });
    assert.strictEqual(resumedOrder.status, 201);
    assert.strictEqual(resumedOrder.body.soft_lock_resumed, true);
    assert.strictEqual(resumedOrder.body.resumed_quantity, 2);
    const stockAfterResume = container.redis.getStock('evt-standup-chacao')!;
    assert.strictEqual(stockAfterResume.availableStock, initialStock.availableStock - 2);
    assert.strictEqual(stockAfterResume.reservedStock, 2);

    // 4. Confirmar pago -> pasa de reservedStock a soldStock y sigue descontado del total
    const triggerRes = await request(app)
      .post('/api/v1/sandbox/trigger-webhook')
      .send({ order_id: resumedOrder.body.order_id, event_type: 'payment.captured' });
    assert.strictEqual(triggerRes.status, 200);
    const stockAfterPay = container.redis.getStock('evt-standup-chacao')!;
    assert.strictEqual(stockAfterPay.availableStock, initialStock.availableStock - 2);
    assert.strictEqual(stockAfterPay.reservedStock, 0);
    assert.strictEqual(stockAfterPay.soldStock, initialStock.soldStock + 2);

    // 5. Simular Sold Out -> availableStock = 0 y nuevas compras responden 409 STOCK_EXHAUSTED
    const soldOutRes = await request(app).post('/api/v1/sandbox/events/evt-standup-chacao/sold-out');
    assert.strictEqual(soldOutRes.status, 200);
    assert.strictEqual(soldOutRes.body.stock.availableStock, 0);

    const blockedBuyRes = await request(app)
      .post('/api/v1/orders/authorize')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .set('Idempotency-Key', 's4-soldout-attempt')
      .send({
        event_id: 'evt-standup-chacao',
        items: [{ ticket_tier_id: 'general', quantity: 1, unit_price_bs: 270.0 }],
        buyer_pii: {
          full_name: 'Luis Miguel Pardo',
          national_id: 'V-29555222',
          phone_number: '+584145552222',
          email: 'luis.soldout@ucab.edu.ve',
        },
        telemetry: humanTelemetry,
      });
    assert.strictEqual(blockedBuyRes.status, 409);
    assert.strictEqual(blockedBuyRes.body.error_code, 'STOCK_EXHAUSTED');

    // 6. Reabastecer evento -> restaura aforo original limpio (120 disponibles, 0 vendidas, 0 reservadas)
    const restockRes = await request(app).post('/api/v1/sandbox/events/evt-standup-chacao/restock');
    assert.strictEqual(restockRes.status, 200);
    assert.strictEqual(restockRes.body.stock.availableStock, initialStock.totalStock);
    assert.strictEqual(restockRes.body.stock.reservedStock, 0);
    assert.strictEqual(restockRes.body.stock.soldStock, 0);
  });
});
