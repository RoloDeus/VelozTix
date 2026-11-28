import express, { Express } from 'express';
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

export function createApp(container: AppContainer): Express {
  const app = express();

  // 1. CORS Middleware
  app.use(cors());

  // 2. Directiva Operativa 1: Configure express.json with verify to capture intact rawBody
  app.use(
    express.json({
      verify: (req: any, _res, buf: Buffer) => {
        req.rawBody = buf;
      },
    })
  );

  // Health check endpoint
  app.get('/health', (req, res) => {
    res.json({
      status: 'OK',
      service: 'VelozTix Core - Backend Merchant & Ticketing Mediator API',
      version: '1.0.0',
      timestamp: container.clock.toISOString(),
    });
  });

  // Root endpoint mock para reporte externo de conciliación (GET /settlements/report)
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

  // 4. Centralized Error Handler
  app.use(errorHandler);

  return app;
}
