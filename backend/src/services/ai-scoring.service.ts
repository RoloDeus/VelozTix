import crypto from 'node:crypto';
import { ProfileTag, Verdict } from '../types/domain.js';
import { AiEvaluationDto, WebBehaviorTelemetryDto } from '../types/openapi.js';

export interface AiEvaluationContext {
  customerHash?: string;
  ipRequestFrequency5m?: number;
  ticketQuantity?: number;
  ipRequests5m?: number;
}

export interface AiCircuitBreakerStats {
  state: 'OPEN' | 'CLOSED';
  open_until_iso: string | null;
  open_count: number;
  fallback_count: number;
  remote_success_count: number;
  ai_service_url: string;
  timeout_ms: number;
}

export interface IBehaviorAiEngine {
  evaluate(
    telemetry: WebBehaviorTelemetryDto,
    context?: AiEvaluationContext
  ): Promise<AiEvaluationDto>;
  getCircuitBreakerStats?(): AiCircuitBreakerStats;
}

export interface BehaviorAiServiceOptions {
  aiServiceUrl?: string;
  aiTimeoutMs?: number;
  aiInternalToken?: string;
}

/**
 * Motor de Inferencia IA de Comportamiento y Antifraude (VelozTix Behavior & Fraud Intelligence).
 * Prioriza el microservicio FastAPI en tiempo real (`ml/service.py` -> `veloz_ai_model.joblib`,
 * `HYBRID_ML_POLICY_GUARD`, timeout 60 ms con circuit breaker) y conmuta de forma determinística
 * al motor de reglas TypeScript si el microservicio no está disponible, cumpliendo SLA < 80 ms.
 */
export class BehaviorAiService implements IBehaviorAiEngine {
  private static circuitOpenByUrl = new Map<string, number>();

  private readonly aiServiceUrl: string;
  private readonly aiTimeoutMs: number;
  private readonly aiInternalToken: string;
  private readonly circuitCooldownMs = 15_000;
  private openCount = 0;
  private fallbackCount = 0;
  private remoteSuccessCount = 0;

  constructor(options: BehaviorAiServiceOptions = {}) {
    this.aiServiceUrl = (
      options.aiServiceUrl ||
      process.env.AI_SERVICE_URL ||
      'http://127.0.0.1:8001'
    ).replace(/\/+$/, '');
    this.aiTimeoutMs = options.aiTimeoutMs ?? (Number(process.env.AI_TIMEOUT_MS) || 60);

    // Author's anti-vibecoding note: cero secretos literales en código; fail-closed en producción
    const envToken = options.aiInternalToken || process.env.AI_INTERNAL_TOKEN?.trim();
    if (process.env.NODE_ENV === 'production' && !envToken) {
      throw new Error('AI_INTERNAL_TOKEN is required in production (fail-closed).');
    }
    this.aiInternalToken = envToken || crypto.randomBytes(24).toString('hex');
  }

  getCircuitBreakerStats(): AiCircuitBreakerStats {
    const openUntil = BehaviorAiService.circuitOpenByUrl.get(this.aiServiceUrl) ?? 0;
    const isOpen = Date.now() < openUntil;
    return {
      state: isOpen ? 'OPEN' : 'CLOSED',
      open_until_iso: isOpen ? new Date(openUntil).toISOString() : null,
      open_count: this.openCount,
      fallback_count: this.fallbackCount,
      remote_success_count: this.remoteSuccessCount,
      ai_service_url: this.aiServiceUrl,
      timeout_ms: this.aiTimeoutMs,
    };
  }

  private openCircuit(): void {
    this.openCount += 1;
    BehaviorAiService.circuitOpenByUrl.set(
      this.aiServiceUrl,
      Date.now() + this.circuitCooldownMs
    );
  }

  async evaluate(
    telemetry: WebBehaviorTelemetryDto,
    context?: AiEvaluationContext
  ): Promise<AiEvaluationDto> {
    const startTime = performance.now();
    const openUntil = BehaviorAiService.circuitOpenByUrl.get(this.aiServiceUrl) ?? 0;

    if (Date.now() >= openUntil && this.aiServiceUrl) {
      const mlResult = await this.tryRemoteMlInference(telemetry, context, startTime);
      if (mlResult) {
        this.remoteSuccessCount += 1;
        return mlResult;
      }
    }

    this.fallbackCount += 1;
    return this.evaluateWithTsHeuristicFallback(telemetry, context, startTime);
  }

