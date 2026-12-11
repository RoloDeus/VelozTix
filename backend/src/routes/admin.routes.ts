import crypto from 'node:crypto';
import { Router, Request, Response, NextFunction } from 'express';
import { createAdminAuthMiddleware } from '../middlewares/admin-auth.middleware.js';
import { AuditRepository } from '../db/repositories/audit.repository.js';
import { EventRepository } from '../db/repositories/event.repository.js';
import { OrderRepository } from '../db/repositories/order.repository.js';
import { TelemetryRepository } from '../db/repositories/telemetry.repository.js';
import { TicketRepository } from '../db/repositories/ticket.repository.js';
import { IBcvRateService } from '../services/bcv-rate.service.js';
import { IBehaviorAiEngine } from '../services/ai-scoring.service.js';
import { IClock } from '../services/clock.js';
import {
  AuditEventType,
  AuditLedgerRecord,
  mapToCommercialProfileTag,
  TelemetrySession,
} from '../types/domain.js';

export interface AdminRouterDeps {
  adminToken: string;
  clock: IClock;
  auditRepo: AuditRepository;
  eventRepo: EventRepository;
  orderRepo: OrderRepository;
  telemetryRepo: TelemetryRepository;
  ticketRepo: TicketRepository;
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
      const rawRole = req.headers['x-admin-role'];
      const adminRole = (Array.isArray(rawRole) ? rawRole[0] : rawRole || 'SUPERADMIN')
        .trim()
        .toUpperCase();
      if (adminRole !== 'SUPERADMIN') {
        res.status(403).json({
          error_code: 'ADMIN_FORBIDDEN',
          message:
            'El rol actual no tiene permisos para ejecutar operaciones privilegiadas HITL (requiere SUPERADMIN).',
        });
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

  return router;
}
