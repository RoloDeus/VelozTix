import { IClock, SystemClock } from './clock.js';

export type BcvRateSource = 'BCV_API_LIVE' | 'BCV_CACHE_STALE' | 'FALLBACK_ENV';

export interface BcvRateResponse {
  currency_pair: 'USD/VES';
  rate_bs: number;
  rounded_decimals: 2;
  source: BcvRateSource;
  updated_at: string;
  cached_until: string;
}

export interface IBcvRateService {
  getRate(): Promise<BcvRateResponse>;
  getRateSync(): number;
}

export interface BcvRateServiceOptions {
  apiUrl?: string;
  fallbackRate?: number;
  cacheTtlMs?: number;
  timeoutMs?: number;
  disableLiveFetch?: boolean;
  clock?: IClock;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export class BcvRateService implements IBcvRateService {
  private readonly apiUrl: string;
  private readonly fallbackRate: number;
  private readonly cacheTtlMs: number;
  private readonly failureCooldownMs = 60_000;
  private readonly timeoutMs: number;
  private readonly disableLiveFetch: boolean;
  private readonly clock: IClock;

  private cached: BcvRateResponse | null = null;
  private expiresAtMs = 0;
  private lastValidLiveRate: number | null = null;

  constructor(options: BcvRateServiceOptions = {}) {
    this.apiUrl =
      options.apiUrl ||
      process.env.BCV_RATE_API_URL ||
      'https://ve.dolarapi.com/v1/dolares/oficial';
    const rawFallback =
      options.fallbackRate ??
      (Number(process.env.BCV_FALLBACK_RATE || process.env.BCV_EXCHANGE_RATE) ||
        55.0);
    this.fallbackRate = round2(rawFallback);
    this.cacheTtlMs =
      options.cacheTtlMs ?? (Number(process.env.BCV_CACHE_TTL_MS) || 3_600_000);
    this.timeoutMs = options.timeoutMs ?? 2500;
    this.disableLiveFetch =
      options.disableLiveFetch ?? process.env.NODE_ENV === 'test';
    this.clock = options.clock ?? new SystemClock();
  }

  getRateSync(): number {
    if (this.cached && this.clock.nowMs() < this.expiresAtMs) {
      return this.cached.rate_bs;
    }
    return this.lastValidLiveRate ?? this.fallbackRate;
  }

  async getRate(): Promise<BcvRateResponse> {
    const nowMs = this.clock.nowMs();

    if (this.cached && nowMs < this.expiresAtMs) {
      return this.cached;
    }

    if (this.disableLiveFetch) {
      return this.cacheAndReturnDegraded(nowMs);
    }

    try {
      const response = await fetch(this.apiUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (!response.ok) {
        return this.cacheAndReturnDegraded(nowMs);
      }

      const data = (await response.json()) as Record<string, unknown>;
      const candidate =
        data?.promedio ?? data?.venta ?? data?.precio ?? data?.rate;
      const numericRate =
        typeof candidate === 'number' ? candidate : Number(candidate);

      if (!Number.isFinite(numericRate) || numericRate <= 0) {
        return this.cacheAndReturnDegraded(nowMs);
      }

      const rateBs = round2(numericRate);
      this.lastValidLiveRate = rateBs;
      const updatedAt = new Date(nowMs).toISOString();
      const cachedUntil = new Date(nowMs + this.cacheTtlMs).toISOString();

      this.cached = {
        currency_pair: 'USD/VES',
        rate_bs: rateBs,
        rounded_decimals: 2,
        source: 'BCV_API_LIVE',
        updated_at: updatedAt,
        cached_until: cachedUntil,
      };
      this.expiresAtMs = nowMs + this.cacheTtlMs;

      return this.cached;
    } catch {
      return this.cacheAndReturnDegraded(nowMs);
    }
  }

  private cacheAndReturnDegraded(nowMs: number): BcvRateResponse {
    // Author's anti-vibecoding note: stale-while-revalidate con cooldown de 60s para evitar timeouts repetidos en checkout
    const updatedAt = new Date(nowMs).toISOString();
    const cachedUntil = new Date(nowMs + this.failureCooldownMs).toISOString();

    const response: BcvRateResponse =
      this.lastValidLiveRate !== null
        ? {
            currency_pair: 'USD/VES',
            rate_bs: this.lastValidLiveRate,
            rounded_decimals: 2,
            source: 'BCV_CACHE_STALE',
            updated_at: updatedAt,
            cached_until: cachedUntil,
          }
        : {
            currency_pair: 'USD/VES',
            rate_bs: this.fallbackRate,
            rounded_decimals: 2,
            source: 'FALLBACK_ENV',
            updated_at: updatedAt,
            cached_until: cachedUntil,
          };

    this.cached = response;
    this.expiresAtMs = nowMs + this.failureCooldownMs;
    return response;
  }
}
