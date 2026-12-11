import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import request from 'supertest';
import { DatabaseSync } from 'node:sqlite';
import {
  createDatabaseConnection,
  ensureAuditLedgerEventTypes,
  ensureVaultFullNameColumn,
} from '../src/db/connection.js';
import { runSeed } from '../src/db/seed.js';
import { createContainer } from '../src/container.js';
import { createApp } from '../src/app.js';
import { SimulatedClock } from '../src/services/clock.js';
import { AppConfig } from '../src/config/env.js';
import {
  EMAIL_LIVE_MODE,
  EMAIL_SIMULATED_MODE,
  ISmtpTransport,
  SmtpConfig,
  SmtpMessagePayload,
} from '../src/services/ticket-email.service.js';

describe('VelozTix Módulo 1 — Despacho Automático y Reenvío de Entradas por Correo Electrónico', () => {
  let db: DatabaseSync;
  let clock: SimulatedClock;
  let testConfig: AppConfig;
  let container: ReturnType<typeof createContainer>;
  let app: ReturnType<typeof createApp>;

  const buyerEmail = 'comprador.prueba@dominio.com';
  const buyerFullName = 'Carlos Eduardo Pérez';

  beforeEach(() => {
    db = createDatabaseConnection(':memory:');
    clock = new SimulatedClock(Date.parse('2026-12-11T14:00:00Z'));

    testConfig = {
      port: 8000,
      nodeEnv: 'test',
      bcvExchangeRate: 55.0,
      privacySalt: 'test_salt_email_2026',
      vaultMasterKey: crypto.randomBytes(32),
      jwtHmacSecret: 'test_jwt_secret_email_2026',
      webhookSecret: 'test_webhook_secret_email_2026',
      dbPath: ':memory:',
      apiKey: 'test_api_key_email_2026',
      bearerToken: 'test_bearer_token_email_2026',
      adminInternalToken: 'test_admin_token_email_2026',
      corsOrigins: ['http://localhost:5173', 'http://localhost:5174'],
    };

    container = createContainer(db, testConfig, clock, {
      startAutoSweep: false,
    });
    runSeed(db, container.redis);
    app = createApp(container);
  });

  async function createAuthorizedOrder(idempotencyKey: string, email = buyerEmail) {
    const res = await request(app)
      .post('/api/v1/orders/authorize')
      .set('X-VelozTix-API-Key', testConfig.apiKey)
      .set('Idempotency-Key', idempotencyKey)
      .send({
        event_id: 'evt-cyberfest-26',
        items: [{ ticket_tier_id: 'general', quantity: 2, unit_price_bs: 360.0 }],
        buyer_pii: {
          full_name: 'Carlos Eduardo Pérez',
          national_id: 'V-28456789',
          phone_number: '+584144567890',
          email,
        },
        telemetry: {
          dwell_time: 26000,
          scroll_depth: 84,
          checkout_fill_time_ms: 8200,
          keystroke_dynamics: {
            avg_flight_time_ms: 115,
            cursor_linearity_index: 0.25,
          },
          copy_paste_flag: false,
          tab_switch_count: 0,
          device_fingerprint: 'dfp_email_test_human',
        },
      });
    assert.strictEqual(res.status, 201);
    return res.body as {
      order_id: string;
      customer_hash: string;
      amount_bs: number;
      iso8583_trace: { de37_rrn: string };
    };
  }

  async function settleOrderViaWebhook(
    orderId: string,
    rrn: string,
    amountBs: number,
    paymentRef = `0099${Math.floor(100000 + Math.random() * 899999)}`
  ) {
    const payload = {
      event_type: 'payment.captured',
      order_id: orderId,
      payment_reference: paymentRef,
      amount_bs: amountBs,
      iso8583_settlement: {
        mti: '0200',
        de37_rrn: rrn,
        de39_response_code: '00',
      },
      timestamp: clock.toISOString(),
    };
    const rawBody = JSON.stringify(payload);
    const sig = container.cryptoService.generateWebhookSignature(rawBody);

    return request(app)
      .post('/api/v1/webhooks/pago-movil')
      .set('X-Signature', sig)
      .set('Content-Type', 'application/json')
      .send(rawBody);
  }

  it('despacha automáticamente la entrada al confirmar pago SETTLED y registra TICKET_EMAIL_DISPATCHED en AUDIT_LEDGER sin PII', async () => {
    const order = await createAuthorizedOrder('idemp-email-auto-1');

    const whRes = await settleOrderViaWebhook(
      order.order_id,
      order.iso8583_trace.de37_rrn,
      order.amount_bs,
      '0077889911'
    );
    assert.strictEqual(whRes.status, 200);
    assert.strictEqual(whRes.body.status, 'captured');

    const dbOrder = container.orderRepo.findById(order.order_id);
    assert.strictEqual(dbOrder?.status, 'SETTLED');

    const tickets = container.ticketRepo.findByOrderId(order.order_id);
    assert.strictEqual(tickets.length, 2);
    assert.strictEqual(tickets[0].status, 'ACTIVE');

    // Verificar traza inmutable TICKET_EMAIL_DISPATCHED vinculada solo a customer_hash y order_id
    const auditLogs = container.auditRepo.findByOrderId(order.order_id);
    const emailTrace = auditLogs.find(
      (a) => a.event_type === 'TICKET_EMAIL_DISPATCHED'
    );
    assert.ok(emailTrace, 'Debe existir traza TICKET_EMAIL_DISPATCHED');
    assert.strictEqual(emailTrace.order_id, order.order_id);
    assert.strictEqual(emailTrace.customer_hash, order.customer_hash);

    const snapshot = JSON.parse(emailTrace.metadata_snapshot);
    assert.strictEqual(snapshot.dispatch_mode, EMAIL_SIMULATED_MODE);
    assert.strictEqual(snapshot.trigger, 'AUTOMATIC_ON_SETTLEMENT');
    assert.strictEqual(snapshot.pii_exposed, false);

    // Verificar Zero PII en ORDERS, TICKETS, AUDIT_LEDGER y JWT del boleto
    assert.strictEqual(JSON.stringify(dbOrder).includes(buyerEmail), false);
    assert.strictEqual(JSON.stringify(dbOrder).includes(buyerFullName), false);
    assert.strictEqual(JSON.stringify(tickets).includes(buyerEmail), false);
    assert.strictEqual(JSON.stringify(tickets).includes(buyerFullName), false);
    assert.strictEqual(JSON.stringify(auditLogs).includes(buyerEmail), false);
    assert.strictEqual(JSON.stringify(auditLogs).includes(buyerFullName), false);
    const jwtPayload = Buffer.from(
      tickets[0].ticket_qr.split('.')[1],
      'base64url'
    ).toString('utf8');
    assert.strictEqual(jwtPayload.includes(buyerEmail), false);
    assert.strictEqual(jwtPayload.includes(buyerFullName), false);
  });

  it('no revierte un pago SETTLED si falla el transporte SMTP durante el webhook', async () => {
    const failingTransport: ISmtpTransport = {
      async sendMail() {
        throw new Error('SMTP server unreachable');
      },
    };
    const smtpConfig: AppConfig = {
      ...testConfig,
      smtp: {
        host: 'smtp.veloztix.test',
        port: 587,
        user: 'mailer@veloztix.test',
        pass: 'test-smtp-pass',
      },
    };
    const resilientContainer = createContainer(db, smtpConfig, clock, {
      startAutoSweep: false,
      smtpTransport: failingTransport,
    });
    runSeed(db, resilientContainer.redis);
    const resilientApp = createApp(resilientContainer);

    const authRes = await request(resilientApp)
      .post('/api/v1/orders/authorize')
      .set('X-VelozTix-API-Key', smtpConfig.apiKey)
      .set('Idempotency-Key', 'idemp-smtp-fail-resilience')
      .send({
        event_id: 'evt-cyberfest-26',
        items: [{ ticket_tier_id: 'general', quantity: 1, unit_price_bs: 360.0 }],
        buyer_pii: {
          full_name: 'Ana Sofía Morales',
          national_id: 'V-29111222',
          phone_number: '+584141112233',
          email: 'ana.resiliente@dominio.com',
        },
        telemetry: {
          dwell_time: 26000,
          scroll_depth: 84,
          checkout_fill_time_ms: 8200,
          keystroke_dynamics: {
            avg_flight_time_ms: 115,
            cursor_linearity_index: 0.25,
          },
          copy_paste_flag: false,
          tab_switch_count: 0,
          device_fingerprint: 'dfp_smtp_resilience',
        },
      });
    assert.strictEqual(authRes.status, 201);

    const whPayload = {
      event_type: 'payment.captured',
      order_id: authRes.body.order_id,
      payment_reference: '0055443322',
      amount_bs: authRes.body.amount_bs,
      iso8583_settlement: {
        mti: '0200',
        de37_rrn: authRes.body.iso8583_trace.de37_rrn,
        de39_response_code: '00',
      },
      timestamp: clock.toISOString(),
    };
    const rawBody = JSON.stringify(whPayload);
    const sig = resilientContainer.cryptoService.generateWebhookSignature(rawBody);

    const whRes = await request(resilientApp)
      .post('/api/v1/webhooks/pago-movil')
      .set('X-Signature', sig)
      .set('Content-Type', 'application/json')
      .send(rawBody);

    assert.strictEqual(whRes.status, 200);
    assert.strictEqual(whRes.body.status, 'captured');
    assert.strictEqual(
      resilientContainer.orderRepo.findById(authRes.body.order_id)?.status,
      'SETTLED'
    );
    const tickets = resilientContainer.ticketRepo.findByOrderId(
      authRes.body.order_id
    );
    assert.strictEqual(tickets.length, 1);
    assert.strictEqual(tickets[0].status, 'ACTIVE');
  });

  it('permite reenvío 200 en órdenes SETTLED y RECONCILED, soporta modo SMTP_LIVE y devuelve correo enmascarado', async () => {
    const order = await createAuthorizedOrder(
      'idemp-email-resend-1',
      'custom.buyer@dominio.com'
    );
    const whRes = await settleOrderViaWebhook(
      order.order_id,
      order.iso8583_trace.de37_rrn,
      order.amount_bs,
      '0066778899'
    );
    assert.strictEqual(whRes.status, 200);

    clock.advanceSeconds(15);
    const resendSettledRes = await request(app)
      .post(`/api/v1/orders/${order.order_id}/resend-email`)
      .set('X-VelozTix-API-Key', testConfig.apiKey);

    assert.strictEqual(resendSettledRes.status, 200);
    assert.strictEqual(resendSettledRes.body.status, 'dispatched');
    assert.strictEqual(resendSettledRes.body.order_id, order.order_id);
    assert.strictEqual(resendSettledRes.body.masked_email, 'cu***@dominio.com');
    assert.strictEqual(
      resendSettledRes.body.dispatch_mode,
      EMAIL_SIMULATED_MODE
    );
    assert.strictEqual(
      resendSettledRes.body.dispatched_at_utc,
      '2026-12-11T14:00:15.000Z'
    );
    assert.ok(resendSettledRes.body.audit_trace_id.startsWith('aud_eml_'));

    // Conciliar a RECONCILED y verificar reenvío exitoso también en RECONCILED
    const recRes = await request(app)
      .post('/api/v1/settlements/reconcile')
      .send({
        merchant_id: 'MRC_UCAB_00129',
        external_report: [
          {
            order_id: order.order_id,
            merchant_id: 'MRC_UCAB_00129',
            payment_reference: '0066778899',
            de37_rrn: order.iso8583_trace.de37_rrn,
            amount_bs: order.amount_bs,
            status: 'SETTLED',
            paid_at: clock.toISOString(),
          },
        ],
      });
    assert.strictEqual(recRes.status, 200);
    assert.strictEqual(
      container.orderRepo.findById(order.order_id)?.status,
      'RECONCILED'
    );

    const resendReconciledRes = await request(app)
      .post(`/api/v1/orders/${order.order_id}/resend-email`)
      .set('Authorization', `Bearer ${testConfig.bearerToken}`);

    assert.strictEqual(resendReconciledRes.status, 200);
    assert.strictEqual(resendReconciledRes.body.masked_email, 'cu***@dominio.com');

    // Verificar SMTP_LIVE con transporte inyectado
    const capturedMails: Array<{ message: SmtpMessagePayload; smtp: SmtpConfig }> =
      [];
    const liveTransport: ISmtpTransport = {
      async sendMail(message, smtp) {
        capturedMails.push({ message, smtp });
      },
    };
    const liveConfig: AppConfig = {
      ...testConfig,
      smtp: {
        host: 'smtp.veloztix.test',
        port: 587,
        user: 'noreply@veloztix.test',
        pass: 'smtp-live-secret',
      },
    };
    const liveContainer = createContainer(db, liveConfig, clock, {
      startAutoSweep: false,
      smtpTransport: liveTransport,
    });
    const liveApp = createApp(liveContainer);

    const liveRes = await request(liveApp)
      .post(`/api/v1/orders/${order.order_id}/resend-email`)
      .set('X-VelozTix-API-Key', liveConfig.apiKey);

    assert.strictEqual(liveRes.status, 200);
    assert.strictEqual(liveRes.body.dispatch_mode, EMAIL_LIVE_MODE);
    assert.strictEqual(capturedMails.length, 1);

    const sent = capturedMails[0].message;
    const expectedFilename = `Entrada-VelozTix-${order.order_id}.png`;
    assert.strictEqual(sent.to, 'custom.buyer@dominio.com');
    assert.strictEqual(sent.summary.quantity, 2);
    assert.strictEqual(sent.summary.buyer_name, 'Carlos Eduardo Pérez');
    assert.strictEqual(sent.ticketCardFilename, expectedFilename);

    // Saludo personalizado, lugar sin truncar y cédula enmascarada en HTML y texto
    assert.ok(sent.htmlBody.includes('Hola, Carlos Eduardo Pérez'));
    assert.ok(sent.textBody.includes('Hola, Carlos Eduardo Pérez'));
    assert.ok(sent.htmlBody.includes('Centro Cultural Campus Montalbán, Caracas'));
    assert.ok(sent.htmlBody.includes('Doc: V-28.***.789'));
    assert.ok(sent.htmlBody.includes('src="cid:veloztix-ticket-qr"'));

    // Nunca exponer el string JWT crudo como texto visible en el correo
    assert.strictEqual(sent.htmlBody.includes(sent.summary.ticket_qr_jwt), false);
    assert.strictEqual(sent.textBody.includes(sent.summary.ticket_qr_jwt), false);
    assert.strictEqual(sent.rawMime.includes(sent.summary.ticket_qr_jwt), false);
    assert.strictEqual(sent.htmlBody.includes('Token QR JWT'), false);

    // Estructura MIME compatible con Gmail (multipart/mixed + multipart/related + CID + adjunto PNG)
    assert.ok(sent.rawMime.includes('Content-Type: multipart/mixed;'));
    assert.ok(sent.rawMime.includes('Content-Type: multipart/related;'));
    assert.ok(sent.rawMime.includes('Content-Type: multipart/alternative;'));
    assert.ok(sent.rawMime.includes('Content-ID: <veloztix-ticket-qr>'));
    assert.ok(
      sent.rawMime.includes(
        `Content-Disposition: attachment; filename="${expectedFilename}"`
      )
    );
    assert.ok(sent.rawMime.includes(`Content-Type: image/png; name="${expectedFilename}"`));

    // Cabecera PNG válida en ambas imágenes generadas en servidor
    const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.ok(sent.inlineQrPng.subarray(0, 8).equals(pngSignature));
    assert.ok(sent.ticketCardPng.subarray(0, 8).equals(pngSignature));

    // AUDIT_LEDGER continúa 100% libre de PII tras envío personalizado
    const liveAudits = liveContainer.auditRepo.findByOrderId(order.order_id);
    assert.strictEqual(
      JSON.stringify(liveAudits).includes('custom.buyer@dominio.com'),
      false
    );
    assert.strictEqual(
      JSON.stringify(liveAudits).includes('Carlos Eduardo Pérez'),
      false
    );
  });

  it('rechaza con 409 órdenes no pagadas (AUTHORIZED), revertidas (REVERSED) o con boletos REVOKED, y 404/401 según corresponda', async () => {
    // 1. Sin credenciales -> 401
    const unauthRes = await request(app).post(
      '/api/v1/orders/ord_vz_12345678/resend-email'
    );
    assert.strictEqual(unauthRes.status, 401);

    // 2. Orden inexistente -> 404
    const notFoundRes = await request(app)
      .post('/api/v1/orders/ord_vz_inexistente/resend-email')
      .set('X-VelozTix-API-Key', testConfig.apiKey);
    assert.strictEqual(notFoundRes.status, 404);

    // 3. Orden pendiente (AUTHORIZED) -> 409
    const pendingOrder = await createAuthorizedOrder('idemp-email-pending-409');
    const pendingRes = await request(app)
      .post(`/api/v1/orders/${pendingOrder.order_id}/resend-email`)
      .set('X-VelozTix-API-Key', testConfig.apiKey);
    assert.strictEqual(pendingRes.status, 409);
    assert.strictEqual(pendingRes.body.error_code, 'ORDER_NOT_ELIGIBLE');

    // 4. Orden liquidada pero con boletos REVOKED -> 409
    const settledOrder = await createAuthorizedOrder('idemp-email-revoked-409');
    const whRes = await settleOrderViaWebhook(
      settledOrder.order_id,
      settledOrder.iso8583_trace.de37_rrn,
      settledOrder.amount_bs,
      '0011223344'
    );
    assert.strictEqual(whRes.status, 200);

    const tickets = container.ticketRepo.findByOrderId(settledOrder.order_id);
    for (const t of tickets) {
      container.ticketRepo.updateStatus(t.ticket_id, 'REVOKED', null);
    }

    const revokedTicketRes = await request(app)
      .post(`/api/v1/orders/${settledOrder.order_id}/resend-email`)
      .set('X-VelozTix-API-Key', testConfig.apiKey);
    assert.strictEqual(revokedTicketRes.status, 409);
    assert.strictEqual(revokedTicketRes.body.error_code, 'TICKET_REVOKED');

    // 5. Orden REVERSED -> 409
    const reversedOrder = await createAuthorizedOrder('idemp-email-reversed-409');
    container.orderRepo.updateStatus(
      reversedOrder.order_id,
      'REVERSED',
      null,
      clock.toISOString()
    );
    const reversedRes = await request(app)
      .post(`/api/v1/orders/${reversedOrder.order_id}/resend-email`)
      .set('X-VelozTix-API-Key', testConfig.apiKey);
    assert.strictEqual(reversedRes.status, 409);
    assert.strictEqual(reversedRes.body.error_code, 'ORDER_NOT_ELIGIBLE');
  });

  it('aplica rate limiting en POST /api/v1/orders/:order_id/resend-email devolviendo 429 ante abuso', async () => {
    const order = await createAuthorizedOrder('idemp-email-ratelimit');
    const whRes = await settleOrderViaWebhook(
      order.order_id,
      order.iso8583_trace.de37_rrn,
      order.amount_bs,
      '0033221100'
    );
    assert.strictEqual(whRes.status, 200);

    const rateLimitedApp = createApp(container, {
      rateLimitOverride: {
        disabled: false,
        windowMs: 60_000,
        resendEmailMax: 2,
      },
    });

    const r1 = await request(rateLimitedApp)
      .post(`/api/v1/orders/${order.order_id}/resend-email`)
      .set('X-VelozTix-API-Key', testConfig.apiKey);
    const r2 = await request(rateLimitedApp)
      .post(`/api/v1/orders/${order.order_id}/resend-email`)
      .set('X-VelozTix-API-Key', testConfig.apiKey);
    const r3 = await request(rateLimitedApp)
      .post(`/api/v1/orders/${order.order_id}/resend-email`)
      .set('X-VelozTix-API-Key', testConfig.apiKey);

    assert.strictEqual(r1.status, 200);
    assert.strictEqual(r2.status, 200);
    assert.strictEqual(r3.status, 429);
    assert.strictEqual(r3.body.error_code, 'RATE_LIMIT_EXCEEDED');
  });

  it('migra de forma idempotente AUDIT_LEDGER y BUYERS_PII_VAULT heredados preservando inmutabilidad', () => {
    const legacyDb = new DatabaseSync(':memory:');
    legacyDb.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE BUYERS_PII_VAULT (
        customer_hash TEXT PRIMARY KEY,
        encrypted_dni TEXT NOT NULL,
        encrypted_phone TEXT NOT NULL,
        encrypted_email TEXT NOT NULL,
        phone_masked TEXT NOT NULL,
        dni_masked TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE EVENTS (event_id TEXT PRIMARY KEY);
      CREATE TABLE TELEMETRY_SESSIONS (session_id TEXT PRIMARY KEY);
      CREATE TABLE ORDERS (order_id TEXT PRIMARY KEY);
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
      INSERT INTO TELEMETRY_SESSIONS VALUES ('ses_legacy_1');
      INSERT INTO ORDERS VALUES ('ord_legacy_1');
      INSERT INTO AUDIT_LEDGER VALUES ('aud_legacy_1', 'ord_legacy_1', 'ses_legacy_1', 'chash_1', 'CAPTURED', '0200', '111111', '222222222222', '00', '{}', '2026-12-01T00:00:00Z');
    `);

    ensureVaultFullNameColumn(legacyDb);
    ensureAuditLedgerEventTypes(legacyDb);

    const vaultCols = legacyDb
      .prepare('PRAGMA table_info(BUYERS_PII_VAULT)')
      .all() as Array<{ name: string }>;
    assert.ok(vaultCols.some((c) => c.name === 'encrypted_full_name'));

    // Debe permitir insertar TICKET_EMAIL_DISPATCHED y mantener la fila previa
    legacyDb
      .prepare(
        `INSERT INTO AUDIT_LEDGER VALUES ('aud_eml_1', 'ord_legacy_1', 'ses_legacy_1', 'chash_1', 'TICKET_EMAIL_DISPATCHED', '0200', '111111', '222222222222', '00', '{}', '2026-12-11T00:00:00Z')`
      )
      .run();

    const countRow = legacyDb
      .prepare('SELECT COUNT(*) AS cnt FROM AUDIT_LEDGER')
      .get() as { cnt: number };
    assert.strictEqual(countRow.cnt, 2);

    // Los triggers de inmutabilidad deben seguir prohibiendo UPDATE/DELETE
    assert.throws(() => {
      legacyDb
        .prepare("UPDATE AUDIT_LEDGER SET event_type = 'ANOMALY' WHERE audit_trace_id = 'aud_eml_1'")
        .run();
    }, /immutable/i);
  });
});