  private async tryRemoteMlInference(
    telemetry: WebBehaviorTelemetryDto,
    context: AiEvaluationContext | undefined,
    startTime: number
  ): Promise<AiEvaluationDto | null> {
    try {
      const payload = {
        customer_hash: context?.customerHash || 'chash_anonymous',
        dwell_time: telemetry.dwell_time,
        scroll_depth: telemetry.scroll_depth,
        checkout_fill_time_ms: telemetry.checkout_fill_time_ms,
        avg_flight_time_ms: telemetry.keystroke_dynamics?.avg_flight_time_ms ?? 120,
        cursor_linearity_index:
          telemetry.keystroke_dynamics?.cursor_linearity_index ?? 0.3,
        copy_paste_flag: Boolean(telemetry.copy_paste_flag),
        tab_switch_count: telemetry.tab_switch_count,
        ip_request_frequency_5m:
          context?.ipRequestFrequency5m ??
          context?.ipRequests5m ??
          telemetry.ip_request_frequency_5m ??
          1,
      };

      const res = await fetch(`${this.aiServiceUrl}/internal/v1/evaluate`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Internal-Service-Token': this.aiInternalToken,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(this.aiTimeoutMs),
      });

      if (!res.ok) {
        this.openCircuit();
        return null;
      }

      const data = (await res.json()) as Partial<AiEvaluationDto>;
      if (
        (data.verdict !== 'APPROVE' && data.verdict !== 'REJECT_BOT') ||
        typeof data.risk_score !== 'number' ||
        !data.profile_tag
      ) {
        this.openCircuit();
        return null;
      }

      const elapsedMs = Math.max(1, Math.round(performance.now() - startTime));
      return {
        verdict: data.verdict,
        risk_score: data.risk_score,
        profile_tag: data.profile_tag,
        inference_latency_ms: data.inference_latency_ms ?? elapsedMs,
        model_version: data.model_version || '1.0.0',
        inference_engine: 'ml-random-forest',
        decision_mode: data.decision_mode || 'HYBRID_ML_POLICY_GUARD',
      };
    } catch {
      this.openCircuit();
      return null;
    }
  }

  private evaluateWithTsHeuristicFallback(
    telemetry: WebBehaviorTelemetryDto,
    context: AiEvaluationContext | undefined,
    startTime: number
  ): AiEvaluationDto {
    const {
      dwell_time,
      scroll_depth,
      checkout_fill_time_ms,
      keystroke_dynamics,
      copy_paste_flag,
      tab_switch_count,
    } = telemetry;

    const linearity = keystroke_dynamics?.cursor_linearity_index ?? 0.3;
    const avgFlight = keystroke_dynamics?.avg_flight_time_ms ?? 120;
    const ipReqFreq =
      context?.ipRequestFrequency5m ??
      context?.ipRequests5m ??
      telemetry.ip_request_frequency_5m ??
      1;
    const ticketQty = context?.ticketQuantity ?? 1;

    // Directiva técnica de detección antifraude:
    // Bot si checkout_fill_time_ms < 800 O (copy_paste_flag == true con cursor_linearity_index > 0.8)
    // O ráfaga masiva de scalping por ventana de 5 minutos
    const isBotDetected =
      checkout_fill_time_ms < 800 ||
      (copy_paste_flag === true && linearity > 0.8) ||
      (ipReqFreq >= 12 && ticketQty >= 5) ||
      ipReqFreq >= 20;

    let score = 0.08;

    if (isBotDetected) {
      score = 0.96;
    } else {
      if (copy_paste_flag) score += 0.12;
      if (linearity > 0.7) score += 0.15;
      if (scroll_depth > 20) score -= 0.03;
      if (avgFlight >= 60 && avgFlight <= 350) score -= 0.03;
      if (dwell_time < 3000) score += 0.2;
      if (ipReqFreq >= 8) score += 0.25;
    }

    const normalizedScore = Number(Math.min(0.99, Math.max(0.02, score)).toFixed(2));
    const isBot = isBotDetected || normalizedScore >= 0.85;
    const verdict: Verdict = isBot ? 'REJECT_BOT' : 'APPROVE';

    let profileTag: ProfileTag = 'FAN_DECIDIDO';
    if (isBot) {
      profileTag = 'RIESGO_MODERADO';
    } else if (tab_switch_count >= 2 || dwell_time > 35000) {
      profileTag = 'COMPRADOR_INDECISO';
    } else if (normalizedScore >= 0.4) {
      profileTag = 'RIESGO_MODERADO';
    }

    const elapsedMs = Math.max(1, Math.round(performance.now() - startTime));

    return {
      verdict,
      risk_score: isBot ? Math.max(0.92, normalizedScore) : normalizedScore,
      profile_tag: profileTag,
      inference_latency_ms: elapsedMs,
      model_version: 'heuristic-v1',
      inference_engine: 'ts-heuristic-fallback',
      decision_mode: 'TS_HEURISTIC_FALLBACK',
    };
  }
}
