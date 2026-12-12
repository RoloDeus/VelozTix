import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createDatabaseConnection } from '../src/db/connection.js';
import { runSeed } from '../src/db/seed.js';
import { createContainer } from '../src/container.js';
import { createApp } from '../src/app.js';
import { SystemClock } from '../src/services/clock.js';
import { AppConfig } from '../src/config/env.js';
//...me paso algo parecido devsecoops.yml, toque algo y exploto 🗿🗿🗿🗿🗿
describe('VelozTix Security DAST Suite - Controles Dinámicos HTTP (Equipo 3)', () => {
  let server: http.Server | null = null;
  let baseUrl = '';
  let apiKey = process.env.API_KEY || 'dast_sandbox_api_key_2026';
  let webhookSecret =
    process.env.WEBHOOK_HMAC_SECRET ||
    process.env.WEBHOOK_SECRET ||
    'dast_sandbox_webhook_hmac_secret_2026';
  let adminToken = process.env.ADMIN_INTERNAL_TOKEN || '';

  before(async () => {
    if (process.env.DAST_TARGET_URL) {
      baseUrl = process.env.DAST_TARGET_URL.replace(/\/$/, '');
      apiKey = process.env.API_KEY || 'test_api_key_ucab_2026';
      webhookSecret =
        process.env.WEBHOOK_HMAC_SECRET ||
        process.env.WEBHOOK_SECRET ||
        'sandbox_webhook_hmac_secret_2026';
      return;
    }

    const db: DatabaseSync = createDatabaseConnection(':memory:');
    const clock = new SystemClock();
    const dastConfig: AppConfig = {
      port: 0,
      host: '127.0.0.1',
      nodeEnv: 'test',
      bcvExchangeRate: 55.0,
      privacySalt: 'dast_sandbox_salt_2026',
      vaultMasterKey: Buffer.from(
        '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        'hex'
      ),
      jwtHmacSecret: 'dast_sandbox_jwt_secret_2026',
      webhookSecret,
      dbPath: ':memory:',
      apiKey,
      bearerToken: 'dast_sandbox_bearer_token_2026',
      adminInternalToken: adminToken || (adminToken = crypto.randomBytes(24).toString('hex')),
      corsOrigins: ['http://localhost:5173', 'http://127.0.0.1:5173'],
      adminAllowedOrigins: ['http://localhost:5174', 'http://127.0.0.1:5174'],
    };

    const container = createContainer(db, dastConfig, clock, {
      startAutoSweep: false,
    });
    runSeed(db, container.redis);
    const app = createApp(container);
    server = http.createServer(app);

    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve());
    });

    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
    }
  });

  it('DAST-01: Expone cabeceras defensivas obligatorias y oculta X-Powered-By en health y 404', async () => {
    for (const path of ['/health', '/api/v1/health', '/api/v1/nonexistent-dast-route']) {
      const res = await fetch(`${baseUrl}${path}`);
      assert.strictEqual(res.headers.get('x-powered-by'), null);
      assert.strictEqual(res.headers.get('x-frame-options'), 'DENY');
      assert.strictEqual(res.headers.get('x-content-type-options'), 'nosniff');
      assert.ok(res.headers.get('strict-transport-security'));
      assert.ok(res.headers.get('content-security-policy'));
      assert.strictEqual(res.headers.get('referrer-policy'), 'no-referrer');
      assert.ok((res.headers.get('cache-control') || '').includes('no-store'));

      if (path.includes('nonexistent')) {
        assert.strictEqual(res.status, 404);
        const body = (await res.json()) as any;
        assert.strictEqual(body.error_code, 'NOT_FOUND');
      } else {
        assert.strictEqual(res.status, 200);
        const body = (await res.json()) as any;
        assert.strictEqual(body.status, 'OK');
        assert.strictEqual(body.ttl_seconds, 300);
      }
    }
  });

  it('DAST-02: Rechaza con 401 UNAUTHORIZED peticiones sin API Key o con llave falsa larga', async () => {
    const sampleBody = JSON.stringify({ event_id: 'evt-cyberfest-26' });

    const resMissing = await fetch(`${baseUrl}/api/v1/orders/authorize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
      body: sampleBody,
    });
    assert.strictEqual(resMissing.status, 401);

    const resFakeKey = await fetch(`${baseUrl}/api/v1/orders/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': crypto.randomUUID(),
        'X-VelozTix-API-Key': 'invalid_long_attacker_key_999999999999',
      },
      body: sampleBody,
    });
    assert.strictEqual(resFakeKey.status, 401);
    const body = (await resFakeKey.json()) as any;
    assert.strictEqual(body.error_code, 'UNAUTHORIZED');
  });

  it('DAST-03: Rechaza con 401 INVALID_SIGNATURE webhooks sin firma X-Signature o con firma corrupta', async () => {
    const payload = JSON.stringify({
      event_type: 'payment.captured',
      order_id: 'ord_dast_fake_001',
      payment_reference: '0011223344',
      amount_bs: 360.0,
      iso8583_settlement: { mti: '0200', de37_rrn: '0011223344', de39_response_code: '00' },
      timestamp: new Date().toISOString(),
    });

    const resMissing = await fetch(`${baseUrl}/api/v1/webhooks/pago-movil`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    });
    assert.strictEqual(resMissing.status, 401);
    assert.strictEqual(((await resMissing.json()) as any).error_code, 'INVALID_SIGNATURE');

    const resCorrupt = await fetch(`${baseUrl}/api/v1/webhooks/pago-movil`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Signature': 'deadbeef'.repeat(8),
      },
      body: payload,
    });
    assert.strictEqual(resCorrupt.status, 401);
    assert.strictEqual(((await resCorrupt.json()) as any).error_code, 'INVALID_SIGNATURE');
  });

  it('DAST-04: Bloquea telemetría de bot/scalper con 403 REJECT_BOT manteniendo stock intacto', async () => {
    const eventsBefore = (await (await fetch(`${baseUrl}/api/v1/events`)).json()) as any[];
    const targetBefore = eventsBefore.find((e) => e.event_id === 'evt-neon-rave');
    assert.ok(targetBefore);

    const res = await fetch(`${baseUrl}/api/v1/orders/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-VelozTix-API-Key': apiKey,
        'Idempotency-Key': `dast-bot-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        event_id: 'evt-neon-rave',
        items: [{ ticket_tier_id: 'vip', quantity: 4, unit_price_bs: 450.0 }],
        buyer_pii: {
          national_id: 'V-29001002',
          phone_number: '+584140001002',
          email: 'dast_bot@example.invalid',
        },
        telemetry: {
          dwell_time: 250,
          scroll_depth: 2,
          checkout_fill_time_ms: 190,
          keystroke_dynamics: { avg_flight_time_ms: 5, cursor_linearity_index: 0.99 },
          copy_paste_flag: true,
          tab_switch_count: 4,
          device_fingerprint: 'dfp_dast_bot',
        },
      }),
    });

    assert.strictEqual(res.status, 403);
    const body = (await res.json()) as any;
    assert.strictEqual(body.verdict, 'REJECT_BOT');

    const eventsAfter = (await (await fetch(`${baseUrl}/api/v1/events`)).json()) as any[];
    const targetAfter = eventsAfter.find((e) => e.event_id === 'evt-neon-rave');
    assert.strictEqual(targetAfter.available_stock, targetBefore.available_stock);
  });

  it('DAST-05: Rechaza manipulación de precios (Anti-Price Tampering) con 400 PRICE_TAMPERING_DETECTED', async () => {
    const res = await fetch(`${baseUrl}/api/v1/orders/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-VelozTix-API-Key': apiKey,
        'Idempotency-Key': `dast-tamper-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        event_id: 'evt-cyberfest-26',
        items: [{ ticket_tier_id: 'general', quantity: 1, unit_price_bs: 1.0 }],
        buyer_pii: {
          national_id: 'V-28000111',
          phone_number: '+584140001111',
          email: 'tamper@ucab.edu.ve',
        },
        telemetry: {
          dwell_time: 20000,
          scroll_depth: 80,
          checkout_fill_time_ms: 7500,
          keystroke_dynamics: { avg_flight_time_ms: 115, cursor_linearity_index: 0.25 },
          copy_paste_flag: false,
          tab_switch_count: 0,
          device_fingerprint: 'dfp_dast_tamper',
        },
      }),
    });

    assert.strictEqual(res.status, 400);
    const body = (await res.json()) as any;
    assert.strictEqual(body.error_code, 'PRICE_TAMPERING_DETECTED');
  });

  it('DAST-06: Resiliencia ante SQLi, XSS y JSON corrupto sin filtrar stack traces ni errores SQLite', async () => {
    // A) SQL Injection en parámetro de ruta
    const sqliStatusRes = await fetch(
      `${baseUrl}/api/v1/orders/${encodeURIComponent("' OR '1'='1")}/status`,
      { headers: { 'X-VelozTix-API-Key': apiKey } }
    );
    assert.strictEqual(sqliStatusRes.status, 400);
    const sqliStatusText = await sqliStatusRes.text();
    assert.doesNotMatch(sqliStatusText, /SQLITE|stack|node_modules|at\s+\w+/i);

    // B) SQL Injection en event_id
    const sqliOrderRes = await fetch(`${baseUrl}/api/v1/orders/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-VelozTix-API-Key': apiKey,
        'Idempotency-Key': `dast-sqli-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        event_id: "evt-cyberfest-26' OR 1=1--",
        items: [{ ticket_tier_id: 'general', quantity: 1, unit_price_bs: 360.0 }],
        buyer_pii: {
          national_id: 'V-26000001',
          phone_number: '+584140000001',
          email: 'sqli@ucab.edu.ve',
        },
        telemetry: {
          dwell_time: 18000,
          scroll_depth: 75,
          checkout_fill_time_ms: 6000,
          keystroke_dynamics: { avg_flight_time_ms: 110, cursor_linearity_index: 0.25 },
          copy_paste_flag: false,
          tab_switch_count: 0,
          device_fingerprint: 'dfp_sqli',
        },
      }),
    });
    assert.strictEqual(sqliOrderRes.status, 404);
    const sqliOrderText = await sqliOrderRes.text();
    assert.doesNotMatch(sqliOrderText, /SQLITE|SELECT|stack/i);

    // C) Payload XSS en campos del comprador
    const xssRes = await fetch(`${baseUrl}/api/v1/orders/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-VelozTix-API-Key': apiKey,
        'Idempotency-Key': `dast-xss-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        event_id: 'evt-cyberfest-26',
        items: [{ ticket_tier_id: 'general', quantity: 1, unit_price_bs: 360.0 }],
        buyer_pii: {
          national_id: '<script>alert(1)</script>',
          phone_number: '+584140000002',
          email: 'xss@ucab.edu.ve',
        },
        telemetry: {
          dwell_time: 18000,
          scroll_depth: 75,
          checkout_fill_time_ms: 6000,
          keystroke_dynamics: { avg_flight_time_ms: 110, cursor_linearity_index: 0.25 },
          copy_paste_flag: false,
          tab_switch_count: 0,
          device_fingerprint: 'dfp_xss',
        },
      }),
    });
    assert.strictEqual(xssRes.status, 400);
    const xssText = await xssRes.text();
    assert.strictEqual(xssText.includes('<script>'), false);

    // D) JSON malformado
    const badJsonRes = await fetch(`${baseUrl}/api/v1/orders/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-VelozTix-API-Key': apiKey,
        'Idempotency-Key': `dast-badjson-${crypto.randomUUID()}`,
      },
      body: '{"event_id": "evt-cyberfest-26", "broken": ',
    });
    assert.strictEqual(badJsonRes.status, 400);
    const badJsonBody = (await badJsonRes.json()) as any;
    assert.strictEqual(badJsonBody.error_code, 'INVALID_JSON');
    assert.strictEqual(badJsonBody.details, undefined);
  });

  it('DAST-07: Cero exposición de ticket_qr mientras la orden permanece en AUTHORIZED y cero PII en JSON', async () => {
    const authRes = await fetch(`${baseUrl}/api/v1/orders/authorize`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-VelozTix-API-Key': apiKey,
        'Idempotency-Key': `dast-qr-zero-${crypto.randomUUID()}`,
      },
      body: JSON.stringify({
        event_id: 'evt-cyberfest-26',
        items: [{ ticket_tier_id: 'general', quantity: 1, unit_price_bs: 360.0 }],
        buyer_pii: {
          national_id: 'V-25999111',
          phone_number: '+584149991111',
          email: 'dast_privacidad@ucab.edu.ve',
        },
        telemetry: {
          dwell_time: 26000,
          scroll_depth: 85,
          checkout_fill_time_ms: 8200,
          keystroke_dynamics: { avg_flight_time_ms: 118, cursor_linearity_index: 0.22 },
          copy_paste_flag: false,
          tab_switch_count: 0,
          device_fingerprint: 'dfp_dast_organic',
        },
      }),
    });

    assert.strictEqual(authRes.status, 201);
    const authData = (await authRes.json()) as any;
    assert.strictEqual(authData.status, 'AUTHORIZED');

    const statusRes = await fetch(
      `${baseUrl}/api/v1/orders/${authData.order_id}/status`,
      { headers: { 'X-VelozTix-API-Key': apiKey } }
    );
    assert.strictEqual(statusRes.status, 200);
    const statusText = await statusRes.text();
    const statusData = JSON.parse(statusText);

    assert.strictEqual(statusData.status, 'AUTHORIZED');
    assert.strictEqual(statusData.ticket_qr, null);
    assert.strictEqual(statusText.includes('V-25999111'), false);
    assert.strictEqual(statusText.includes('dast_privacidad@ucab.edu.ve'), false);
  });

  it('DAST-08: Rechaza con HTTP 400 (INVALID_FULL_NAME) payloads XSS, SQLi, control y Formula/CSV Injection en full_name sin filtrar stack traces ni insertar PII', async () => {
    const eventsBefore = (await (await fetch(`${baseUrl}/api/v1/events`)).json()) as any[];
    const targetBefore = eventsBefore.find((e) => e.event_id === 'evt-cyberfest-26');
    const ordersBefore = (await (await fetch(`${baseUrl}/api/v1/orders`)).json()) as any[];

    const maliciousFullNames = [
      '<script>alert(1)</script> Perez',
      '<img src=x onerror=alert(1)> Gomez',
      "Juan' OR '1'='1",
      'Pedro; DROP TABLE ORDERS;--',
      '=CMD|\' /C calc\'!A0',
      '=HYPERLINK("http://evil") Perez',
      '+CMD|calc Perez',
      '@SUM(1+1) Perez',
      'Maria\r\nInjected Header',
    ];

    for (let i = 0; i < maliciousFullNames.length; i += 1) {
      const payloadName = maliciousFullNames[i];
      const res = await fetch(`${baseUrl}/api/v1/orders/authorize`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-VelozTix-API-Key': apiKey,
          'Idempotency-Key': `dast-fullname-${i}-${crypto.randomUUID()}`,
        },
        body: JSON.stringify({
          event_id: 'evt-cyberfest-26',
          items: [{ ticket_tier_id: 'general', quantity: 1, unit_price_bs: 360.0 }],
          buyer_pii: {
            full_name: payloadName,
            national_id: `V-2910010${i}`,
            phone_number: `+58414100100${i}`,
            email: `dast08_${i}@ucab.edu.ve`,
          },
          telemetry: {
            dwell_time: 22000,
            scroll_depth: 80,
            checkout_fill_time_ms: 7800,
            keystroke_dynamics: { avg_flight_time_ms: 112, cursor_linearity_index: 0.25 },
            copy_paste_flag: false,
            tab_switch_count: 0,
            device_fingerprint: 'dfp_dast08',
          },
        }),
      });

      assert.strictEqual(res.status, 400, `Payload no rechazado con 400: ${payloadName}`);
      const rawText = await res.text();
      assert.doesNotMatch(rawText, /SQLITE|stack|node_modules|at\s+\w+/i);
      assert.strictEqual(rawText.includes('<script>'), false);
      assert.strictEqual(rawText.includes('<img'), false);
      const parsed = JSON.parse(rawText);
      assert.strictEqual(parsed.error_code, 'INVALID_FULL_NAME');
      assert.ok(parsed.correlation_id);
    }

    const eventsAfter = (await (await fetch(`${baseUrl}/api/v1/events`)).json()) as any[];
    const targetAfter = eventsAfter.find((e) => e.event_id === 'evt-cyberfest-26');
    const ordersAfter = (await (await fetch(`${baseUrl}/api/v1/orders`)).json()) as any[];

    assert.strictEqual(targetAfter.available_stock, targetBefore.available_stock);
    assert.strictEqual(ordersAfter.length, ordersBefore.length);
  });

  it('DAST-09: Aplica RBAC fail-closed (401/403) y aislamiento estricto CORS (:5174 permitido vs :5173 bloqueado) en /api/v1/admin/*', async () => {
    // 1. Sin X-Admin-Token -> 401 ADMIN_UNAUTHORIZED con correlation_id y sin stack trace
    for (const adminPath of [
      '/api/v1/admin/overview',
      '/api/v1/admin/merchants',
      '/api/v1/admin/events',
    ]) {
      const noTokenRes = await fetch(`${baseUrl}${adminPath}`);
      assert.strictEqual(noTokenRes.status, 401);
      const noTokenRaw = await noTokenRes.text();
      assert.doesNotMatch(noTokenRaw, /SQLITE|stack|node_modules|at\s+\w+/i);
      const noTokenJson = JSON.parse(noTokenRaw);
      assert.strictEqual(noTokenJson.error_code, 'ADMIN_UNAUTHORIZED');
      assert.ok(noTokenJson.correlation_id);
    }

    // 2. X-Admin-Token inválido -> 401 ADMIN_UNAUTHORIZED
    const badTokenRes = await fetch(`${baseUrl}/api/v1/admin/overview`, {
      headers: { 'X-Admin-Token': 'invalid-admin-token-dast' },
    });
    assert.strictEqual(badTokenRes.status, 401);
    const badTokenJson = (await badTokenRes.json()) as { error_code: string };
    assert.strictEqual(badTokenJson.error_code, 'ADMIN_UNAUTHORIZED');

    // 3. Aislamiento CORS: portal comprador (:5173) bloqueado en preflight OPTIONS (GET y PATCH) y GET
    const buyerPreflight = await fetch(`${baseUrl}/api/v1/admin/overview`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5173',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'X-Admin-Token',
      },
    });
    assert.strictEqual(buyerPreflight.headers.get('access-control-allow-origin'), null);

    const buyerPatchPreflight = await fetch(
      `${baseUrl}/api/v1/admin/merchants/MRC_UCAB_00129/commission`,
      {
        method: 'OPTIONS',
        headers: {
          Origin: 'http://localhost:5173',
          'Access-Control-Request-Method': 'PATCH',
          'Access-Control-Request-Headers': 'X-Admin-Token, Content-Type',
        },
      }
    );
    assert.strictEqual(
      buyerPatchPreflight.headers.get('access-control-allow-origin'),
      null
    );

    const buyerGet = await fetch(`${baseUrl}/api/v1/admin/overview`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    assert.strictEqual(buyerGet.headers.get('access-control-allow-origin'), null);

    // 4. Preflight CORS desde consola administrativa (:5174) -> permitido (GET y PATCH)
    const adminPreflight = await fetch(`${baseUrl}/api/v1/admin/overview`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:5174',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'X-Admin-Token',
      },
    });
    assert.strictEqual(
      adminPreflight.headers.get('access-control-allow-origin'),
      'http://localhost:5174'
    );

    const adminPatchPreflight = await fetch(
      `${baseUrl}/api/v1/admin/merchants/MRC_UCAB_00129/commission`,
      {
        method: 'OPTIONS',
        headers: {
          Origin: 'http://localhost:5174',
          'Access-Control-Request-Method': 'PATCH',
          'Access-Control-Request-Headers': 'X-Admin-Token, Content-Type',
        },
      }
    );
    assert.strictEqual(
      adminPatchPreflight.headers.get('access-control-allow-origin'),
      'http://localhost:5174'
    );

    // 5. Cuando el token efímero/sandbox es conocido en esta ejecución, verificar 403 AUDITOR y 200 SUPER_ADMIN
    if (adminToken) {
      const forbiddenRes = await fetch(`${baseUrl}/api/v1/admin/hitl/review`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Token': adminToken,
          'X-Admin-Role': 'AUDITOR',
        },
        body: JSON.stringify({
          session_id: 'ses_dast09',
          decision: 'CONFIRMED_BOT',
        }),
      });
      assert.strictEqual(forbiddenRes.status, 403);
      const forbiddenJson = (await forbiddenRes.json()) as { error_code: string };
      assert.strictEqual(forbiddenJson.error_code, 'ADMIN_FORBIDDEN');

      const okRes = await fetch(`${baseUrl}/api/v1/admin/overview`, {
        headers: {
          Origin: 'http://localhost:5174',
          'X-Admin-Token': adminToken,
        },
      });
      assert.strictEqual(okRes.status, 200);
      assert.strictEqual(
        okRes.headers.get('access-control-allow-origin'),
        'http://localhost:5174'
      );

      // 6. Exportación RegTech CSV en vivo: 200 OK, marca sandbox InstaWeb y sello SHA-256 íntegro
      const regtechCsvRes = await fetch(
        `${baseUrl}/api/v1/admin/regtech/report?format=csv`,
        {
          headers: {
            Origin: 'http://localhost:5174',
            'X-Admin-Token': adminToken,
          },
        }
      );
      assert.strictEqual(regtechCsvRes.status, 200);
      assert.match(regtechCsvRes.headers.get('content-type') || '', /text\/csv/i);
      assert.strictEqual(
        regtechCsvRes.headers.get('x-gateway-mode'),
        '[SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]'
      );
      const csvText = await regtechCsvRes.text();
      const expectedSha256 = crypto
        .createHash('sha256')
        .update(csvText, 'utf8')
        .digest('hex');
      assert.strictEqual(
        regtechCsvRes.headers.get('x-report-sha256'),
        expectedSha256
      );
    }
  });
});
