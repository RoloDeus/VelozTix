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
import { sanitizeCsvCell } from '../src/routes/admin.routes.js';

describe('VelozTix Back-Office Admin, HITL & RegTech (/api/v1/admin/*)', () => {
  let db: DatabaseSync;
  let clock: SimulatedClock;
  let adminToken: string;
  let testConfig: AppConfig;
  let container: ReturnType<typeof createContainer>;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    db = createDatabaseConnection(':memory:');
    clock = new SimulatedClock(Date.parse('2026-12-09T12:00:00Z'));
    adminToken = crypto.randomBytes(16).toString('hex');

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
    };

    container = createContainer(db, testConfig, clock, {
      startAutoSweep: false,
    });
    runSeed(db, container.redis);
    app = createApp(container);
  });

  it('rechaza con HTTP 401 ADMIN_UNAUTHORIZED sin X-Admin-Token o con token inválido', async () => {
    const endpoints = [
      '/api/v1/admin/overview',
      '/api/v1/admin/merchants',
      '/api/v1/admin/events',
      '/api/v1/admin/audit-ledger',
      '/api/v1/admin/ai-governance',
      '/api/v1/admin/hitl/rejections',
      '/api/v1/admin/regtech/report?format=json',
    ];

    for (const url of endpoints) {
      const noHeaderRes = await request(app).get(url);
      assert.strictEqual(noHeaderRes.status, 401);
      assert.strictEqual(noHeaderRes.body.error_code, 'ADMIN_UNAUTHORIZED');

      const badHeaderRes = await request(app)
        .get(url)
        .set('X-Admin-Token', 'invalid_token_value');
      assert.strictEqual(badHeaderRes.status, 401);
      assert.strictEqual(badHeaderRes.body.error_code, 'ADMIN_UNAUTHORIZED');
    }

    const postNoHeader = await request(app)
      .post('/api/v1/admin/hitl/review')
      .send({ session_id: 'ses_missing', decision: 'CONFIRMED_BOT' });
    assert.strictEqual(postNoHeader.status, 401);
  });

  it('expone overview, audit-ledger, ai-governance y hitl/review con token válido e inserta traza inmutable', async () => {
    // Generar una sesión rechazada (bot) y una orden humana aprobada
    const botRes = await request(app)
      .post('/api/v1/orders/authorize')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .set('Idempotency-Key', 'adm-bot-1')
      .send({
        event_id: 'evt-cyberfest-26',
        items: [{ ticket_tier_id: 'general', quantity: 1, unit_price_bs: 360.0 }],
        buyer_pii: {
          national_id: 'V-20111222',
          phone_number: '+584141112233',
          email: 'bot@ucab.edu.ve',
        },
        telemetry: {
          dwell_time: 500,
          scroll_depth: 5,
          checkout_fill_time_ms: 120,
          keystroke_dynamics: { avg_flight_time_ms: 8, cursor_linearity_index: 0.99 },
          copy_paste_flag: true,
          tab_switch_count: 0,
          device_fingerprint: 'dfp_bot_admin_test',
        },
      });
    assert.strictEqual(botRes.status, 403);

    const overviewRes = await request(app)
      .get('/api/v1/admin/overview')
      .set('X-Admin-Token', adminToken);
    assert.strictEqual(overviewRes.status, 200);
    assert.strictEqual(overviewRes.body.bots_blocked_count, 1);
    assert.strictEqual(overviewRes.body.pii_exposed, false);

    const ledgerRes = await request(app)
      .get('/api/v1/admin/audit-ledger?page=1&limit=10&event_type=REJECT_BOT')
      .set('X-Admin-Token', adminToken);
    assert.strictEqual(ledgerRes.status, 200);
    assert.strictEqual(ledgerRes.body.items.length, 1);
    assert.strictEqual(ledgerRes.body.items[0].event_type, 'REJECT_BOT');

    const aiGovRes = await request(app)
      .get('/api/v1/admin/ai-governance')
      .set('X-Admin-Token', adminToken);
    assert.strictEqual(aiGovRes.status, 200);
    assert.ok(aiGovRes.body.circuit_breaker);
    assert.ok(typeof aiGovRes.body.latency.p50_ms === 'number');
    assert.ok(typeof aiGovRes.body.latency.p95_ms === 'number');
    assert.ok(aiGovRes.body.profile_distribution);

    const hitlListRes = await request(app)
      .get('/api/v1/admin/hitl/rejections')
      .set('X-Admin-Token', adminToken);
    assert.strictEqual(hitlListRes.status, 200);
    assert.strictEqual(hitlListRes.body.items.length, 1);
    const rejectedSessionId: string = hitlListRes.body.items[0].session_id;
    assert.ok(Array.isArray(hitlListRes.body.items[0].top_factors));
    assert.ok(hitlListRes.body.items[0].top_factors.length >= 1);

    // Registrar dictamen HITL
    const hitlReviewRes = await request(app)
      .post('/api/v1/admin/hitl/review')
      .set('X-Admin-Token', adminToken)
      .send({
        session_id: rejectedSessionId,
        decision: 'FALSE_POSITIVE_OVERRIDE',
        reviewer_id: 'auditor_s4',
        notes: 'Verificado manualmente por soporte',
      });
    assert.strictEqual(hitlReviewRes.status, 201);
    assert.ok(hitlReviewRes.body.audit_trace_id);

    const auditEntry = container.auditRepo.findById(hitlReviewRes.body.audit_trace_id);
    assert.ok(auditEntry, 'La traza HITL debe quedar persistida en AUDIT_LEDGER');
    assert.strictEqual(auditEntry.mti_code, '0800');
    assert.strictEqual(auditEntry.session_id, rejectedSessionId);
  });

  it('genera reporte RegTech JSON y CSV con sanitización anti-Formula Injection y hash SHA-256 verificable', async () => {
    // 1. Pruebas unitarias de sanitizeCsvCell
    assert.strictEqual(sanitizeCsvCell('=CMD()'), "'=CMD()");
    assert.strictEqual(sanitizeCsvCell('+1+1'), "'+1+1");
    assert.strictEqual(sanitizeCsvCell('-100'), "'-100");
    assert.strictEqual(sanitizeCsvCell('@SUM(A1:A2)'), "'@SUM(A1:A2)");

    // 2. Insertar sesión + traza con payload peligroso en metadata_snapshot para validar CSV en endpoint
    container.vaultRepo.upsert({
      customer_hash: 'chash_csv_test_001',
      encrypted_dni: 'enc_dni',
      encrypted_phone: 'enc_phone',
      encrypted_email: 'enc_email',
      phone_masked: '0414***0000',
      dni_masked: 'V-20.***.000',
      created_at: clock.toISOString(),
    });
    container.telemetryRepo.insert({
      session_id: 'ses_csv_001',
      customer_hash: 'chash_csv_test_001',
      event_id: 'evt-cyberfest-26',
      dwell_time: 1000,
      scroll_depth: 10,
      checkout_fill_time_ms: 100,
      avg_flight_time_ms: 5,
      cursor_linearity_index: 0.99,
      copy_paste_flag: 1,
      tab_switch_count: 0,
      device_fingerprint: 'dfp_csv',
      risk_score: 0.97,
      verdict: 'REJECT_BOT',
      profile_tag: 'RIESGO_MODERADO',
      inference_latency_ms: 4,
      evaluated_at: clock.toISOString(),
    });
    container.auditRepo.insert({
      audit_trace_id: '=EVIL_ID',
      order_id: null,
      session_id: 'ses_csv_001',
      customer_hash: 'chash_csv_test_001',
      event_type: 'REJECT_BOT',
      mti_code: '0100',
      de11_stan: '+00001',
      de37_rrn: '-00000000002',
      de39_response_code: '@5',
      metadata_snapshot: JSON.stringify({ note: 'formula_check' }),
      created_at_utc: clock.toISOString(),
    });

    // 3. Verificar formato JSON + integridad SHA-256
    const jsonRes = await request(app)
      .get('/api/v1/admin/regtech/report?format=json')
      .set('X-Admin-Token', adminToken);
    assert.strictEqual(jsonRes.status, 200);
    const { integrity_sha256, ...reportBody } = jsonRes.body;
    const expectedJsonHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(reportBody), 'utf8')
      .digest('hex');
    assert.strictEqual(integrity_sha256, expectedJsonHash);
    assert.strictEqual(jsonRes.headers['x-report-sha256'], expectedJsonHash);

    // 4. Verificar formato CSV + sanitización + SHA-256
    const csvRes = await request(app)
      .get('/api/v1/admin/regtech/report?format=csv')
      .set('X-Admin-Token', adminToken);
    assert.strictEqual(csvRes.status, 200);
    assert.match(csvRes.headers['content-type'], /text\/csv/);
    assert.ok(csvRes.text.includes("'=EVIL_ID"));
    assert.ok(csvRes.text.includes("'+00001"));
    assert.ok(csvRes.text.includes("'-00000000002"));
    assert.ok(csvRes.text.includes("'@5"));

    const expectedCsvHash = crypto
      .createHash('sha256')
      .update(csvRes.text, 'utf8')
      .digest('hex');
    assert.strictEqual(csvRes.headers['x-report-sha256'], expectedCsvHash);
  });

  it('soporta sort=desc (default) y sort=asc en /api/v1/admin/audit-ledger con desempate por rowid y permite Cache-Control en CORS', async () => {
    // 1. Verificar preflight CORS desde :5173 con Cache-Control
    const corsRes = await request(app)
      .options('/api/v1/orders/authorize')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST')
      .set(
        'Access-Control-Request-Headers',
        'Cache-Control, Content-Type, Idempotency-Key'
      );
    assert.strictEqual(corsRes.status, 204);
    assert.match(
      String(corsRes.headers['access-control-allow-headers'] || ''),
      /Cache-Control/i
    );

    // 2. Insertar 3 trazas con orden temporal + empate de fecha para verificar desempate rowid
    container.vaultRepo.upsert({
      customer_hash: 'chash_sort_001',
      encrypted_dni: 'enc_dni',
      encrypted_phone: 'enc_phone',
      encrypted_email: 'enc_email',
      phone_masked: '0414***0001',
      dni_masked: 'V-20.***.001',
      created_at: clock.toISOString(),
    });
    container.telemetryRepo.insert({
      session_id: 'ses_sort_001',
      customer_hash: 'chash_sort_001',
      event_id: 'evt-cyberfest-26',
      dwell_time: 5000,
      scroll_depth: 50,
      checkout_fill_time_ms: 4000,
      avg_flight_time_ms: 120,
      cursor_linearity_index: 0.3,
      copy_paste_flag: 0,
      tab_switch_count: 0,
      device_fingerprint: 'dfp_sort',
      risk_score: 0.1,
      verdict: 'APPROVE',
      profile_tag: 'FAN_DECIDIDO',
      inference_latency_ms: 5,
      evaluated_at: clock.toISOString(),
    });

    const baseAudit = {
      order_id: null,
      session_id: 'ses_sort_001',
      customer_hash: 'chash_sort_001',
      event_type: 'AUTHORIZED' as const,
      mti_code: '0100',
      de11_stan: '000001',
      de37_rrn: '000000000001',
      de39_response_code: '00',
      metadata_snapshot: '{}',
    };

    container.auditRepo.insert({
      ...baseAudit,
      audit_trace_id: 'aud_sort_old',
      created_at_utc: '2026-12-09T10:00:00.000Z',
    });
    container.auditRepo.insert({
      ...baseAudit,
      audit_trace_id: 'aud_sort_tie_1',
      created_at_utc: '2026-12-09T11:00:00.000Z',
    });
    container.auditRepo.insert({
      ...baseAudit,
      audit_trace_id: 'aud_sort_tie_2',
      created_at_utc: '2026-12-09T11:00:00.000Z',
    });

    const descRes = await request(app)
      .get('/api/v1/admin/audit-ledger')
      .set('X-Admin-Token', adminToken);
    assert.strictEqual(descRes.status, 200);
    assert.strictEqual(descRes.body.sort, 'desc');
    assert.deepStrictEqual(
      descRes.body.items.map((i: any) => i.audit_trace_id),
      ['aud_sort_tie_2', 'aud_sort_tie_1', 'aud_sort_old']
    );

    const ascRes = await request(app)
      .get('/api/v1/admin/audit-ledger?sort=asc')
      .set('X-Admin-Token', adminToken);
    assert.strictEqual(ascRes.status, 200);
    assert.strictEqual(ascRes.body.sort, 'asc');
    assert.deepStrictEqual(
      ascRes.body.items.map((i: any) => i.audit_trace_id),
      ['aud_sort_old', 'aud_sort_tie_1', 'aud_sort_tie_2']
    );
  });

  it('permite gestión global de organizadores, comisiones y eventos con RBAC fail-closed y sincronización Redis', async () => {
    // 1. Listados iniciales (Zero PII)
    const merchListRes = await request(app)
      .get('/api/v1/admin/merchants')
      .set('X-Admin-Token', adminToken);
    assert.strictEqual(merchListRes.status, 200);
    assert.strictEqual(merchListRes.body.pii_exposed, false);
    assert.ok(merchListRes.body.items.length >= 2);

    const evListRes = await request(app)
      .get('/api/v1/admin/events')
      .set('X-Admin-Token', adminToken);
    assert.strictEqual(evListRes.status, 200);
    assert.strictEqual(evListRes.body.pii_exposed, false);
    assert.ok(evListRes.body.items.length >= 5);

    // 2. Rol AUDITOR no puede crear organizadores, editar comisiones ni crear/editar eventos
    const auditorCreateMerch = await request(app)
      .post('/api/v1/admin/merchants')
      .set('X-Admin-Token', adminToken)
      .set('X-Admin-Role', 'AUDITOR')
      .send({
        name: 'Productora Bloqueada',
        rif_masked: 'J-50000001',
        bank_code: '0102',
        phone_masked: '0414-***0001',
      });
    assert.strictEqual(auditorCreateMerch.status, 403);
    assert.strictEqual(auditorCreateMerch.body.error_code, 'ADMIN_FORBIDDEN');

    const auditorPatchComm = await request(app)
      .patch('/api/v1/admin/merchants/MRC_UCAB_00129/commission')
      .set('X-Admin-Token', adminToken)
      .set('X-Admin-Role', 'AUDITOR')
      .send({ commission_pct: 0.05 });
    assert.strictEqual(auditorPatchComm.status, 403);

    const auditorPatchEvent = await request(app)
      .patch('/api/v1/admin/events/evt-cyberfest-26')
      .set('X-Admin-Token', adminToken)
      .set('X-Admin-Role', 'AUDITOR')
      .send({ status: 'CLOSED' });
    assert.strictEqual(auditorPatchEvent.status, 403);

    // 3. Registrar nuevo organizador como SUPERADMIN y rechazar payload inseguro
    const badMerchRes = await request(app)
      .post('/api/v1/admin/merchants')
      .set('X-Admin-Token', adminToken)
      .send({
        name: '=CMD() <script>',
        rif_masked: 'J-50111222',
        bank_code: '0102',
        phone_masked: '0414-***9999',
      });
    assert.strictEqual(badMerchRes.status, 400);

    const createMerchRes = await request(app)
      .post('/api/v1/admin/merchants')
      .set('X-Admin-Token', adminToken)
      .send({
        merchant_id: 'MRC_ADMIN_FEST',
        name: 'Productora Campus Sur',
        rif_masked: 'J-509876543',
        bank_code: '0134',
        phone_masked: '0424-***8877',
        commission_pct: 0.05,
        fixed_fee_usd: 0.25,
      });
    assert.strictEqual(createMerchRes.status, 201);
    assert.strictEqual(createMerchRes.body.merchant.merchant_id, 'MRC_ADMIN_FEST');

    // 4. Actualizar comisión del organizador y validar rechazo fuera de rango
    const badCommRes = await request(app)
      .patch('/api/v1/admin/merchants/MRC_ADMIN_FEST/commission')
      .set('X-Admin-Token', adminToken)
      .send({ commission_pct: 0.9, fixed_fee_usd: 0.5 });
    assert.strictEqual(badCommRes.status, 400);
    assert.strictEqual(badCommRes.body.error_code, 'INVALID_COMMISSION_CONFIG');

    const patchCommRes = await request(app)
      .patch('/api/v1/admin/merchants/MRC_ADMIN_FEST/commission')
      .set('X-Admin-Token', adminToken)
      .send({ commission_pct: 0.06, fixed_fee_usd: 0.5 });
    assert.strictEqual(patchCommRes.status, 200);
    assert.strictEqual(patchCommRes.body.merchant.commission_pct, 0.06);
    assert.strictEqual(patchCommRes.body.merchant.fixed_fee_usd, 0.5);

    const persistedMerch = container.merchantRepo.findById('MRC_ADMIN_FEST');
    assert.ok(persistedMerch);
    assert.strictEqual(persistedMerch.commission_pct, 0.06);
    assert.strictEqual(persistedMerch.fixed_fee_usd, 0.5);

    // 5. Crear evento global e inicializar inventario en Redis + editarlo con PATCH
    const createEventRes = await request(app)
      .post('/api/v1/admin/events')
      .set('X-Admin-Token', adminToken)
      .send({
        event_id: 'evt_admin_global_01',
        merchant_id: 'MRC_ADMIN_FEST',
        event_name: 'Concierto Sinfónico UCAB',
        ticket_price_bs: 620,
        total_stock: 150,
        event_date: '2026-12-22',
      });
    assert.strictEqual(createEventRes.status, 201);
    assert.strictEqual(createEventRes.body.event.available_stock, 150);
    assert.strictEqual(container.redis.getStock('evt_admin_global_01')?.availableStock, 150);

    const patchEventRes = await request(app)
      .patch('/api/v1/admin/events/evt_admin_global_01')
      .set('X-Admin-Token', adminToken)
      .send({
        ticket_price_bs: 700,
        total_stock: 220,
        status: 'SOLD_OUT',
      });
    assert.strictEqual(patchEventRes.status, 200);
    assert.strictEqual(patchEventRes.body.event.ticket_price_bs, 700);
    assert.strictEqual(patchEventRes.body.event.total_stock, 220);
    assert.strictEqual(patchEventRes.body.event.status, 'SOLD_OUT');
    assert.strictEqual(container.redis.getStock('evt_admin_global_01')?.availableStock, 220);
  });
});
