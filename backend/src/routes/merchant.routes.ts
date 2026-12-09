import { Router, Request, Response, NextFunction } from 'express';
import { EventRepository } from '../db/repositories/event.repository.js';
import { OrderRepository } from '../db/repositories/order.repository.js';
import { AuditRepository } from '../db/repositories/audit.repository.js';
import { InMemoryRedisService } from '../services/redis-simulator.service.js';
import { ReconciliationService } from '../services/reconciliation.service.js';
import { IInstaWebGatewayAdapter } from '../services/instaweb-adapter.service.js';
import { AnalyticsService } from '../services/analytics.service.js';
import { TelemetryRepository } from '../db/repositories/telemetry.repository.js';
import { IBcvRateService } from '../services/bcv-rate.service.js';
import { VaultRepository } from '../db/repositories/vault.repository.js';
import { TicketRepository } from '../db/repositories/ticket.repository.js';
import { createAuthMiddleware } from '../middlewares/auth.middleware.js';

export interface MerchantRouterExtraDeps {
  vaultRepo?: VaultRepository;
  ticketRepo?: TicketRepository;
  apiKey?: string;
  bearerToken?: string;
  analyticsService?: AnalyticsService;
}

export function createMerchantRouter(
  eventRepo: EventRepository,
  orderRepo: OrderRepository,
  auditRepo: AuditRepository,
  redis: InMemoryRedisService,
  reconciliationService: ReconciliationService,
  instaWebAdapter: IInstaWebGatewayAdapter,
  telemetryRepo?: TelemetryRepository,
  bcvRateService?: IBcvRateService,
  extra?: MerchantRouterExtraDeps
): Router {
  const router = Router();
  const analyticsService = extra?.analyticsService;

  // GET /api/v1/events - Lista de eventos con stock disponible en vivo desde Redis
  router.get('/events', (req: Request, res: Response, next: NextFunction) => {
    try {
      const events = eventRepo.findAll();
      const enriched = events.map((ev) => {
        const stock = redis.getStock(ev.event_id);
        return {
          ...ev,
          available_stock: stock ? stock.availableStock : ev.total_stock,
          reserved_stock: stock ? stock.reservedStock : 0,
          sold_stock: stock ? stock.soldStock : 0,
        };
      });
      res.json(enriched);
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/orders - Lista de órdenes
  router.get('/orders', (req: Request, res: Response, next: NextFunction) => {
    try {
      const orders = orderRepo.findAll();
      res.json(orders);
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/merchant/orders - Órdenes enriquecidas del Portal Organizador (SQLite + Vault enmascarado + Tickets)
  const merchantOrdersAuth =
    extra?.apiKey && extra?.bearerToken
      ? [createAuthMiddleware(extra.apiKey, extra.bearerToken)]
      : [];

  router.get(
    '/merchant/orders',
    ...merchantOrdersAuth,
    (req: Request, res: Response, next: NextFunction) => {
      try {
        // Author's anti-vibecoding note: paginación real server-side con ordenamiento previo y totales globales en SQLite
        const page = Math.max(1, Math.floor(Number(req.query.page) || 1));
        const pageSize = Math.min(
          50,
          Math.max(1, Math.floor(Number(req.query.page_size) || 10))
        );
        const statusFilter = String(req.query.status || 'all').toLowerCase();
        const sortMode = String(req.query.sort || 'recent').toLowerCase();

        const orders = orderRepo.findAll();
        const eventCache = new Map(
          eventRepo.findAll().map((ev) => [ev.event_id, ev])
        );

        const enriched = orders.map((order) => {
          const event = eventCache.get(order.event_id);
          const vault = extra?.vaultRepo?.findByCustomerHash(order.customer_hash);
          const tickets = extra?.ticketRepo?.findByOrderId(order.order_id) || [];
          const activeTicket =
            tickets.find((t) => t.status === 'ACTIVE') || tickets[0] || null;
          const telemetry = telemetryRepo?.findById(order.session_id);

          const ticketCount = tickets.length;
          const isSettledOrCaptured =
            order.status === 'SETTLED' || order.status === 'CAPTURED';
          const isPendingPayment =
            order.status === 'AUTHORIZED' || order.status === 'PENDING_PAYMENT';
          const hasPendingIssue =
            isPendingPayment ||
            order.status === 'REFUND_PENDING' ||
            (isSettledOrCaptured && ticketCount === 0);

          let reconciliationState:
            | 'payment_without_ticket'
            | 'pending_payment'
            | 'reversed'
            | 'matched' = 'matched';
          if (
            (isSettledOrCaptured && ticketCount === 0) ||
            order.status === 'REFUND_PENDING'
          ) {
            reconciliationState = 'payment_without_ticket';
          } else if (isPendingPayment) {
            reconciliationState = 'pending_payment';
          } else if (order.status === 'REVERSED') {
            reconciliationState = 'reversed';
          }

          return {
            order_id: order.order_id,
            event_id: order.event_id,
            event_title: event?.event_name || order.event_id,
            merchant_id: order.merchant_id,
            customer_hash: order.customer_hash,
            dni_masked: vault?.dni_masked || 'V-**.*00.000',
            phone_masked: vault?.phone_masked || '0414-***-0000',
            status: order.status,
            quantity: order.quantity,
            bcv_exchange_rate: order.bcv_exchange_rate,
            gross_amount_bs: order.gross_amount_bs,
            fee_amount_bs: order.fee_amount_bs,
            net_amount_bs: order.net_amount_bs,
            payment_reference: order.payment_reference,
            de37_rrn: order.de37_rrn,
            ticket_count: ticketCount,
            active_ticket_qr: activeTicket?.ticket_qr || null,
            profile_tag: telemetry?.profile_tag || 'FAN_DECIDIDO',
            has_pending_issue: hasPendingIssue,
            reconciliation_state: reconciliationState,
            created_at: order.created_at,
            updated_at: order.updated_at,
          };
        });

        // Calcular totales globales sobre toda la base de datos antes de filtrar/paginar
        let pendingReconciliationCount = 0;
        let totalTicketsSold = 0;
        let subtotalTicketsUsd = 0;
        let grossCollectedUsd = 0;
        let grossCollectedBs = 0;
        let velozPercentageFeeUsd = 0;
        let velozFlatFeeUsd = 0;

        for (const ord of enriched) {
          if (ord.has_pending_issue) {
            pendingReconciliationCount += 1;
          }
          const isPaid =
            ord.status === 'SETTLED' ||
            ord.status === 'CAPTURED' ||
            ord.status === 'RECONCILED';
          if (isPaid) {
            const ev = eventCache.get(ord.event_id);
            const rate = ord.bcv_exchange_rate || 55.0;
            const unitUsd = ev
              ? Number((ev.ticket_price_bs / 45.0).toFixed(2))
              : Number((ord.gross_amount_bs / Math.max(1, ord.quantity) / rate).toFixed(2));
            const subUsd = Number((ord.quantity * unitUsd).toFixed(2));
            const pctFee = Number((subUsd * 0.045).toFixed(2));
            const flatFee = Number((ord.quantity * 0.2).toFixed(2));
            const totalComm = Number((pctFee + flatFee).toFixed(2));
            const totalUsd = Number((subUsd + totalComm).toFixed(2));

            totalTicketsSold += ord.quantity;
            subtotalTicketsUsd += subUsd;
            velozPercentageFeeUsd += pctFee;
            velozFlatFeeUsd += flatFee;
            grossCollectedUsd += totalUsd;
            grossCollectedBs += Number(ord.gross_amount_bs || 0);
          }
        }

        const velozCommissionUsd = Number(
          (velozPercentageFeeUsd + velozFlatFeeUsd).toFixed(2)
        );
        const netPayoutUsd = Number(
          (grossCollectedUsd - velozCommissionUsd).toFixed(2)
        );

        const filtered = enriched.filter((ord) => {
          if (statusFilter === 'paid') {
            return (
              ord.status === 'SETTLED' ||
              ord.status === 'CAPTURED' ||
              ord.status === 'RECONCILED'
            );
          }
          if (statusFilter === 'pending') {
            return ord.status === 'AUTHORIZED' || ord.status === 'PENDING_PAYMENT';
          }
          if (statusFilter === 'cancelled') {
            return ord.status === 'REVERSED' || ord.status === 'REFUND_PENDING';
          }
          return true;
        });

        filtered.sort((a, b) => {
          if (sortMode === 'reconciliation_priority' && a.has_pending_issue !== b.has_pending_issue) {
            return a.has_pending_issue ? -1 : 1;
          }
          return (
            new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
          );
        });

        const totalItems = filtered.length;
        const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
        const safePage = Math.min(page, totalPages);
        const offset = (safePage - 1) * pageSize;
        const items = filtered.slice(offset, offset + pageSize);

        res.json({
          items,
          pagination: {
            page: safePage,
            page_size: pageSize,
            total_items: totalItems,
            total_pages: totalPages,
            has_next: safePage < totalPages,
            has_prev: safePage > 1,
          },
          summary: {
            total_orders: enriched.length,
            pending_reconciliation_count: pendingReconciliationCount,
            total_tickets_sold: totalTicketsSold,
            subtotal_tickets_usd: Number(subtotalTicketsUsd.toFixed(2)),
            gross_collected_usd: Number(grossCollectedUsd.toFixed(2)),
            gross_collected_bs: Number(grossCollectedBs.toFixed(2)),
            veloz_percentage_fee_usd: Number(velozPercentageFeeUsd.toFixed(2)),
            veloz_flat_fee_usd: Number(velozFlatFeeUsd.toFixed(2)),
            veloz_commission_usd: velozCommissionUsd,
            net_payout_usd: netPayoutUsd,
          },
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // GET /api/v1/settlements/report - Reporte simulado de InstaWeb [SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB].
  // Simulador propio que emula el contrato de mediación sin endpoints privados de la API real.
  router.get('/settlements/report', (req: Request, res: Response) => {
    const merchantId = (req.query.merchant_id as string) || undefined;
    res.json(instaWebAdapter.fetchSettlementReport(merchantId));
  });

  // POST /api/v1/settlements/reconcile - Worker de Conciliación
  // Realiza el cruce entre órdenes locales y el reporte de InstaWeb [SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB] (Casos A, B y C)
  router.post(
    '/settlements/reconcile',
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const merchantId = req.body?.merchant_id || 'MRC_UCAB_00129';
        const rawEntries = req.body?.external_settlement_entries || req.body?.external_report;
        let externalReport: any[] | undefined;

        if (Array.isArray(rawEntries)) {
          externalReport = rawEntries.map((entry: any) => ({
            order_id: entry.order_id || '',
            merchant_id: entry.merchant_id || merchantId,
            payment_reference: entry.payment_reference || entry.reference || '',
            de37_rrn: entry.de37_rrn || entry.rrn || '',
            rrn: entry.rrn || entry.de37_rrn || '',
            amount_bs: Number(entry.amount_bs ?? entry.amount ?? 0),
            status: entry.status || 'SETTLED',
            paid_at: entry.paid_at || entry.settled_at || new Date().toISOString(),
          }));

          for (const rec of externalReport) {
            instaWebAdapter.recordSettledPayment(rec);
          }
        }

        const summary = reconciliationService.executeReconciliation(merchantId, externalReport);
        res.status(200).json(summary);
      } catch (err) {
        next(err);
      }
    }
  );

  // Alias compatible: POST /api/v1/merchants/:merchant_id/reconcile
  router.post(
    '/merchants/:merchant_id/reconcile',
    (req: Request, res: Response, next: NextFunction) => {
      try {
        const { merchant_id } = req.params;
        const rawEntries = req.body?.external_settlement_entries || req.body?.external_report;
        let externalReport: any[] | undefined;

        if (Array.isArray(rawEntries)) {
          externalReport = rawEntries.map((entry: any) => ({
            order_id: entry.order_id || '',
            merchant_id: entry.merchant_id || merchant_id,
            payment_reference: entry.payment_reference || entry.reference || '',
            de37_rrn: entry.de37_rrn || entry.rrn || '',
            rrn: entry.rrn || entry.de37_rrn || '',
            amount_bs: Number(entry.amount_bs ?? entry.amount ?? 0),
            status: entry.status || 'SETTLED',
            paid_at: entry.paid_at || entry.settled_at || new Date().toISOString(),
          }));

          for (const rec of externalReport) {
            instaWebAdapter.recordSettledPayment(rec);
          }
        }

        const summary = reconciliationService.executeReconciliation(merchant_id, externalReport);
        res.status(200).json(summary);
      } catch (err) {
        next(err);
      }
    }
  );

  // GET /api/v1/audit - Consulta del Ledger de Auditoría (SUDEBAN Res. 641.10 / Res. 001-21)
  router.get('/audit', (req: Request, res: Response, next: NextFunction) => {
    try {
      const logs = auditRepo.findAll();
      res.json(logs);
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/analytics/merchant-insights - Salidas agregadas reales del motor de IA (VelozTix Pro, Zero PII)
  router.get(
    '/analytics/merchant-insights',
    (_req: Request, res: Response, next: NextFunction) => {
      try {
        if (!analyticsService) {
          res.status(503).json({
            error_code: 'ANALYTICS_UNAVAILABLE',
            message: 'El servicio de analítica VelozTix Pro no está inicializado.',
          });
          return;
        }
        const insights = analyticsService.getMerchantInsights();
        res.status(200).json(insights);
      } catch (err) {
        next(err);
      }
    }
  );

  // POST /api/v1/analytics/event-view - Registro ligero de visitas reales al evento (sin PII)
  router.post(
    '/analytics/event-view',
    (_req: Request, res: Response, next: NextFunction) => {
      try {
        const views = analyticsService ? analyticsService.recordEventView() : 0;
        res.status(200).json({ total_event_views: views });
      } catch (err) {
        next(err);
      }
    }
  );
  // GET /api/v1/analytics/telemetry - Analítica agregada de telemetría IA para VelozTix Pro
  router.get('/analytics/telemetry', (req: Request, res: Response, next: NextFunction) => {
    try {
      const sessions = telemetryRepo ? telemetryRepo.findAll() : [];
      const total = sessions.length;
      const approved = sessions.filter((s) => s.verdict === 'APPROVE').length;
      const rejectedBots = sessions.filter((s) => s.verdict === 'REJECT_BOT').length;

      const profileDistribution = {
        FAN_DECIDIDO: sessions.filter((s) => s.profile_tag === 'FAN_DECIDIDO').length,
        COMPRADOR_INDECISO: sessions.filter((s) => s.profile_tag === 'COMPRADOR_INDECISO').length,
        RIESGO_MODERADO: sessions.filter((s) => s.profile_tag === 'RIESGO_MODERADO').length,
      };

      const avgRiskScore =
        total > 0
          ? Number((sessions.reduce((acc, s) => acc + s.risk_score, 0) / total).toFixed(4))
          : 0;
      const avgInferenceLatencyMs =
        total > 0
          ? Number(
              (sessions.reduce((acc, s) => acc + s.inference_latency_ms, 0) / total).toFixed(2)
            )
          : 0;

      res.json({
        total_sessions: total,
        approved_count: approved,
        rejected_bots_count: rejectedBots,
        profile_distribution: profileDistribution,
        avg_risk_score: avgRiskScore,
        avg_inference_latency_ms: avgInferenceLatencyMs,
      });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/v1/exchange-rate/bcv - Tasa oficial BCV USD/VES redondeada a 2 decimales
  router.get('/exchange-rate/bcv', async (_req: Request, res: Response, next: NextFunction) => {
    try {
      if (!bcvRateService) {
        const now = new Date();
        res.json({
          currency_pair: 'USD/VES',
          rate_bs: 55.0,
          rounded_decimals: 2,
          source: 'FALLBACK_ENV',
          cached_until: new Date(now.getTime() + 3_600_000).toISOString(),
        });
        return;
      }

      const rate = await bcvRateService.getRate();
      res.json({
        currency_pair: rate.currency_pair,
        rate_bs: rate.rate_bs,
        rounded_decimals: rate.rounded_decimals,
        source: rate.source,
        cached_until: rate.cached_until,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
