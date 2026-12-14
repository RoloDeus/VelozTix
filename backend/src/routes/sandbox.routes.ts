import { Router, Request, Response, NextFunction } from 'express';
import { OrderRepository } from '../db/repositories/order.repository.js';
import { EventRepository } from '../db/repositories/event.repository.js';
import { WebhookService } from '../services/webhook.service.js';
import { PrivacyCryptoService } from '../services/privacy-crypto.service.js';
import { InMemoryRedisService } from '../services/redis-simulator.service.js';
import { PagoMovilWebhookPayloadDto } from '../types/openapi.js';
import { INSTAWEB_SANDBOX_LABEL } from '../services/instaweb-adapter.service.js';

export function createSandboxRouter(
  orderRepo: OrderRepository,
  webhookService: WebhookService,
  cryptoService: PrivacyCryptoService,
  redis?: InMemoryRedisService,
  eventRepo?: EventRepository
): Router {
  const router = Router();

  // POST /api/v1/sandbox/trigger-webhook
  // [SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]
  // Simulador propio que emula el contrato REST/JSON de InstaWeb de InstaPago (Validador de Pago M)
  // sin endpoints privados de la API real.
  // Zero-Trust Frontend: El navegador nunca conoce WEBHOOK_HMAC_SECRET ni calcula HMAC.
  // El backend arma el payload REST/JSON (con traza bancaria interna), firma con HMAC-SHA256 y procesa el webhook.
  router.post(
    '/trigger-webhook',
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { order_id, event_type, rejection_reason } = req.body || {};

        if (!order_id) {
          res.status(400).json({
            error_code: 'MISSING_ORDER_ID',
            message: `El campo order_id es obligatorio para disparar el webhook de prueba ${INSTAWEB_SANDBOX_LABEL}.`,
          });
          return;
        }

        const order = orderRepo.findById(order_id);
        if (!order) {
          res.status(404).json({
            error_code: 'ORDER_NOT_FOUND',
            message: `No se encontró la orden con id ${order_id}`,
          });
          return;
        }

        const isFailed = event_type === 'payment.failed';
        const eventType = isFailed ? 'payment.failed' : 'payment.captured';
        const paymentReference =
          order.payment_reference ||
          `REF_INSTAPAGO_${Math.floor(10000000 + Math.random() * 89999999)}`;

        const payload: PagoMovilWebhookPayloadDto = {
          event_type: eventType,
          order_id: order.order_id,
          payment_reference: paymentReference,
          amount_bs: order.gross_amount_bs,
          rejection_reason: isFailed
            ? (rejection_reason || 'RECHAZO_SIMULADO_SANDBOX_ACADEMICO_INSTAPAGO')
            : null,
          iso8583_settlement: {
            mti: isFailed ? '0400' : '0200',
            de11_stan: order.de11_stan || '000000',
            de37_rrn: order.de37_rrn || '000000000000',
            de38_auth_code: isFailed ? 'REJ_05' : 'AUTH_IPG',
            de39_response_code: isFailed ? '05' : '00',
          },
          timestamp: new Date().toISOString(),
        };

        const rawJson = JSON.stringify(payload);
        const rawBody = Buffer.from(rawJson);
        const signature = cryptoService.generateWebhookSignature(rawBody);

        const rawIdemp = req.headers['idempotency-key'] || req.headers['x-idempotency-key'];
        const idempotencyKey = Array.isArray(rawIdemp)
          ? rawIdemp[0]
          : (rawIdemp as string) || `sbx_idemp_${order.order_id}_${Date.now()}`;

        console.log(
          `${INSTAWEB_SANDBOX_LABEL} Disparando webhook ${eventType} para orden ${order.order_id}`
        );

        const result = await webhookService.processPagoMovilWebhook({
          payload,
          rawBody,
          signatureHeader: signature,
          idempotencyKey,
        });

        res.setHeader('X-Sandbox-Provider', INSTAWEB_SANDBOX_LABEL);

        if (result.success) {
          res.status(200).json(result.response);
          return;
        }

        res.status(result.status).json({
          error_code: result.errorCode,
          message: result.message,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // POST /api/v1/sandbox/expire-payment
  // Simula el vencimiento del TTL de pago (05:00) conservando el Soft-Lock de 20 minutos
  // para que el cupo permanezca descontado del stock disponible público hasta que el comprador retome o venzan los 20 min.
  router.post(
    '/expire-payment',
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const { order_id } = req.body || {};
        if (!order_id || typeof order_id !== 'string') {
          res.status(400).json({
            error_code: 'MISSING_ORDER_ID',
            message: 'El campo order_id es obligatorio.',
          });
          return;
        }
        if (!redis) {
          res.status(503).json({
            error_code: 'REDIS_UNAVAILABLE',
            message: 'Servicio de inventario en memoria no disponible.',
          });
          return;
        }

        const order = orderRepo.findById(order_id);
        if (!order) {
          res.status(404).json({
            error_code: 'ORDER_NOT_FOUND',
            message: `No se encontró la orden con id ${order_id}`,
          });
          return;
        }

        const result = redis.expirePaymentKeepHold(order_id);
        res.status(200).json({
          status: result.holdActive ? 'expired_with_soft_lock' : 'expired',
          order_id,
          hold_active: result.holdActive,
          inventory_hold_expires_at: result.holdExpiresAtMs
            ? new Date(result.holdExpiresAtMs).toISOString()
            : null,
          stock: result.stock,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // POST /api/v1/sandbox/events/:event_id/sold-out
  // Simula agotamiento total (Sold Out) de un evento para probar el flujo sin entradas disponibles.
  router.post(
    '/events/:event_id/sold-out',
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const { event_id } = req.params;
        if (!redis) {
          res.status(503).json({
            error_code: 'REDIS_UNAVAILABLE',
            message: 'Servicio de inventario en memoria no disponible.',
          });
          return;
        }

        const stock = redis.setEventSoldOut(event_id);
        if (!stock) {
          res.status(404).json({
            error_code: 'EVENT_NOT_FOUND',
            message: `No se encontró stock activo para el evento ${event_id}.`,
          });
          return;
        }

        res.status(200).json({
          status: 'sold_out_simulated',
          event_id,
          stock,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // POST /api/v1/sandbox/events/:event_id/restock
  // Restaura el stock de un evento (o de todos si event_id === 'all') a su aforo original.
  router.post(
    '/events/:event_id/restock',
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const { event_id } = req.params;
        if (!redis) {
          res.status(503).json({
            error_code: 'REDIS_UNAVAILABLE',
            message: 'Servicio de inventario en memoria no disponible.',
          });
          return;
        }

        if (event_id === 'all') {
          const allEvents = eventRepo ? eventRepo.findAll() : [];
          const restored = allEvents.map((ev) => ({
            event_id: ev.event_id,
            stock: redis.restockEvent(ev.event_id, ev.total_stock),
          }));
          res.status(200).json({
            status: 'all_events_restocked',
            restored,
          });
          return;
        }

        const ev = eventRepo?.findById(event_id);
        const stock = redis.restockEvent(event_id, ev?.total_stock);
        if (!stock) {
          res.status(404).json({
            error_code: 'EVENT_NOT_FOUND',
            message: `No se encontró el evento ${event_id}.`,
          });
          return;
        }

        res.status(200).json({
          status: 'event_restocked',
          event_id,
          stock,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
