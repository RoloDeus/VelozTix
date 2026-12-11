import { IClock } from './clock.js';
import { TelemetryRepository } from '../db/repositories/telemetry.repository.js';
import { OrderRepository } from '../db/repositories/order.repository.js';
import { TicketRepository } from '../db/repositories/ticket.repository.js';
import { CommercialProfileTag, Verdict } from '../types/domain.js';

export interface MerchantInsightsResponseDto {
  total_sessions_evaluated: number;
  total_event_views: number;
  settled_orders_count: number;
  total_tickets_sold: number;
  active_unused_tickets: number;
  redeemed_tickets: number;
  attendance_rate_pct: number;
  conversion_rate_pct: number;
  profile_distribution: {
    direct_fans_count: number;
    direct_fans_pct: number;
    indecisive_buyers_count: number;
    indecisive_buyers_pct: number;
    bots_blocked_count: number;
    bots_blocked_pct: number;
    by_label: Record<CommercialProfileTag, number>;
  };
  anti_bot_protection: {
    rejected_bot_attempts: number;
    protected_tickets_count: number;
  };
  ai_latency_ms: {
    avg_ms: number;
    p95_ms: number;
    sla_target_ms: number;
    sla_compliant: boolean;
  };
  recent_evaluations: Array<{
    session_id: string;
    customer_hash_short: string;
    event_id: string;
    risk_score: number;
    verdict: Verdict;
    profile_tag: CommercialProfileTag;
    inference_latency_ms: number;
    evaluated_at: string;
  }>;
  data_source: 'live_sqlite_ai_engine';
  generated_at: string;
}

/**
 * Servicio de Inteligencia Comercial VelozTix Pro (Equipo 3).
 * Agrega en tiempo real las salidas anonimizadas del motor de IA almacenadas en AI_TELEMETRY_EVENTS
 * sin exponer ningún dato identificatorio (PII) — Cumplimiento SUDEBAN 641.10 y 001-21 / PCI-DSS v4.0.
 */
export class AnalyticsService {
  private trackedEventViews = 0;

  constructor(
    private clock: IClock,
    private telemetryRepo: TelemetryRepository,
    private orderRepo: OrderRepository,
    private ticketRepo?: TicketRepository
  ) {}

  recordEventView(): number {
    this.trackedEventViews += 1;
    return this.trackedEventViews;
  }

  getMerchantInsights(): MerchantInsightsResponseDto {
    const aiEvents = this.telemetryRepo.findAllAiEvents();
    const orders = this.orderRepo.findAll();

    const totalSessionsEvaluated = aiEvents.length;
    const totalEventViews = Math.max(
      this.trackedEventViews,
      totalSessionsEvaluated
    );

    const settledOrders = orders.filter(
      (o) =>
        o.status === 'CAPTURED' ||
        o.status === 'SETTLED' ||
        o.status === 'RECONCILED'
    );
    const settledOrdersCount = settledOrders.length;
    const totalTicketsSold = settledOrders.reduce(
      (sum, o) => sum + o.quantity,
      0
    );

    const allTickets = this.ticketRepo ? this.ticketRepo.findAll() : [];
    const activeUnusedTickets = allTickets.filter(
      (t) => t.status === 'ACTIVE'
    ).length;
    const redeemedTickets = allTickets.filter((t) => t.status === 'USED').length;
    const validAttendanceDenominator = activeUnusedTickets + redeemedTickets;
    const attendanceRatePct =
      validAttendanceDenominator > 0
        ? Number(((redeemedTickets / validAttendanceDenominator) * 100).toFixed(1))
        : 0;

    const conversionRatePct =
      totalSessionsEvaluated > 0
        ? Number(
            Math.min(
              100,
              (settledOrdersCount / totalSessionsEvaluated) * 100
            ).toFixed(1)
          )
        : 0;

    let directFansCount = 0;
    let indecisiveBuyersCount = 0;
    let botsBlockedCount = 0;
    let protectedTicketsCount = 0;

    for (const ev of aiEvents) {
      if (ev.verdict === 'REJECT_BOT' || ev.profile_tag === 'Bot / Scalper') {
        botsBlockedCount += 1;
        protectedTicketsCount += ev.requested_quantity || 1;
      } else if (ev.profile_tag === 'Comprador Indeciso') {
        indecisiveBuyersCount += 1;
      } else {
        directFansCount += 1;
      }
    }

    const approvedHumanTotal = directFansCount + indecisiveBuyersCount;
    const directFansPct =
      approvedHumanTotal > 0
        ? Math.round((directFansCount / approvedHumanTotal) * 100)
        : 0;
    const indecisiveBuyersPct =
      approvedHumanTotal > 0 ? 100 - directFansPct : 0;
    const botsBlockedPct =
      totalSessionsEvaluated > 0
        ? Number(((botsBlockedCount / totalSessionsEvaluated) * 100).toFixed(1))
        : 0;

    const latencies = aiEvents
      .map((e) => e.inference_latency_ms)
      .sort((a, b) => a - b);

    const avgMs =
      latencies.length > 0
        ? Number(
            (
              latencies.reduce((sum, ms) => sum + ms, 0) / latencies.length
            ).toFixed(1)
          )
        : 0;

    const p95Index =
      latencies.length > 0
        ? Math.min(latencies.length - 1, Math.ceil(latencies.length * 0.95) - 1)
        : 0;
    const p95Ms = latencies.length > 0 ? latencies[p95Index] : 0;

    const recentEvaluations = aiEvents.slice(0, 10).map((ev) => ({
      session_id: ev.session_id,
      customer_hash_short: `${ev.customer_hash.slice(0, 14)}...`,
      event_id: ev.event_id,
      risk_score: ev.risk_score,
      verdict: ev.verdict,
      profile_tag: ev.profile_tag,
      inference_latency_ms: ev.inference_latency_ms,
      evaluated_at: ev.evaluated_at,
    }));

    return {
      total_sessions_evaluated: totalSessionsEvaluated,
      total_event_views: totalEventViews,
      settled_orders_count: settledOrdersCount,
      total_tickets_sold: totalTicketsSold,
      active_unused_tickets: activeUnusedTickets,
      redeemed_tickets: redeemedTickets,
      attendance_rate_pct: attendanceRatePct,
      conversion_rate_pct: conversionRatePct,
      profile_distribution: {
        direct_fans_count: directFansCount,
        direct_fans_pct: directFansPct,
        indecisive_buyers_count: indecisiveBuyersCount,
        indecisive_buyers_pct: indecisiveBuyersPct,
        bots_blocked_count: botsBlockedCount,
        bots_blocked_pct: botsBlockedPct,
        by_label: {
          'Comprador Humano Decidido': directFansCount,
          'Comprador Indeciso': indecisiveBuyersCount,
          'Bot / Scalper': botsBlockedCount,
        },
      },
      anti_bot_protection: {
        rejected_bot_attempts: botsBlockedCount,
        protected_tickets_count: protectedTicketsCount,
      },
      ai_latency_ms: {
        avg_ms: avgMs,
        p95_ms: p95Ms,
        sla_target_ms: 80,
        sla_compliant: p95Ms < 80,
      },
      recent_evaluations: recentEvaluations,
      data_source: 'live_sqlite_ai_engine',
      generated_at: this.clock.toISOString(),
    };
  }
}
