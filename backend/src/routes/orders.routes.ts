import { Router, Request, Response, NextFunction } from 'express';
import { OrderService } from '../services/order.service.js';
import { InMemoryRedisService } from '../services/redis-simulator.service.js';
import { TicketEmailService } from '../services/ticket-email.service.js';
import { createAuthMiddleware } from '../middlewares/auth.middleware.js';
import { createIdempotencyMiddleware } from '../middlewares/idempotency.middleware.js';
import { OrderAuthorizationRequestDto } from '../types/openapi.js';
import { validateFullName } from '../utils/nameValidator.js';

const UNSAFE_HTML_XSS_PATTERN = /[<>]|javascript\s*:|vbscript\s*:|on[a-z]+\s*=/i;
const ORDER_ID_PATTERN = /^[a-zA-Z0-9_-]{3,64}$/;

function hasUnsafeMarkup(value: unknown): boolean {
  return typeof value === 'string' && UNSAFE_HTML_XSS_PATTERN.test(value);
}

export function createOrdersRouter(
  orderService: OrderService,
  redis: InMemoryRedisService,
  apiKey: string,
  bearerToken: string,
  ticketEmailService?: TicketEmailService
): Router {
  const router = Router();
  const auth = createAuthMiddleware(apiKey, bearerToken);
  const idempotency = createIdempotencyMiddleware(redis, { required: true, mode: 'order' });

  // POST /api/v1/orders/authorize
  router.post(
    '/authorize',
    auth,
    idempotency,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const dto = req.body as OrderAuthorizationRequestDto;
        if (
          !dto ||
          typeof dto.event_id !== 'string' ||
          !Array.isArray(dto.items) ||
          dto.items.length === 0 ||
          typeof dto.buyer_pii?.national_id !== 'string' ||
          typeof dto.buyer_pii?.phone_number !== 'string' ||
          typeof dto.buyer_pii?.email !== 'string' ||
          typeof dto.telemetry?.checkout_fill_time_ms !== 'number'
        ) {
          res.status(400).json({
            error_code: 'INVALID_REQUEST',
            message:
              'Parámetros obligatorios faltantes o con formato inválido (event_id, items, buyer_pii, telemetry).',
          });
          return;
        }

        // Validación estricta por lista blanca de full_name antes de cualquier procesamiento o sanitización
        const rawFullName =
          dto.buyer_pii && 'full_name' in dto.buyer_pii
            ? dto.buyer_pii.full_name
            : (dto as unknown as Record<string, unknown>)?.full_name;
        if (rawFullName !== undefined) {
          const nameCheck = validateFullName(rawFullName);
          if (!nameCheck.valid) {
            res.status(400).json({
              error_code: nameCheck.errorCode,
              message: nameCheck.message,
              correlation_id: req.correlationId,
            });
            return;
          }
          dto.buyer_pii.full_name = nameCheck.normalized;
        }

        if (
          hasUnsafeMarkup(dto.event_id) ||
          hasUnsafeMarkup(dto.buyer_pii.national_id) ||
          hasUnsafeMarkup(dto.buyer_pii.phone_number) ||
          hasUnsafeMarkup(dto.buyer_pii.email) ||
          hasUnsafeMarkup(dto.telemetry.device_fingerprint) ||
          dto.items.some((item) => hasUnsafeMarkup(item.ticket_tier_id))
        ) {
          res.status(400).json({
            error_code: 'INVALID_INPUT',
            message:
              'Se detectaron caracteres o patrones no permitidos en los datos de entrada.',
          });
          return;
        }

        const forwardedFor = req.headers['x-forwarded-for'];
        const rawForwarded = Array.isArray(forwardedFor)
          ? forwardedFor[0]
          : forwardedFor;
        const clientIp =
          (typeof rawForwarded === 'string' && rawForwarded.split(',')[0]?.trim()) ||
          req.ip ||
          req.socket?.remoteAddress ||
          'unknown';

        const result = await orderService.authorizeOrder(dto, clientIp);
        if (result.success) {
          res.status(201).json(result.response);
          return;
        }

        if (result.status === 403) {
          res.status(403).json(result.response);
          return;
        }

        res.status(result.status).json({
          error_code: result.errorCode,
          message: result.message,
          correlation_id: req.correlationId,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // GET /api/v1/orders/:order_id/status
  router.get(
    '/:order_id/status',
    auth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { order_id } = req.params;
        if (!order_id || !ORDER_ID_PATTERN.test(order_id)) {
          res.status(400).json({
            error_code: 'INVALID_ORDER_ID',
            message: 'Identificador de orden inválido.',
          });
          return;
        }

        const statusDto = orderService.getOrderStatus(order_id);
        if (!statusDto) {
          res.status(404).json({
            error_code: 'ORDER_NOT_FOUND',
            message: 'Orden no encontrada en el registro transaccional.',
          });
          return;
        }

        res.status(200).json(statusDto);
      } catch (err) {
        next(err);
      }
    }
  );

  // POST /api/v1/orders/:order_id/resend-email
  router.post(
    '/:order_id/resend-email',
    auth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { order_id } = req.params;
        if (!order_id || !ORDER_ID_PATTERN.test(order_id)) {
          res.status(400).json({
            error_code: 'INVALID_ORDER_ID',
            message: 'Identificador de orden inválido.',
          });
          return;
        }

        if (!ticketEmailService) {
          res.status(503).json({
            error_code: 'EMAIL_SERVICE_UNAVAILABLE',
            message: 'El servicio de despacho de entradas por correo no está inicializado.',
          });
          return;
        }

        const result = await ticketEmailService.dispatchForOrder(order_id, {
          trigger: 'MANUAL_RESEND',
        });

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

  return router;
}
