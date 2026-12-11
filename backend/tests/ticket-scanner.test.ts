import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { DatabaseSync } from 'node:sqlite';
import {
  createDatabaseConnection,
  ensureAuditLedgerEventTypes,
  ensureTicketRedemptionColumns,
} from '../src/db/connection.js';
import { runSeed } from '../src/db/seed.js';
import { createContainer } from '../src/container.js';
import { createApp } from '../src/app.js';
import { SimulatedClock } from '../src/services/clock.js';
import { AppConfig } from '../src/config/env.js';

describe('VelozTix Módulo 2 — Validación y Redención Anti-Replay de Boletos QR en Puerta', () => {
  let db: DatabaseSync;
  let clock: SimulatedClock;
  let testConfig: AppConfig;
  let container: ReturnType<typeof createContainer>;
  let app: ReturnType<typeof createApp>;

  const buyerEmail = 'asistente.puerta@dominio.com';
  const buyerDni = 'V-31123131';
  const buyerName = 'Lucía Fernanda Rojas';

  beforeEach(() => {
    db = createDatabaseConnection(':memory:');
    clock = new SimulatedClock(Date.parse('2026-12-11T15:00:00Z'));

    testConfig = {
      port: 8000,
      nodeEnv: 'test',
      bcvExchangeRate: 55.0,
      privacySalt: 'test_salt_scanner_2026',
      vaultMasterKey: crypto.randomBytes(32),
      jwtHmacSecret: 'test_jwt_secret_scanner_2026',
      webhookSecret: 'test_webhook_secret_scanner_2026',
      dbPath: ':memory:',
      apiKey: 'test_api_key_scanner_2026',
      bearerToken: 'test_bearer_token_scanner_2026',
      adminInternalToken: 'test_admin_token_scanner_2026',
      corsOrigins: ['http://localhost:5173', 'http://localhost:5174'],
    };

    container = createContainer(db, testConfig, clock, {
      startAutoSweep: false,
    });
    runSeed(db, container.redis);
    app = createApp(container);
  });

  async function issueSettledTicket(idempotencyKey: string) {
    const authRes = await request(app)
      .post('/api/v1/orders/authorize')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .set('Idempotency-Key', idempotencyKey)
      .send({
        event_id: 'evt-cyberfest-26',
        items: [{ ticket_tier_id: 'general', quantity: 2, unit_price_bs: 360.0 }],
        buyer_pii: {
          full_name: buyerName,
          national_id: buyerDni,
          phone_number: '+584141234567',
          email: buyerEmail,
        },
        telemetry: {
          dwell_time: 26000,
          scroll_depth: 85,
          checkout_fill_time_ms: 8100,
          keystroke_dynamics: {
            avg_flight_time_ms: 115,
            cursor_linearity_index: 0.22,
          },
          copy_paste_flag: false,
          tab_switch_count: 0,
          device_fingerprint: 'dfp_scanner_human',
        },
      });
    assert.strictEqual(authRes.status, 201);

    const whPayload = {
      event_type: 'payment.captured',
      order_id: authRes.body.order_id,
      payment_reference: `0088${Math.floor(100000 + Math.random() * 899999)}`,
      amount_bs: authRes.body.amount_bs,
      iso8583_settlement: {
        mti: '0200',
        de37_rrn: authRes.body.iso8583_trace.de37_rrn,
        de39_response_code: '00',
      },
      timestamp: clock.toISOString(),
    };
    const rawBody = JSON.stringify(whPayload);
    const sig = container.cryptoService.generateWebhookSignature(rawBody);

    const whRes = await request(app)
      .post('/api/v1/webhooks/pago-movil')
      .set('X-Signature', sig)
      .set('Content-Type', 'application/json')
      .send(rawBody);
    assert.strictEqual(whRes.status, 200);

    const tickets = container.ticketRepo.findByOrderId(authRes.body.order_id);
    assert.ok(tickets.length >= 1);
    return {
      orderId: authRes.body.order_id as string,
      customerHash: authRes.body.customer_hash as string,
      ticket: tickets[0],
    };
  }

  it('valida y redime un boleto ACTIVE (200 -> USED + TICKET_REDEEMED sin PII) y bloquea el segundo escaneo (409 TICKET_ALREADY_USED + TICKET_REPLAY_BLOCKED)', async () => {
    const { orderId, customerHash, ticket } = await issueSettledTicket(
      'idemp-scan-valid-1'
    );

    // 0. Antes del escaneo: merchant-insights refleja 2 entradas sin usar y 0 canjeadas
    const insightsBefore = await request(app).get(
      '/api/v1/analytics/merchant-insights'
    );
    assert.strictEqual(insightsBefore.status, 200);
    assert.strictEqual(insightsBefore.body.active_unused_tickets, 2);
    assert.strictEqual(insightsBefore.body.redeemed_tickets, 0);
    assert.strictEqual(insightsBefore.body.attendance_rate_pct, 0);

    // 1. Primer escaneo -> 200 ACCESS_GRANTED
    clock.advanceSeconds(30);
    const firstScan = await request(app)
      .post('/api/v1/merchant/tickets/scan')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .send({
        qr_token: ticket.ticket_qr,
        gate_label: 'Puerta VIP Norte',
      });

    assert.strictEqual(firstScan.status, 200);
    assert.strictEqual(firstScan.body.status, 'redeemed');
    assert.strictEqual(firstScan.body.verdict, 'ACCESS_GRANTED');
    assert.strictEqual(firstScan.body.ticket_id, ticket.ticket_id);
    assert.strictEqual(firstScan.body.order_id, orderId);
    assert.strictEqual(firstScan.body.quantity, 2);
    assert.strictEqual(firstScan.body.redeemed_by_gate, 'Puerta VIP Norte');
    assert.strictEqual(firstScan.body.used_at_utc, '2026-12-11T15:00:30.000Z');
    // Titular enmascarado sin exponer cédula, nombre ni correo en texto claro
    assert.strictEqual(firstScan.body.holder_dni_masked, 'V-31.***.131');
    const firstResponseStr = JSON.stringify(firstScan.body);
    assert.strictEqual(firstResponseStr.includes(buyerDni), false);
    assert.strictEqual(firstResponseStr.includes(buyerEmail), false);
    assert.strictEqual(firstResponseStr.includes(buyerName), false);

    // Verificar persistencia en TICKETS
    const updatedTicket = container.ticketRepo.findById(ticket.ticket_id);
    assert.strictEqual(updatedTicket?.status, 'USED');
    assert.strictEqual(updatedTicket?.used_at_utc, '2026-12-11T15:00:30.000Z');
    assert.strictEqual(updatedTicket?.redeemed_by_gate, 'Puerta VIP Norte');

    // Después del escaneo: merchant-insights actualiza active_unused_tickets -> 1 y redeemed_tickets -> 1
    const insightsAfter = await request(app).get(
      '/api/v1/analytics/merchant-insights'
    );
    assert.strictEqual(insightsAfter.status, 200);
    assert.strictEqual(insightsAfter.body.active_unused_tickets, 1);
    assert.strictEqual(insightsAfter.body.redeemed_tickets, 1);
    assert.strictEqual(insightsAfter.body.attendance_rate_pct, 50);

    // Verificar que GET /api/v1/merchant/orders y ?status=redeemed reflejan is_redeemed: true
    const merchantOrdersRes = await request(app)
      .get('/api/v1/merchant/orders?status=redeemed')
      .set('X-VelozTix-API-Key', testConfig.apiKey);
    assert.strictEqual(merchantOrdersRes.status, 200);
    const redeemedOrderItem = merchantOrdersRes.body.items.find(
      (item: { order_id: string }) => item.order_id === orderId
    );
    assert.ok(redeemedOrderItem);
    assert.strictEqual(redeemedOrderItem.is_redeemed, true);
    assert.ok(redeemedOrderItem.redeemed_tickets_count >= 1);

    // Verificar traza TICKET_REDEEMED en AUDIT_LEDGER sin PII
    const logsAfterFirst = container.auditRepo.findByOrderId(orderId);
    const redeemedLog = logsAfterFirst.find((l) => l.event_type === 'TICKET_REDEEMED');
    assert.ok(redeemedLog);
    assert.strictEqual(redeemedLog.customer_hash, customerHash);
    assert.strictEqual(JSON.stringify(redeemedLog).includes(buyerEmail), false);
    assert.strictEqual(JSON.stringify(redeemedLog).includes(buyerDni), false);

    // 2. Segundo escaneo del mismo token -> 409 TICKET_ALREADY_USED + TICKET_REPLAY_BLOCKED
    clock.advanceSeconds(45);
    const secondScan = await request(app)
      .post('/api/v1/merchant/tickets/scan')
      .set('Authorization', `Bearer ${testConfig.bearerToken}`)
      .send({
        qr_token: ticket.ticket_qr,
        gate_label: 'Puerta Este',
      });

    assert.strictEqual(secondScan.status, 409);
    assert.strictEqual(secondScan.body.error_code, 'TICKET_ALREADY_USED');
    assert.strictEqual(secondScan.body.used_at_utc, '2026-12-11T15:00:30.000Z');
    assert.strictEqual(secondScan.body.redeemed_by_gate, 'Puerta VIP Norte');

    const logsAfterSecond = container.auditRepo.findByOrderId(orderId);
    const replayLog = logsAfterSecond.find(
      (l) => l.event_type === 'TICKET_REPLAY_BLOCKED'
    );
    assert.ok(replayLog);
    assert.strictEqual(replayLog.de39_response_code, '94');
    assert.strictEqual(JSON.stringify(replayLog).includes(buyerEmail), false);
  });

  it('rechaza tokens QR manipulados o malformados con 401 INVALID_TICKET_QR y peticiones sin auth con 401', async () => {
    const { ticket } = await issueSettledTicket('idemp-scan-tampered-1');

    // Sin credenciales -> 401 UNAUTHORIZED
    const unauthRes = await request(app)
      .post('/api/v1/merchant/tickets/scan')
      .send({ qr_token: ticket.ticket_qr });
    assert.strictEqual(unauthRes.status, 401);

    // Token con firma adulterada
    const parts = ticket.ticket_qr.split('.');
    const tamperedSig = `${parts[0]}.${parts[1]}.firma_adulterada_invalida`;
    const tamperedRes = await request(app)
      .post('/api/v1/merchant/tickets/scan')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .send({ qr_token: tamperedSig });
    assert.strictEqual(tamperedRes.status, 401);
    assert.strictEqual(tamperedRes.body.error_code, 'INVALID_TICKET_QR');

    // Token malformado / texto arbitrario
    const malformedRes = await request(app)
      .post('/api/v1/merchant/tickets/scan')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .send({ qr_token: 'no-es-un-jwt-valido' });
    assert.strictEqual(malformedRes.status, 401);
    assert.strictEqual(malformedRes.body.error_code, 'INVALID_TICKET_QR');
  });

  it('rechaza con 403 TICKET_REVOKED un boleto revocado y registra TICKET_REVOKED_SCAN_ATTEMPT', async () => {
    const { orderId, ticket } = await issueSettledTicket('idemp-scan-revoked-1');
    container.ticketRepo.updateStatus(ticket.ticket_id, 'REVOKED', null);

    const revokedRes = await request(app)
      .post('/api/v1/merchant/tickets/scan')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .send({
        qr_token: ticket.ticket_qr,
        gate_label: 'Puerta Principal',
      });

    assert.strictEqual(revokedRes.status, 403);
    assert.strictEqual(revokedRes.body.error_code, 'TICKET_REVOKED');

    const logs = container.auditRepo.findByOrderId(orderId);
    assert.ok(logs.some((l) => l.event_type === 'TICKET_REVOKED_SCAN_ATTEMPT'));
  });

  it('aplica rate limiting en POST /api/v1/merchant/tickets/scan devolviendo 429 ante abuso', async () => {
    const { ticket } = await issueSettledTicket('idemp-scan-ratelimit-1');
    const limitedApp = createApp(container, {
      rateLimitOverride: {
        disabled: false,
        windowMs: 60_000,
        merchantScanMax: 2,
      },
    });

    const r1 = await request(limitedApp)
      .post('/api/v1/merchant/tickets/scan')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .send({ qr_token: ticket.ticket_qr });
    const r2 = await request(limitedApp)
      .post('/api/v1/merchant/tickets/scan')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .send({ qr_token: ticket.ticket_qr });
    const r3 = await request(limitedApp)
      .post('/api/v1/merchant/tickets/scan')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .send({ qr_token: ticket.ticket_qr });

    assert.strictEqual(r1.status, 200);
    assert.strictEqual(r2.status, 409);
    assert.strictEqual(r3.status, 429);
    assert.strictEqual(r3.body.error_code, 'RATE_LIMIT_EXCEEDED');
  });

  it('migra de forma retrocompatible e idempotente TICKETS y AUDIT_LEDGER en bases SQLite heredadas (veloz_tix.db)', () => {
    const legacyDb = new DatabaseSync(':memory:');
    legacyDb.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE BUYERS_PII_VAULT (customer_hash TEXT PRIMARY KEY);
      CREATE TABLE EVENTS (event_id TEXT PRIMARY KEY);
      CREATE TABLE TELEMETRY_SESSIONS (session_id TEXT PRIMARY KEY);
      CREATE TABLE ORDERS (order_id TEXT PRIMARY KEY);
      CREATE TABLE TICKETS (
        ticket_id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES ORDERS(order_id),
        event_id TEXT NOT NULL REFERENCES EVENTS(event_id),
        nonce TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        ticket_qr TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('ACTIVE', 'USED', 'REVOKED')),
        issued_at TEXT NOT NULL,
        used_at TEXT
      );
      CREATE TABLE AUDIT_LEDGER (
        audit_trace_id TEXT PRIMARY KEY,
        order_id TEXT REFERENCES ORDERS(order_id),
        session_id TEXT NOT NULL REFERENCES TELEMETRY_SESSIONS(session_id),
        customer_hash TEXT NOT NULL,
        event_type TEXT NOT NULL CHECK (event_type IN ('REJECT_BOT', 'AUTHORIZED', 'CAPTURED', 'REVERSED', 'RECONCILED', 'ANOMALY')),
        mti_code TEXT NOT NULL,
        de11_stan TEXT NOT NULL,
        de37_rrn TEXT NOT NULL,
        de39_response_code TEXT NOT NULL,
        metadata_snapshot TEXT NOT NULL,
        created_at_utc TEXT NOT NULL
      );
      INSERT INTO EVENTS VALUES ('evt-1');
      INSERT INTO TELEMETRY_SESSIONS VALUES ('ses-1');
      INSERT INTO ORDERS VALUES ('ord-1');
      INSERT INTO TICKETS VALUES ('tkt-1', 'ord-1', 'evt-1', 'N1', 'hash1', 'qr1', 'ACTIVE', '2026-12-01T00:00:00Z', NULL);
    `);

    ensureTicketRedemptionColumns(legacyDb);
    ensureTicketRedemptionColumns(legacyDb);
    ensureAuditLedgerEventTypes(legacyDb);

    const cols = legacyDb
      .prepare('PRAGMA table_info(TICKETS)')
      .all() as Array<{ name: string }>;
    assert.ok(cols.some((c) => c.name === 'used_at_utc'));
    assert.ok(cols.some((c) => c.name === 'redeemed_by_gate'));

    legacyDb
      .prepare(
        `UPDATE TICKETS SET status = 'USED', used_at = '2026-12-11T15:00:00Z', used_at_utc = '2026-12-11T15:00:00Z', redeemed_by_gate = 'Puerta A' WHERE ticket_id = 'tkt-1'`
      )
      .run();
    legacyDb
      .prepare(
        `INSERT INTO AUDIT_LEDGER VALUES ('aud_rdm_1', 'ord-1', 'ses-1', 'chash_1', 'TICKET_REDEEMED', '0200', '111111', '222222222222', '00', '{}', '2026-12-11T15:00:00Z')`
      )
      .run();
    legacyDb
      .prepare(
        `INSERT INTO AUDIT_LEDGER VALUES ('aud_rpl_1', 'ord-1', 'ses-1', 'chash_1', 'TICKET_REPLAY_BLOCKED', '0100', '111111', '222222222222', '94', '{}', '2026-12-11T15:01:00Z')`
      )
      .run();
  });
});
