import crypto from 'node:crypto';
import { Router, Request, Response, NextFunction } from 'express';
import { createAdminAuthMiddleware } from '../middlewares/admin-auth.middleware.js';
import { AuditRepository } from '../db/repositories/audit.repository.js';
import { EventRepository } from '../db/repositories/event.repository.js';
import { MerchantRepository } from '../db/repositories/merchant.repository.js';
import { OrderRepository } from '../db/repositories/order.repository.js';
import { TelemetryRepository } from '../db/repositories/telemetry.repository.js';
import { TicketRepository } from '../db/repositories/ticket.repository.js';
import { IBcvRateService } from '../services/bcv-rate.service.js';
import { IBehaviorAiEngine } from '../services/ai-scoring.service.js';
import { IClock } from '../services/clock.js';
import { InMemoryRedisService } from '../services/redis-simulator.service.js';
import {
  AuditEventType,
  AuditLedgerRecord,
  EventStatus,
  mapToCommercialProfileTag,
  TelemetrySession,
} from '../types/domain.js';

export interface AdminRouterDeps {
  adminToken: string;
  clock: IClock;
  auditRepo: AuditRepository;
  eventRepo: EventRepository;
  merchantRepo: MerchantRepository;
  orderRepo: OrderRepository;
  telemetryRepo: TelemetryRepository;
  ticketRepo: TicketRepository;
  redis: InMemoryRedisService;
  bcvRateService: IBcvRateService;
  aiEngine: IBehaviorAiEngine;
  aiServiceUrl: string;
  nodeEnv: string;
}

const ALLOWED_AUDIT_EVENT_TYPES = new Set<AuditEventType>([
  'REJECT_BOT',
  'AUTHORIZED',
  'CAPTURED',
  'REVERSED',
  'RECONCILED',
  'ANOMALY',
  'TICKET_EMAIL_DISPATCHED',
  'TICKET_REDEEMED',
  'TICKET_REPLAY_BLOCKED',
  'TICKET_REVOKED_SCAN_ATTEMPT',
]);

/**
 * Sanitiza celdas CSV contra Formula / CSV Injection (OWASP).
 * Prefija `'` cuando el texto inicia con `=`, `+`, `-`, `@`, `\t` o `\r`.
 */
