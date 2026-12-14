import express, { Express, Request, Response } from 'express';
import cors from 'cors';
import { AppContainer } from './container.js';
import { createOrdersRouter } from './routes/orders.routes.js';
import { createWebhooksRouter } from './routes/webhooks.routes.js';
import { createMerchantRouter } from './routes/merchant.routes.js';
import { createSandboxRouter } from './routes/sandbox.routes.js';
import { createAdminRouter } from './routes/admin.routes.js';
import { errorHandler } from './middlewares/error.middleware.js';
import { securityHeadersMiddleware } from './middlewares/security-headers.middleware.js';
import { createIpRateLimiter } from './middlewares/rate-limit.middleware.js';
import { INSTAWEB_SANDBOX_LABEL } from './services/instaweb-adapter.service.js';

// Extend Express Request type to include rawBody & correlationId...pq esta en ingles cf
declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer;
      correlationId?: string;
    }
  }
}

const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'http://localhost:8000',
  'http://127.0.0.1:8000',
];

const DEFAULT_ADMIN_ALLOWED_ORIGINS = [
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  'http://localhost:4174',
  'http://127.0.0.1:4174',
];

export interface CreateAppOptions {
  /**
   * Permite activar o personalizar explícitamente el Rate Limiting en pruebas AppSec
   * incluso cuando NODE_ENV=test.
   */
  rateLimitOverride?: {
    disabled?: boolean;
    windowMs?: number;
    ordersMax?: number;
    webhooksMax?: number;
    resendEmailMax?: number;
    merchantScanMax?: number;
  };
}

