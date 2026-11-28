import express, { Express, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import { AppContainer } from './container.js';
import { createOrdersRouter } from './routes/orders.routes.js';
import { createWebhooksRouter } from './routes/webhooks.routes.js';
import { createMerchantRouter } from './routes/merchant.routes.js';
import { createSandboxRouter } from './routes/sandbox.routes.js';
import { errorHandler } from './middlewares/error.middleware.js';

// Extend Express Request type to include rawBody
declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer;
    }
  }
}

const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'http://localhost:8000',
  'http://127.0.0.1:8000',
];

export function createApp(container: AppContainer): Express {
  const app = express();

  // 0. Hardening: Disable X-Powered-By & Apply Defensive HTTP Security Headers
  app.disable('x-powered-by');
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    );
    res.setHeader(
      'Strict-Transport-Security',
      'max-age=63072000; includeSubDomains; preload'
    );
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader(
      'Permissions-Policy',
      'camera=(), microphone=(), geolocation=(), payment=()'
    );
    res.setHeader(
      'Cache-Control',
      'no-store, no-cache, must-revalidate, proxy-revalidate'
    );
    res.setHeader('Pragma', 'no-cache');
    next();
  });

  // 1. Restricted CORS Middleware
  const allowedOrigins = new Set(
    container.config.corsOrigins && container.config.corsOrigins.length > 0
      ? container.config.corsOrigins
      : DEFAULT_ALLOWED_ORIGINS
  );

  app.use(
    cors({
      origin(origin, callback) {
        if (!origin || allowedOrigins.has(origin)) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      methods: ['GET', 'POST', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-VelozTix-API-Key',
        'Idempotency-Key',
        'X-Idempotency-Key',
        'X-Signature',
        'X-Request-Timestamp',
        'X-Nonce',
        'X-Client-Signature',
        'X-Correlation-ID',
      ],
    })
  );

  // 2. Directiva Operativa 1: Configure express.json with verify to capture intact rawBody
  app.use(
    express.json({
      limit: '100kb',
      verify: (req: any, _res, buf: Buffer) => {
        req.rawBody = buf;
      },
    })
  );

  const buildHealthPayload = () => ({
    status: 'OK',
    service: 'VelozTix Core - Backend Merchant & Ticketing Mediator API',
    version: '1.0.0',
    gateway_mode: '[SIMULADO - SANDBOX ACADÉMICO INSTAPAGO]',
    ttl_seconds: 300,
    compliance: 'SUDEBAN Res. 641.10 / Res. 001-21 & PCI-DSS v4.0',
    timestamp: container.clock.toISOString(),
  });

  // Root & Health check endpoints
  app.get('/', (_req, res) => {
    res.status(200).json(buildHealthPayload());
  });

  app.get('/health', (_req, res) => {
    res.status(200).json(buildHealthPayload());
  });

  app.get('/api/v1/health', (_req, res) => {
    res.status(200).json(buildHealthPayload());
  });

  // Root endpoint simulado para reporte de conciliación InstaPago (GET /settlements/report).
  // [SIMULADO - SANDBOX ACADÉMICO INSTAPAGO], sin endpoints privados de la API real.
  app.get('/settlements/report', (req, res) => {
    const merchantId = (req.query.merchant_id as string) || undefined;
    res.json(container.externalMockService.getReport(merchantId));
  });

  // 3. Mount OpenAPI 3.0 Routes
  const ordersRouter = createOrdersRouter(
    container.orderService,
    container.redis,
    container.config.apiKey,
    container.config.bearerToken
  );
  app.use('/api/v1/orders', ordersRouter);

  // Webhooks Router: Middleware de firma (401) primero, luego idempotencia (< 15 ms)
  const webhooksRouter = createWebhooksRouter(
    container.webhookService,
    container.cryptoService,
    container.redis
  );
  app.use('/api/v1/webhooks', webhooksRouter);

  const merchantRouter = createMerchantRouter(
    container.eventRepo,
    container.orderRepo,
    container.auditRepo,
    container.redis,
    container.reconciliationService,
    container.externalMockService,
    container.telemetryRepo,
    container.bcvRateService,
    {
      vaultRepo: container.vaultRepo,
      ticketRepo: container.ticketRepo,
      apiKey: container.config.apiKey,
      bearerToken: container.config.bearerToken,
    }
  );
  app.use('/api/v1', merchantRouter);

  // Sandbox Router: Zero-Trust Frontend trigger (dispara webhook seguro del lado del servidor)
  const sandboxRouter = createSandboxRouter(
    container.orderRepo,
    container.webhookService,
    container.cryptoService
  );
  app.use('/api/v1/sandbox', sandboxRouter);

  // 4. Clean JSON 404 handler (avoids Express default HTML responses during DAST)
  app.use((_req: Request, res: Response) => {
    res.status(404).json({
      error_code: 'NOT_FOUND',
      message: 'El recurso solicitado no existe.',
    });
  });

  // 5. Centralized Error Handler (never leaks stack traces)
  app.use(errorHandler);

  return app;
}