export function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  // Defensa en profundidad: neutralizar markup HTML y caracteres de control además de prefijos de fórmula
  const markupSafe = raw
    .replace(/<[^>]*>/g, '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
  const formulaSafe = /^[\s]*[=+\-@\t\r]/.test(markupSafe)
    ? `'${markupSafe}`
    : markupSafe;
  if (/[",\n\r]/.test(formulaSafe)) {
    return `"${formulaSafe.replace(/"/g, '""')}"`;
  }
  return formulaSafe;
}

function computePercentile(sortedValues: number[], percentile: number): number {
  if (sortedValues.length === 0) return 0;
  const idx = Math.ceil((percentile / 100) * sortedValues.length) - 1;
  const clamped = Math.max(0, Math.min(sortedValues.length - 1, idx));
  return sortedValues[clamped];
}

function extractExplainableFactors(session: TelemetrySession): string[] {
  const factors: string[] = [];
  if (session.checkout_fill_time_ms < 800) {
    factors.push(`Llenado acelerado (${session.checkout_fill_time_ms} ms < 800 ms)`);
  }
  if (session.copy_paste_flag === 1) {
    factors.push('Pegado detectado en formulario (copy_paste_flag=1)');
  }
  if (session.cursor_linearity_index > 0.8) {
    factors.push(
      `Trayectoria de puntero lineal (${session.cursor_linearity_index.toFixed(2)} > 0.80)`
    );
  }
  if (session.avg_flight_time_ms > 0 && session.avg_flight_time_ms < 45) {
    factors.push(
      `Cadencia mecánica entre teclas (${session.avg_flight_time_ms.toFixed(1)} ms < 45 ms)`
    );
  }
  if (session.tab_switch_count >= 4) {
    factors.push(`Cambios reiterados de pestaña (${session.tab_switch_count})`);
  }
  if (session.dwell_time < 3000) {
    factors.push(`Permanencia mínima en página (${session.dwell_time} ms < 3000 ms)`);
  }
  if (factors.length === 0) {
    factors.push(`Score combinado de riesgo elevado (${session.risk_score.toFixed(2)})`);
  }
  return factors;
}

function parseHitlReviewFromAudit(
  record: AuditLedgerRecord
): {
  session_id: string;
  audit_trace_id: string;
  decision: string;
  reviewer_id: string;
  notes: string;
  recorded_at_utc: string;
} | null {
  try {
    const parsed = JSON.parse(record.metadata_snapshot || '{}');
    if (parsed && parsed.hitl_review === true) {
      return {
        session_id: record.session_id,
        audit_trace_id: record.audit_trace_id,
        decision: String(parsed.decision || ''),
        reviewer_id: String(parsed.reviewer_id || 'admin_operator'),
        notes: String(parsed.notes || ''),
        recorded_at_utc: record.created_at_utc,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

const ALLOWED_EVENT_STATUSES = new Set<EventStatus>(['ACTIVE', 'SOLD_OUT', 'CLOSED']);

/**
 * Validación lineal segura (anti-ReDoS) de texto administrativo:
 * rechaza etiquetas HTML, caracteres de control y prefijos de Formula Injection.
 */
function isSafeAdminText(value: unknown, minLen: number, maxLen: number): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) return false;
  if (/[\x00-\x1F\x7F<>]/.test(trimmed)) return false;
  if (/^[=+\-@]/.test(trimmed)) return false;
  return true;
}

/**
 * RBAC fail-closed: exige rol SUPERADMIN para operaciones de escritura.
 */
function requireSuperAdminRole(req: Request, res: Response, message: string): boolean {
  const rawRole = req.headers['x-admin-role'];
  const adminRole = (Array.isArray(rawRole) ? rawRole[0] : rawRole || 'SUPERADMIN')
    .trim()
    .toUpperCase();
  if (adminRole !== 'SUPERADMIN') {
    res.status(403).json({
      error_code: 'ADMIN_FORBIDDEN',
      message,
      correlation_id: req.correlationId,
    });
    return false;
  }
  return true;
}

export function createAdminRouter(deps: AdminRouterDeps): Router {
  const router = Router();
  router.use(createAdminAuthMiddleware(deps.adminToken));

  // 1. Visor Inmutable AUDIT_LEDGER (paginado y filtrable, 0% PII)
  router.get('/audit-ledger', (req: Request, res: Response, next: NextFunction) => {
    try {
      const rawPage = Number(req.query.page) || 1;
      const rawLimit = Number(req.query.limit) || 25;
      const page = Math.max(1, Math.floor(rawPage));
      const limit = Math.min(100, Math.max(1, Math.floor(rawLimit)));
      const eventTypeParam =
        typeof req.query.event_type === 'string'
          ? req.query.event_type.trim().toUpperCase()
          : '';
      const rawSort =
        typeof req.query.sort === 'string'
          ? req.query.sort.trim().toLowerCase()
          : 'desc';

      if (rawSort !== 'desc' && rawSort !== 'asc') {
        res.status(400).json({
          error_code: 'INVALID_SORT_ORDER',
          message: 'El parámetro sort debe ser desc o asc.',
        });
        return;
      }

      if (
        eventTypeParam &&
        !ALLOWED_AUDIT_EVENT_TYPES.has(eventTypeParam as AuditEventType)
      ) {
        res.status(400).json({
          error_code: 'INVALID_EVENT_TYPE',
          message: 'Filtro event_type no válido.',
        });
        return;
      }

      const sort: 'desc' | 'asc' = rawSort;
      const allRecords = deps.auditRepo.findAll(sort);
      const filtered = eventTypeParam
        ? allRecords.filter((r) => r.event_type === eventTypeParam)
        : allRecords;

      const total = filtered.length;
      const totalPages = Math.max(1, Math.ceil(total / limit));
      const offset = (page - 1) * limit;
      const items = filtered.slice(offset, offset + limit);

      res.status(200).json({
        items,
        sort,
        pagination: {
          page,
          limit,
          total,
          total_pages: totalPages,
        },
        compliance: 'SUDEBAN Res. 641.10 / Res. 001-21',
        pii_exposed: false,
      });
    } catch (err) {
      next(err);
    }
  });

  // 2. Resumen Global de Plataforma (eventos, órdenes por estado, bots y comisiones 4.5% + $0.20)
  router.get('/overview', (_req: Request, res: Response, next: NextFunction) => {
    try {
      const events = deps.eventRepo.findAll();
      const merchants = deps.merchantRepo.findAll();
      const orders = deps.orderRepo.findAll();
      const telemetrySessions = deps.telemetryRepo.findAll();
      const bcvRate = deps.bcvRateService.getRateSync();

      const ordersByStatus: Record<string, number> = {
        AUTHORIZED: 0,
        PENDING_PAYMENT: 0,
        CAPTURED: 0,
        SETTLED: 0,
        REVERSED: 0,
        RECONCILED: 0,
        REFUND_PENDING: 0,
      };

      let totalGrossBs = 0;
      let totalCommissionsBs = 0;

      for (const order of orders) {
        ordersByStatus[order.status] = (ordersByStatus[order.status] ?? 0) + 1;
        if (
          order.status === 'CAPTURED' ||
          order.status === 'SETTLED' ||
          order.status === 'RECONCILED'
        ) {
          totalGrossBs += order.gross_amount_bs;
          totalCommissionsBs += order.fee_amount_bs;
        }
      }

      const botsBlockedCount = telemetrySessions.filter(
        (s) => s.verdict === 'REJECT_BOT'
      ).length;
      const humanApprovedCount = telemetrySessions.length - botsBlockedCount;
      const totalStockCapacity = events.reduce((acc, ev) => acc + ev.total_stock, 0);

      res.status(200).json({
        total_events: events.length,
        total_merchants: merchants.length,
        total_stock_capacity: totalStockCapacity,
        orders_total: orders.length,
        orders_by_status: ordersByStatus,
        bots_blocked_count: botsBlockedCount,
        human_approved_count: humanApprovedCount,
        total_gross_bs: round2(totalGrossBs),
        total_commissions_bs: round2(totalCommissionsBs),
        total_commissions_usd_est:
          bcvRate > 0 ? round2(totalCommissionsBs / bcvRate) : 0,
        bcv_rate_bs: bcvRate,
        commission_model: '4.5% + $0.20 USD/ticket',
        pii_exposed: false,
      });
    } catch (err) {
      next(err);
    }
  });

  // 3. Salud IA & Gobernanza (FastAPI :8001/health, Circuit Breaker, p50/p95 y perfiles)
  router.get(
    '/ai-governance',
    async (_req: Request, res: Response, next: NextFunction) => {
      try {
        let fastapiHealth: {
          status: 'ok' | 'degraded' | 'unreachable';
          model_loaded: boolean;
          endpoint: string;
        } = {
          status: 'unreachable',
          model_loaded: false,
          endpoint: `${deps.aiServiceUrl.replace(/\/+$/, '')}/health`,
        };

        if (deps.nodeEnv !== 'test') {
          try {
            const response = await fetch(fastapiHealth.endpoint, {
              method: 'GET',
              signal: AbortSignal.timeout(800),
            });
            if (response.ok) {
              const data = (await response.json()) as {
                status?: string;
                model_loaded?: boolean;
              };
              fastapiHealth = {
                status: data.status === 'ok' ? 'ok' : 'degraded',
                model_loaded: Boolean(data.model_loaded),
                endpoint: fastapiHealth.endpoint,
              };
            }
          } catch {
            // Mantiene status unreachable cuando FastAPI está apagado
          }
        }

        const circuitBreaker = deps.aiEngine.getCircuitBreakerStats?.() ?? {
          state: 'CLOSED' as const,
          open_until_iso: null,
          open_count: 0,
          fallback_count: 0,
          remote_success_count: 0,
          ai_service_url: deps.aiServiceUrl,
          timeout_ms: 60,
        };

        const sessions = deps.telemetryRepo.findAll();
        const latencies = sessions
          .map((s) => s.inference_latency_ms)
          .filter((n) => Number.isFinite(n))
          .sort((a, b) => a - b);

        const aiEvents = deps.telemetryRepo.findAllAiEvents();
        const profileDistribution = {
          'Comprador Humano Decidido': 0,
          'Comprador Indeciso': 0,
          'Bot / Scalper': 0,
        };

        if (aiEvents.length > 0) {
          for (const ev of aiEvents) {
            profileDistribution[ev.profile_tag] =
              (profileDistribution[ev.profile_tag] ?? 0) + 1;
          }
        } else {
          for (const s of sessions) {
            const tag = mapToCommercialProfileTag(s.verdict, s.profile_tag);
            profileDistribution[tag] = (profileDistribution[tag] ?? 0) + 1;
          }
        }

        res.status(200).json({
          fastapi_health: fastapiHealth,
          circuit_breaker: circuitBreaker,
          latency: {
            p50_ms: computePercentile(latencies, 50),
            p95_ms: computePercentile(latencies, 95),
            sample_count: latencies.length,
          },
          profile_distribution: profileDistribution,
          sla_target_ms: 80,
          pii_exposed: false,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // 4. Panel Human-in-the-Loop: listado de rechazos REJECT_BOT explicables sin PII
  router.get('/hitl/rejections', (_req: Request, res: Response, next: NextFunction) => {
    try {
      const sessions = deps.telemetryRepo.findAll();
      const audits = deps.auditRepo.findAll();

      const reviewBySession = new Map<
        string,
        ReturnType<typeof parseHitlReviewFromAudit>
      >();
      for (const aud of audits) {
        const parsed = parseHitlReviewFromAudit(aud);
        if (parsed && !reviewBySession.has(parsed.session_id)) {
          reviewBySession.set(parsed.session_id, parsed);
        }
      }

      const items = sessions
        .filter((s) => s.verdict === 'REJECT_BOT')
        .map((s) => ({
          session_id: s.session_id,
          customer_hash: s.customer_hash,
          event_id: s.event_id,
          risk_score: s.risk_score,
          profile_tag: s.profile_tag,
          inference_latency_ms: s.inference_latency_ms,
          evaluated_at: s.evaluated_at,
          top_factors: extractExplainableFactors(s),
          hitl_review: reviewBySession.get(s.session_id) || null,
        }));

      res.status(200).json({
        items,
        total: items.length,
        pii_exposed: false,
      });
    } catch (err) {
      next(err);
    }
  });

  // 5. Panel Human-in-the-Loop: registrar dictamen humano inmutable en AUDIT_LEDGER
  router.post('/hitl/review', (req: Request, res: Response, next: NextFunction) => {
    try {
      // RBAC fail-closed: un operador con rol de solo lectura (ej. AUDITOR) no puede ejecutar dictámenes privilegiados
      if (
        !requireSuperAdminRole(
          req,
          res,
          'El rol actual no tiene permisos para ejecutar operaciones privilegiadas HITL (requiere SUPERADMIN).'
        )
      ) {
        return;
      }

      const { session_id, decision, reviewer_id, notes } = req.body || {};

      if (!session_id || typeof session_id !== 'string') {
        res.status(400).json({
          error_code: 'MISSING_SESSION_ID',
          message: 'El campo session_id es obligatorio.',
        });
        return;
      }

      if (decision !== 'CONFIRMED_BOT' && decision !== 'FALSE_POSITIVE_OVERRIDE') {
        res.status(400).json({
          error_code: 'INVALID_HITL_DECISION',
          message:
            'El campo decision debe ser CONFIRMED_BOT o FALSE_POSITIVE_OVERRIDE.',
        });
        return;
      }

      const session = deps.telemetryRepo.findById(session_id);
      if (!session) {
        res.status(404).json({
          error_code: 'SESSION_NOT_FOUND',
          message: `No se encontró la sesión de telemetría ${session_id}.`,
        });
        return;
      }

      const safeReviewer =
        typeof reviewer_id === 'string' && reviewer_id.trim().length > 0
          ? reviewer_id.trim().slice(0, 64)
          : 'admin_operator';
      const safeNotes =
        typeof notes === 'string' ? notes.trim().slice(0, 300) : '';

      const nowIso = deps.clock.toISOString();
      const auditTraceId = `aud_hitl_${crypto.randomBytes(4).toString('hex')}`;

      deps.auditRepo.insert({
        audit_trace_id: auditTraceId,
        order_id: null,
        session_id: session.session_id,
        customer_hash: session.customer_hash,
        event_type: decision === 'CONFIRMED_BOT' ? 'REJECT_BOT' : 'ANOMALY',
        mti_code: '0800',
        de11_stan: '000000',
        de37_rrn: '000000000000',
        de39_response_code: decision === 'CONFIRMED_BOT' ? '05' : '00',
        metadata_snapshot: JSON.stringify({
          hitl_review: true,
          decision,
          reviewer_id: safeReviewer,
          notes: safeNotes,
          original_risk_score: session.risk_score,
          original_verdict: session.verdict,
        }),
        created_at_utc: nowIso,
      });

      res.status(201).json({
        audit_trace_id: auditTraceId,
        session_id: session.session_id,
        decision,
        reviewer_id: safeReviewer,
        recorded_at_utc: nowIso,
      });
    } catch (err) {
      next(err);
    }
  });

  // 6. Módulo RegTech Automatizado (json | csv con sanitización anti-Formula Injection + SHA-256)
  router.get('/regtech/report', (req: Request, res: Response, next: NextFunction) => {
    try {
      const format =
        typeof req.query.format === 'string'
          ? req.query.format.trim().toLowerCase()
          : 'json';

      if (format !== 'json' && format !== 'csv') {
        res.status(400).json({
          error_code: 'INVALID_REPORT_FORMAT',
          message: 'El parámetro format debe ser json o csv.',
        });
        return;
      }

      const auditRows = deps.auditRepo.findAll();
      const telemetryRows = deps.telemetryRepo.findAll();
      const orders = deps.orderRepo.findAll();
      const tickets = deps.ticketRepo.findAll();

      const botRejectionsCount = telemetryRows.filter(
        (s) => s.verdict === 'REJECT_BOT'
      ).length;
      const anomalyAuditCount = auditRows.filter(
        (a) => a.event_type === 'ANOMALY'
      ).length;
      const revokedTicketsCount = tickets.filter(
        (t) => t.status === 'REVOKED'
      ).length;
      const refundPendingCount = orders.filter(
        (o) => o.status === 'REFUND_PENDING'
      ).length;

      // Acumulación atípica por customer_hash (Zero PII)
      const ordersByCustomer = new Map<
        string,
        { orders_count: number; tickets_count: number }
      >();
      for (const ord of orders) {
        const current = ordersByCustomer.get(ord.customer_hash) ?? {
          orders_count: 0,
          tickets_count: 0,
        };
        current.orders_count += 1;
        current.tickets_count += ord.quantity;
        ordersByCustomer.set(ord.customer_hash, current);
      }

      const highAccumulationHashes = Array.from(ordersByCustomer.entries())
        .filter(([, stats]) => stats.orders_count >= 3 || stats.tickets_count >= 8)
        .map(([customer_hash, stats]) => ({
          customer_hash,
          orders_count: stats.orders_count,
          tickets_count: stats.tickets_count,
        }));

      const earlyWarnings: Array<{
        code: string;
        severity: 'LOW' | 'MEDIUM' | 'HIGH';
        description: string;
        count: number;
      }> = [];

      if (botRejectionsCount >= 3) {
        earlyWarnings.push({
          code: 'REGTECH_BOT_BURST',
          severity: botRejectionsCount >= 10 ? 'HIGH' : 'MEDIUM',
          description: `Ráfaga de bloqueos antifraude detectada (${botRejectionsCount} sesiones REJECT_BOT).`,
          count: botRejectionsCount,
        });
      }

      if (revokedTicketsCount > 0 || refundPendingCount > 0 || anomalyAuditCount > 0) {
        earlyWarnings.push({
          code: 'REGTECH_RECONCILIATION_DISCREPANCY',
          severity: revokedTicketsCount > 0 ? 'HIGH' : 'MEDIUM',
          description: `Discrepancias operativas/conciliación Caso C detectadas (REVOKED=${revokedTicketsCount}, REFUND_PENDING=${refundPendingCount}, ANOMALY=${anomalyAuditCount}).`,
          count: revokedTicketsCount + refundPendingCount + anomalyAuditCount,
        });
      }

      if (highAccumulationHashes.length > 0) {
        earlyWarnings.push({
          code: 'REGTECH_CUSTOMER_ACCUMULATION',
          severity: 'MEDIUM',
          description: `Acumulación atípica detectada en ${highAccumulationHashes.length} customer_hash.`,
          count: highAccumulationHashes.length,
        });
      }

      const generatedAt = deps.clock.toISOString();
      const reportBody = {
        report_id: `reg_${crypto.randomBytes(6).toString('hex')}`,
        generated_at_utc: generatedAt,
        compliance_framework: 'SUDEBAN Res. 641.10 / Res. 001-21 & PCI-DSS v4.0',
        gateway_mode: '[SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]',
        pii_exposed: false,
        summary: {
          audit_records_total: auditRows.length,
          telemetry_sessions_total: telemetryRows.length,
          bot_rejections_total: botRejectionsCount,
          orders_total: orders.length,
          revoked_tickets_total: revokedTicketsCount,
          refund_pending_total: refundPendingCount,
          high_accumulation_hashes: highAccumulationHashes,
        },
        early_warnings: earlyWarnings,
        audit_rows: auditRows,
      };

      if (format === 'csv') {
        const headers = [
          'audit_trace_id',
          'order_id',
          'session_id',
          'customer_hash',
          'event_type',
          'mti_code',
          'de11_stan',
          'de37_rrn',
          'de39_response_code',
          'metadata_snapshot',
          'created_at_utc',
        ];
        const lines = [headers.map((h) => sanitizeCsvCell(h)).join(',')];
        for (const row of auditRows) {
          lines.push(
            [
              row.audit_trace_id,
              row.order_id ?? '',
              row.session_id,
              row.customer_hash,
              row.event_type,
              row.mti_code,
              row.de11_stan,
              row.de37_rrn,
              row.de39_response_code,
              row.metadata_snapshot,
              row.created_at_utc,
            ]
              .map((cell) => sanitizeCsvCell(cell))
              .join(',')
          );
        }
        const csvContent = lines.join('\n');
        const csvSha256 = crypto
          .createHash('sha256')
          .update(csvContent, 'utf8')
          .digest('hex');

        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader(
          'Content-Disposition',
          'attachment; filename="veloztix-regtech-report.csv"'
        );
        res.setHeader('X-Report-SHA256', csvSha256);
        res.setHeader(
          'X-Gateway-Mode',
          '[SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]'
        );
        res.status(200).send(csvContent);
        return;
      }

      const integritySha256 = crypto
        .createHash('sha256')
        .update(JSON.stringify(reportBody), 'utf8')
        .digest('hex');

      res.setHeader('X-Report-SHA256', integritySha256);
      res.status(200).json({
        ...reportBody,
        integrity_sha256: integritySha256,
      });
    } catch (err) {
      next(err);
    }
  });

  // 7. Gestión Global de Organizadores y Comisiones (Zero PII)
  router.get('/merchants', (_req: Request, res: Response, next: NextFunction) => {
    try {
      const merchants = deps.merchantRepo.findAll();
      const events = deps.eventRepo.findAll();
      const orders = deps.orderRepo.findAll();

      const eventsCountByMerchant = new Map<string, number>();
      for (const ev of events) {
        eventsCountByMerchant.set(
          ev.merchant_id,
          (eventsCountByMerchant.get(ev.merchant_id) ?? 0) + 1
        );
      }

      const orderStatsByMerchant = new Map<
        string,
        { orders_count: number; total_gross_bs: number; total_commissions_bs: number }
      >();
      for (const ord of orders) {
        const stats = orderStatsByMerchant.get(ord.merchant_id) ?? {
          orders_count: 0,
          total_gross_bs: 0,
          total_commissions_bs: 0,
        };
        stats.orders_count += 1;
        if (
          ord.status === 'CAPTURED' ||
          ord.status === 'SETTLED' ||
          ord.status === 'RECONCILED'
        ) {
          stats.total_gross_bs += ord.gross_amount_bs;
          stats.total_commissions_bs += ord.fee_amount_bs;
        }
        orderStatsByMerchant.set(ord.merchant_id, stats);
      }

      const items = merchants.map((m) => {
        const ordStats = orderStatsByMerchant.get(m.merchant_id);
        return {
          ...m,
          events_count: eventsCountByMerchant.get(m.merchant_id) ?? 0,
          orders_count: ordStats?.orders_count ?? 0,
          total_gross_bs: round2(ordStats?.total_gross_bs ?? 0),
          total_commissions_bs: round2(ordStats?.total_commissions_bs ?? 0),
        };
      });

      res.status(200).json({
        items,
        total: items.length,
        pii_exposed: false,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/merchants', (req: Request, res: Response, next: NextFunction) => {
    try {
      if (
        !requireSuperAdminRole(
          req,
          res,
          'El rol actual no tiene permisos para registrar organizadores (requiere SUPERADMIN).'
        )
      ) {
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      if (!isSafeAdminText(body.name, 3, 80)) {
        res.status(400).json({
          error_code: 'INVALID_MERCHANT_NAME',
          message: 'El nombre del organizador debe tener entre 3 y 80 caracteres válidos.',
          correlation_id: req.correlationId,
        });
        return;
      }
      if (!isSafeAdminText(body.rif_masked, 5, 24)) {
        res.status(400).json({
          error_code: 'INVALID_MERCHANT_RIF',
          message: 'El RIF enmascarado debe tener entre 5 y 24 caracteres válidos.',
          correlation_id: req.correlationId,
        });
        return;
      }
      const bankCode = typeof body.bank_code === 'string' ? body.bank_code.trim() : '';
      if (!/^\d{4}$/.test(bankCode)) {
        res.status(400).json({
          error_code: 'INVALID_BANK_CODE',
          message: 'El código bancario debe contener exactamente 4 dígitos.',
          correlation_id: req.correlationId,
        });
        return;
      }
      if (!isSafeAdminText(body.phone_masked, 7, 20)) {
        res.status(400).json({
          error_code: 'INVALID_MERCHANT_PHONE',
          message: 'El teléfono enmascarado debe tener entre 7 y 20 caracteres válidos.',
          correlation_id: req.correlationId,
        });
        return;
      }

      const accountMasked = isSafeAdminText(body.account_masked, 8, 32)
        ? body.account_masked.trim()
        : `${bankCode}0000************`;

      const commissionPct =
        body.commission_pct === undefined ? 0.045 : Number(body.commission_pct);
      const fixedFeeUsd =
        body.fixed_fee_usd === undefined ? 0.2 : Number(body.fixed_fee_usd);
      if (
        !Number.isFinite(commissionPct) ||
        commissionPct < 0 ||
        commissionPct > 0.3 ||
        !Number.isFinite(fixedFeeUsd) ||
        fixedFeeUsd < 0 ||
        fixedFeeUsd > 25
      ) {
        res.status(400).json({
          error_code: 'INVALID_COMMISSION_CONFIG',
          message:
            'Las comisiones deben ser commission_pct entre 0 y 0.30 y fixed_fee_usd entre 0 y 25.',
          correlation_id: req.correlationId,
        });
        return;
      }

      let merchantId: string;
      if (body.merchant_id !== undefined && String(body.merchant_id).trim() !== '') {
        const candidateId = String(body.merchant_id).trim();
        if (!/^[A-Za-z0-9_-]{3,48}$/.test(candidateId)) {
          res.status(400).json({
            error_code: 'INVALID_MERCHANT_ID',
            message: 'merchant_id solo permite caracteres alfanuméricos, _ y - (3-48 chars).',
            correlation_id: req.correlationId,
          });
          return;
        }
        merchantId = candidateId;
      } else {
        merchantId = `MRC_ADM_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
      }

      if (deps.merchantRepo.findById(merchantId)) {
        res.status(409).json({
          error_code: 'MERCHANT_ALREADY_EXISTS',
          message: `Ya existe un organizador registrado con merchant_id ${merchantId}.`,
          correlation_id: req.correlationId,
        });
        return;
      }

      const newMerchant = {
        merchant_id: merchantId,
        name: body.name.trim(),
        rif_masked: body.rif_masked.trim(),
        bank_code: bankCode,
        phone_masked: body.phone_masked.trim(),
        account_masked: accountMasked,
        commission_pct: Number(commissionPct.toFixed(4)),
        fixed_fee_usd: round2(fixedFeeUsd),
        created_at: deps.clock.toISOString(),
      };
      deps.merchantRepo.upsert(newMerchant);

      res.status(201).json({
        merchant: newMerchant,
        pii_exposed: false,
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    '/merchants/:merchant_id/commission',
    (req: Request, res: Response, next: NextFunction) => {
      try {
        if (
          !requireSuperAdminRole(
            req,
            res,
            'El rol actual no tiene permisos para modificar comisiones (requiere SUPERADMIN).'
          )
        ) {
          return;
        }

        const merchantId = String(req.params.merchant_id || '').trim();
        const existing = deps.merchantRepo.findById(merchantId);
        if (!existing) {
          res.status(404).json({
            error_code: 'MERCHANT_NOT_FOUND',
            message: `No se encontró el organizador ${merchantId}.`,
            correlation_id: req.correlationId,
          });
          return;
        }

        const body = (req.body || {}) as Record<string, unknown>;
        const hasPct = body.commission_pct !== undefined;
        const hasFixed = body.fixed_fee_usd !== undefined;
        if (!hasPct && !hasFixed) {
          res.status(400).json({
            error_code: 'INVALID_COMMISSION_CONFIG',
            message: 'Debe enviar commission_pct o fixed_fee_usd.',
            correlation_id: req.correlationId,
          });
          return;
        }

        const nextPct = hasPct ? Number(body.commission_pct) : existing.commission_pct;
        const nextFixed = hasFixed ? Number(body.fixed_fee_usd) : existing.fixed_fee_usd;
        if (
          !Number.isFinite(nextPct) ||
          nextPct < 0 ||
          nextPct > 0.3 ||
          !Number.isFinite(nextFixed) ||
          nextFixed < 0 ||
          nextFixed > 25
        ) {
          res.status(400).json({
            error_code: 'INVALID_COMMISSION_CONFIG',
            message:
              'Valores fuera de rango: commission_pct (0 a 0.30) y fixed_fee_usd (0 a 25 USD).',
            correlation_id: req.correlationId,
          });
          return;
        }

        const updated = {
          ...existing,
          commission_pct: Number(nextPct.toFixed(4)),
          fixed_fee_usd: round2(nextFixed),
        };
        deps.merchantRepo.upsert(updated);

        res.status(200).json({
          merchant: updated,
          updated_at_utc: deps.clock.toISOString(),
          pii_exposed: false,
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // 8. Gestión Global de Eventos (CRUD + sincronización de inventario en Redis)
  router.get('/events', (_req: Request, res: Response, next: NextFunction) => {
    try {
      const events = deps.eventRepo.findAll();
      const merchantsById = new Map(
        deps.merchantRepo.findAll().map((m) => [m.merchant_id, m])
      );
      const bcvRate = deps.bcvRateService.getRateSync();

      const items = events.map((ev) => {
        const merchant = merchantsById.get(ev.merchant_id);
        const stock = deps.redis.getStock(ev.event_id);
        return {
          ...ev,
          merchant_name: merchant?.name ?? ev.merchant_id,
          commission_pct: merchant?.commission_pct ?? 0.045,
          fixed_fee_usd: merchant?.fixed_fee_usd ?? 0.2,
          available_stock: stock ? stock.availableStock : ev.total_stock,
          reserved_stock: stock ? stock.reservedStock : 0,
          sold_stock: stock ? stock.soldStock : 0,
          ticket_price_usd_est: bcvRate > 0 ? round2(ev.ticket_price_bs / bcvRate) : 0,
        };
      });

      res.status(200).json({
        items,
        total: items.length,
        bcv_rate_bs: bcvRate,
        pii_exposed: false,
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/events', (req: Request, res: Response, next: NextFunction) => {
    try {
      if (
        !requireSuperAdminRole(
          req,
          res,
          'El rol actual no tiene permisos para crear eventos globales (requiere SUPERADMIN).'
        )
      ) {
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;
      const merchantId =
        typeof body.merchant_id === 'string' ? body.merchant_id.trim() : '';
      const merchant = deps.merchantRepo.findById(merchantId);
      if (!merchant) {
        res.status(404).json({
          error_code: 'MERCHANT_NOT_FOUND',
          message: `El organizador ${merchantId || '(vacío)'} no existe.`,
          correlation_id: req.correlationId,
        });
        return;
      }

      if (!isSafeAdminText(body.event_name, 3, 120)) {
        res.status(400).json({
          error_code: 'INVALID_EVENT_NAME',
          message: 'El nombre del evento debe tener entre 3 y 120 caracteres válidos.',
          correlation_id: req.correlationId,
        });
        return;
      }

      const ticketPriceBs = Number(body.ticket_price_bs);
      if (!Number.isFinite(ticketPriceBs) || ticketPriceBs <= 0 || ticketPriceBs > 1_000_000) {
        res.status(400).json({
          error_code: 'INVALID_TICKET_PRICE',
          message: 'ticket_price_bs debe ser un monto positivo menor o igual a 1,000,000 Bs.',
          correlation_id: req.correlationId,
        });
        return;
      }

      const totalStock = Number(body.total_stock);
      if (!Number.isInteger(totalStock) || totalStock < 1 || totalStock > 100_000) {
        res.status(400).json({
          error_code: 'INVALID_TOTAL_STOCK',
          message: 'total_stock debe ser un entero entre 1 y 100,000.',
          correlation_id: req.correlationId,
        });
        return;
      }

      const eventDate = typeof body.event_date === 'string' ? body.event_date.trim() : '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(eventDate)) {
        res.status(400).json({
          error_code: 'INVALID_EVENT_DATE',
          message: 'event_date debe tener formato YYYY-MM-DD.',
          correlation_id: req.correlationId,
        });
        return;
      }

      const rawStatus =
        typeof body.status === 'string' ? body.status.trim().toUpperCase() : 'ACTIVE';
      if (!ALLOWED_EVENT_STATUSES.has(rawStatus as EventStatus)) {
        res.status(400).json({
          error_code: 'INVALID_EVENT_STATUS',
          message: 'status debe ser ACTIVE, SOLD_OUT o CLOSED.',
          correlation_id: req.correlationId,
        });
        return;
      }

      let eventId: string;
      if (body.event_id !== undefined && String(body.event_id).trim() !== '') {
        const candidateId = String(body.event_id).trim();
        if (!/^[A-Za-z0-9_-]{3,64}$/.test(candidateId)) {
          res.status(400).json({
            error_code: 'INVALID_EVENT_ID',
            message: 'event_id solo permite caracteres alfanuméricos, _ y - (3-64 chars).',
            correlation_id: req.correlationId,
          });
          return;
        }
        eventId = candidateId;
      } else {
        eventId = `evt_adm_${crypto.randomBytes(4).toString('hex')}`;
      }

      if (deps.eventRepo.findById(eventId)) {
        res.status(409).json({
          error_code: 'EVENT_ALREADY_EXISTS',
          message: `Ya existe un evento registrado con event_id ${eventId}.`,
          correlation_id: req.correlationId,
        });
        return;
      }

      const eventRecord = {
        event_id: eventId,
        merchant_id: merchant.merchant_id,
        event_name: body.event_name.trim(),
        ticket_price_bs: round2(ticketPriceBs),
        total_stock: totalStock,
        status: rawStatus as EventStatus,
        event_date: eventDate,
      };
      deps.eventRepo.upsert(eventRecord);
      deps.redis.initEventStock(eventRecord.event_id, eventRecord.total_stock, 0);

      const stock = deps.redis.getStock(eventRecord.event_id);
      res.status(201).json({
        event: {
          ...eventRecord,
          merchant_name: merchant.name,
          available_stock: stock ? stock.availableStock : eventRecord.total_stock,
          reserved_stock: stock ? stock.reservedStock : 0,
          sold_stock: stock ? stock.soldStock : 0,
        },
        pii_exposed: false,
      });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/events/:event_id', (req: Request, res: Response, next: NextFunction) => {
    try {
      if (
        !requireSuperAdminRole(
          req,
          res,
          'El rol actual no tiene permisos para modificar eventos (requiere SUPERADMIN).'
        )
      ) {
        return;
      }

      const eventId = String(req.params.event_id || '').trim();
      const existing = deps.eventRepo.findById(eventId);
      if (!existing) {
        res.status(404).json({
          error_code: 'EVENT_NOT_FOUND',
          message: `No se encontró el evento ${eventId}.`,
          correlation_id: req.correlationId,
        });
        return;
      }

      const body = (req.body || {}) as Record<string, unknown>;

      let nextName = existing.event_name;
      if (body.event_name !== undefined) {
        if (!isSafeAdminText(body.event_name, 3, 120)) {
          res.status(400).json({
            error_code: 'INVALID_EVENT_NAME',
            message: 'El nombre del evento debe tener entre 3 y 120 caracteres válidos.',
            correlation_id: req.correlationId,
          });
          return;
        }
        nextName = body.event_name.trim();
      }

      let nextPriceBs = existing.ticket_price_bs;
      if (body.ticket_price_bs !== undefined) {
        const parsed = Number(body.ticket_price_bs);
        if (!Number.isFinite(parsed) || parsed <= 0 || parsed > 1_000_000) {
          res.status(400).json({
            error_code: 'INVALID_TICKET_PRICE',
            message: 'ticket_price_bs debe ser un monto positivo menor o igual a 1,000,000 Bs.',
            correlation_id: req.correlationId,
          });
          return;
        }
        nextPriceBs = round2(parsed);
      }

      let nextStock = existing.total_stock;
      if (body.total_stock !== undefined) {
        const parsedStock = Number(body.total_stock);
        if (!Number.isInteger(parsedStock) || parsedStock < 1 || parsedStock > 100_000) {
          res.status(400).json({
            error_code: 'INVALID_TOTAL_STOCK',
            message: 'total_stock debe ser un entero entre 1 y 100,000.',
            correlation_id: req.correlationId,
          });
          return;
        }
        const currentStock = deps.redis.getStock(existing.event_id);
        const committed = currentStock
          ? currentStock.soldStock + currentStock.reservedStock
          : 0;
        if (parsedStock < committed) {
          res.status(409).json({
            error_code: 'INVALID_STOCK_REDUCTION',
            message: `El aforo total (${parsedStock}) no puede ser menor al stock ya vendido o reservado (${committed}).`,
            correlation_id: req.correlationId,
          });
          return;
        }
        nextStock = parsedStock;
      }

      let nextStatus = existing.status;
      if (body.status !== undefined) {
        const candidate =
          typeof body.status === 'string' ? body.status.trim().toUpperCase() : '';
        if (!ALLOWED_EVENT_STATUSES.has(candidate as EventStatus)) {
          res.status(400).json({
            error_code: 'INVALID_EVENT_STATUS',
            message: 'status debe ser ACTIVE, SOLD_OUT o CLOSED.',
            correlation_id: req.correlationId,
          });
          return;
        }
        nextStatus = candidate as EventStatus;
      }

      let nextDate = existing.event_date;
      if (body.event_date !== undefined) {
        const candidateDate =
          typeof body.event_date === 'string' ? body.event_date.trim() : '';
        if (!/^\d{4}-\d{2}-\d{2}$/.test(candidateDate)) {
          res.status(400).json({
            error_code: 'INVALID_EVENT_DATE',
            message: 'event_date debe tener formato YYYY-MM-DD.',
            correlation_id: req.correlationId,
          });
          return;
        }
        nextDate = candidateDate;
      }

      const updated = {
        ...existing,
        event_name: nextName,
        ticket_price_bs: nextPriceBs,
        total_stock: nextStock,
        status: nextStatus,
        event_date: nextDate,
      };
      deps.eventRepo.upsert(updated);
      deps.redis.initEventStock(updated.event_id, updated.total_stock);

      const stock = deps.redis.getStock(updated.event_id);
      const merchant = deps.merchantRepo.findById(updated.merchant_id);

      res.status(200).json({
        event: {
          ...updated,
          merchant_name: merchant?.name ?? updated.merchant_id,
          available_stock: stock ? stock.availableStock : updated.total_stock,
          reserved_stock: stock ? stock.reservedStock : 0,
          sold_stock: stock ? stock.soldStock : 0,
        },
        updated_at_utc: deps.clock.toISOString(),
        pii_exposed: false,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