export function createApp(
  container: AppContainer,
  options: CreateAppOptions = {}
): Express {
  const app = express();

  // 0. AppSec Hardening (OWASP API8 / DAST): Ocultar firma Express y aplicar cabeceras defensivas
  app.disable('x-powered-by');
  app.use(securityHeadersMiddleware);

  // 1. Restricted CORS Middleware (aislamiento estricto de plano Admin :5174 frente a portal comprador :5173)
  const allowedOrigins = new Set(
    container.config.corsOrigins && container.config.corsOrigins.length > 0
      ? container.config.corsOrigins
      : DEFAULT_ALLOWED_ORIGINS
  );

  const adminAllowedOrigins = new Set(
    container.config.adminAllowedOrigins &&
      container.config.adminAllowedOrigins.length > 0
      ? container.config.adminAllowedOrigins
      : DEFAULT_ADMIN_ALLOWED_ORIGINS
  );

  const corsAllowedHeaders = [
    'Content-Type',
    'Authorization',
    'X-VelozTix-API-Key',
    'X-Admin-Token',
    'X-Admin-Role',
    'Cache-Control',
    'Pragma',
    'Expires',
    'Idempotency-Key',
    'X-Idempotency-Key',
    'X-Signature',
    'X-Request-Timestamp',
    'X-Nonce',
    'X-Client-Signature',
    'X-Correlation-ID',
  ];

  const publicCorsMiddleware = cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: corsAllowedHeaders,
    exposedHeaders: ['X-Report-SHA256'],
  });

  const adminCorsMiddleware = cors({
    origin(origin, callback) {
      if (!origin || adminAllowedOrigins.has(origin)) {
        callback(null, true);
        return;
      }
      callback(null, false);
    },
    methods: ['GET', 'POST', 'PATCH', 'OPTIONS'],
    allowedHeaders: corsAllowedHeaders,
    exposedHeaders: ['X-Report-SHA256'],
  });

  app.use((req, res, next) => {
    if (req.path === '/api/v1/admin' || req.path.startsWith('/api/v1/admin/')) {
      adminCorsMiddleware(req, res, next);
      return;
    }
    publicCorsMiddleware(req, res, next);
  });

  // 2. Directiva Operativa 1: Configure express.json with verify to capture intact rawBody
  app.use(
    express.json({
      limit: '100kb',
      verify: (req: any, _res, buf: Buffer) => {
        req.rawBody = buf;
      },
    })
  );

  // 3. Rate Limiting por IP en endpoints sensibles (OWASP API4 — Unrestricted Resource Consumption / Scalping)
  // Se desactiva automáticamente en entorno de pruebas/benchmark (NODE_ENV=test o DISABLE_RATE_LIMIT=true)
  const isRateLimitDisabled =
    options.rateLimitOverride?.disabled ??
    (container.config.nodeEnv === 'test' ||
      process.env.NODE_ENV === 'test' ||
      process.env.DISABLE_RATE_LIMIT === 'true');

  const rateLimitWindowMs =
    options.rateLimitOverride?.windowMs ??
    (Number(process.env.RATE_LIMIT_WINDOW_MS) || 60_000);
  const ordersRateLimitMax =
    options.rateLimitOverride?.ordersMax ??
    (Number(process.env.RATE_LIMIT_ORDERS_MAX) || 30);
  const webhooksRateLimitMax =
    options.rateLimitOverride?.webhooksMax ??
    (Number(process.env.RATE_LIMIT_WEBHOOKS_MAX) || 60);
  const resendEmailRateLimitMax =
    options.rateLimitOverride?.resendEmailMax ??
    (Number(process.env.RATE_LIMIT_RESEND_EMAIL_MAX) || 5);
  const merchantScanRateLimitMax =
    options.rateLimitOverride?.merchantScanMax ??
    (Number(process.env.RATE_LIMIT_MERCHANT_SCAN_MAX) || 120);

  const authorizeRateLimiter = createIpRateLimiter({
    windowMs: rateLimitWindowMs,
    maxRequests: ordersRateLimitMax,
    disabled: isRateLimitDisabled,
    keyPrefix: 'orders_authorize',
  });

  const webhookRateLimiter = createIpRateLimiter({
    windowMs: rateLimitWindowMs,
    maxRequests: webhooksRateLimitMax,
    disabled: isRateLimitDisabled,
    keyPrefix: 'webhooks_pago_movil',
  });

  const adminRateLimitMax = Number(process.env.RATE_LIMIT_ADMIN_MAX) || 120;

  const adminRateLimiter = createIpRateLimiter({
    windowMs: rateLimitWindowMs,
    maxRequests: adminRateLimitMax,
    disabled: isRateLimitDisabled,
    keyPrefix: 'admin_console',
  });

  const resendEmailRateLimiter = createIpRateLimiter({
    windowMs: rateLimitWindowMs,
    maxRequests: resendEmailRateLimitMax,
    disabled: isRateLimitDisabled,
    keyPrefix: 'orders_resend_email',
  });

  const merchantScanRateLimiter = createIpRateLimiter({
    windowMs: rateLimitWindowMs,
    maxRequests: merchantScanRateLimitMax,
    disabled: isRateLimitDisabled,
    keyPrefix: 'merchant_tickets_scan',
  });

  app.post('/api/v1/orders/authorize', authorizeRateLimiter);
  app.post('/api/v1/orders/:order_id/resend-email', resendEmailRateLimiter);
  app.post('/api/v1/webhooks/pago-movil', webhookRateLimiter);
  app.post('/api/v1/merchant/tickets/scan', merchantScanRateLimiter);
  app.use('/api/v1/admin', adminRateLimiter);

  const buildHealthPayload = () => ({
    status: 'OK',
    service: 'VelozTix Core - Backend Merchant & Ticketing Mediator API',
    version: '1.0.0',
    gateway_mode: INSTAWEB_SANDBOX_LABEL,
    ttl_seconds: 300,
    compliance: 'SUDEBAN Res. 641.10 / Res. 001-21 & PCI-DSS v4.0',
    timestamp: container.clock.toISOString(),
  });

  // Root & Health check endpoints
  app.get('/', (_req: Request, res: Response) => {
    res.status(200).json(buildHealthPayload());
  });

  app.get('/health', (_req: Request, res: Response) => {
    res.status(200).json(buildHealthPayload());
  });

  app.get('/api/v1/health', (_req: Request, res: Response) => {
    res.status(200).json(buildHealthPayload());
  });

  // Root endpoint simulado para reporte de conciliación InstaWeb (GET /settlements/report)
  // [SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB] Simulador propio sin endpoints privados de la API real de InstaPago.
  app.get('/settlements/report', (req: Request, res: Response) => {
    const merchantId = (req.query.merchant_id as string) || undefined;
    res.json(container.instaWebAdapter.fetchSettlementReport(merchantId));
  });

  // 4. Mount OpenAPI 3.0 Routes
  const ordersRouter = createOrdersRouter(
    container.orderService,
    container.redis,
    container.config.apiKey,
    container.config.bearerToken,
    container.ticketEmailService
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
    container.instaWebAdapter,
    container.telemetryRepo,
    container.bcvRateService,
    {
      vaultRepo: container.vaultRepo,
      ticketRepo: container.ticketRepo,
      apiKey: container.config.apiKey,
      bearerToken: container.config.bearerToken,
      analyticsService: container.analyticsService,
      cryptoService: container.cryptoService,
      clock: container.clock,
    }
  );
  app.use('/api/v1', merchantRouter);

  // Sandbox Router: Zero-Trust Frontend trigger (dispara webhook seguro del lado del servidor)
  const sandboxRouter = createSandboxRouter(
    container.orderRepo,
    container.webhookService,
    container.cryptoService,
    container.redis,
    container.eventRepo
  );
  app.use('/api/v1/sandbox', sandboxRouter);

  // Admin & RegTech Governance Router (aislado bajo X-Admin-Token fail-closed)
  const adminRouter = createAdminRouter({
    adminToken: container.config.adminInternalToken || '',
    clock: container.clock,
    auditRepo: container.auditRepo,
    eventRepo: container.eventRepo,
    merchantRepo: container.merchantRepo,
    orderRepo: container.orderRepo,
    telemetryRepo: container.telemetryRepo,
    ticketRepo: container.ticketRepo,
    redis: container.redis,
    bcvRateService: container.bcvRateService,
    aiEngine: container.aiEngine,
    aiServiceUrl: container.config.aiServiceUrl || 'http://127.0.0.1:8001',
    nodeEnv: container.config.nodeEnv,
  });
  app.use('/api/v1/admin', adminRouter);

  // 5. Clean JSON 404 handler (avoids Express default HTML responses during DAST)
  app.use((req: Request, res: Response) => {
    res.status(404).json({
      error: 'NOT_FOUND',
      error_code: 'NOT_FOUND',
      message: 'El recurso solicitado no existe.',
      correlation_id: req.correlationId,
    });
  });

  // 6. Centralized Global Error Handler sin stack traces ni detalles internos (OWASP API8)
  app.use(errorHandler);

  return app;
}
