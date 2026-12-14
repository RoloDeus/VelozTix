import { IClock } from './clock.js';

/**
 * Esquema de Doble TTL (Two-Tier Reservation Hold) — VelozTix (Equipo 3):
 * - Nivel 1 (`PAYMENT_TTL_SECONDS = 300` / 5 min): ventana de vigencia de la orden de pago y QR dinámico.
 * - Nivel 2 (`INVENTORY_HOLD_TTL_SECONDS = 1200` / 20 min): soft-lock de inventario por `(event_id, customer_hash)`
 *   para que el comprador no pierda sus entradas si la orden de pago vence por red/túnel/demora.
 */
export const RESERVATION_TTL_SECONDS = 300;
export const PAYMENT_TTL_SECONDS = RESERVATION_TTL_SECONDS;
export const INVENTORY_HOLD_TTL_SECONDS = 1200;

export interface StockState {
  totalStock: number;
  availableStock: number;
  reservedStock: number;
  soldStock: number;
}

export interface ReservationRecord {
  orderId: string;
  eventId: string;
  quantity: number;
  expiresAtMs: number;
  customerHash?: string;
}

export interface InventoryHoldRecord {
  key: string;
  eventId: string;
  customerHash: string;
  quantity: number;
  expiresAtMs: number;
  activeOrderId: string | null;
}

export interface IdempotencyRecord {
  key: string;
  fingerprint: string;
  statusCode: number;
  responseBody: any;
  headers?: Record<string, string>;
  expiresAtMs: number;
}

export type ReservationExpiredListener = (
  orderId: string,
  eventId: string,
  quantity: number
) => void;

function buildHoldKey(eventId: string, customerHash: string): string {
  return `hold:${eventId}:${customerHash}`;
}

export class InMemoryRedisService {
  private clock: IClock;
  private stockMap = new Map<string, StockState>();
  private reservations = new Map<string, ReservationRecord>();
  private inventoryHolds = new Map<string, InventoryHoldRecord>();
  private idempotencyStore = new Map<string, IdempotencyRecord>();
  private rateWindowStore = new Map<string, number[]>();
  private expirationListeners: ReservationExpiredListener[] = [];
  private sweepTimer: NodeJS.Timeout | null = null;

  constructor(clock: IClock, startAutoSweep = true) {
    this.clock = clock;
    if (startAutoSweep) {
      // Auto-sweep expired reservations every 5 seconds
      this.sweepTimer = setInterval(() => {
        this.sweepExpiredReservations();
      }, 5000);
      if (this.sweepTimer.unref) {
        this.sweepTimer.unref();
      }
    }
  }

  stop(): void {
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
  }

  // ==========================================
  // Stock & Two-Tier Reservation Hold
  // ==========================================
  initEventStock(eventId: string, totalStock: number, soldStock = 0): void {
    const existing = this.stockMap.get(eventId);
    const sold = existing ? existing.soldStock : soldStock;
    const reserved = existing ? existing.reservedStock : 0;
    const available = Math.max(0, totalStock - sold - reserved);

    this.stockMap.set(eventId, {
      totalStock,
      availableStock: available,
      reservedStock: reserved,
      soldStock: sold,
    });
  }

  getStock(eventId: string): StockState | null {
    this.sweepExpiredReservations();
    const state = this.stockMap.get(eventId);
    return state ? { ...state } : null;
  }

  getInventoryHold(eventId: string, customerHash: string): InventoryHoldRecord | null {
    this.sweepExpiredReservations();
    if (!customerHash) return null;
    const hold = this.inventoryHolds.get(buildHoldKey(eventId, customerHash));
    if (!hold || hold.expiresAtMs <= this.clock.nowMs()) {
      return null;
    }
    return { ...hold };
  }

  getAvailableStockForCustomer(eventId: string, customerHash?: string): number {
    this.sweepExpiredReservations();
    const state = this.stockMap.get(eventId);
    if (!state) return 0;
    if (!customerHash) return state.availableStock;
    const hold = this.inventoryHolds.get(buildHoldKey(eventId, customerHash));
    if (hold && hold.expiresAtMs > this.clock.nowMs()) {
      return state.availableStock + hold.quantity;
    }
    return state.availableStock;
  }

  reserveStock(
    eventId: string,
    orderId: string,
    quantity: number,
    ttlSeconds = RESERVATION_TTL_SECONDS,
    customerHash?: string
  ): boolean {
    this.sweepExpiredReservations();

    const state = this.stockMap.get(eventId);
    if (!state || quantity <= 0) {
      return false;
    }

    const nowMs = this.clock.nowMs();
    const paymentExpiresAtMs = nowMs + ttlSeconds * 1000;

    if (customerHash) {
      const holdKey = buildHoldKey(eventId, customerHash);
      const existingHold = this.inventoryHolds.get(holdKey);

      if (existingHold && existingHold.expiresAtMs > nowMs) {
        if (quantity > existingHold.quantity) {
          const extraNeeded = quantity - existingHold.quantity;
          if (state.availableStock < extraNeeded) {
            // Rechaza por stock insuficiente sin destruir el soft-lock previo
            return false;
          }
          state.availableStock -= extraNeeded;
          state.reservedStock += extraNeeded;
        } else if (quantity < existingHold.quantity) {
          const toRelease = existingHold.quantity - quantity;
          state.reservedStock = Math.max(0, state.reservedStock - toRelease);
          state.availableStock += toRelease;
        }

        if (existingHold.activeOrderId && existingHold.activeOrderId !== orderId) {
          this.reservations.delete(existingHold.activeOrderId);
        }

        // Conserva la ventana original del hold de 1200s y reinicia únicamente el reloj de pago de 300s
        existingHold.quantity = quantity;
        existingHold.activeOrderId = orderId;

        this.reservations.set(orderId, {
          orderId,
          eventId,
          quantity,
          expiresAtMs: paymentExpiresAtMs,
          customerHash,
        });
        return true;
      }
    }

    if (state.availableStock < quantity) {
      return false;
    }

    state.availableStock -= quantity;
    state.reservedStock += quantity;

    this.reservations.set(orderId, {
      orderId,
      eventId,
      quantity,
      expiresAtMs: paymentExpiresAtMs,
      customerHash,
    });

    if (customerHash) {
      const holdKey = buildHoldKey(eventId, customerHash);
      this.inventoryHolds.set(holdKey, {
        key: holdKey,
        eventId,
        customerHash,
        quantity,
        expiresAtMs: nowMs + INVENTORY_HOLD_TTL_SECONDS * 1000,
        activeOrderId: orderId,
      });
    }

    return true;
  }

  confirmReservation(orderId: string): boolean {
    this.sweepExpiredReservations();

    const res = this.reservations.get(orderId);
    if (!res) {
      return false;
    }

    const state = this.stockMap.get(res.eventId);
    if (state) {
      state.reservedStock = Math.max(0, state.reservedStock - res.quantity);
      state.soldStock += res.quantity;
    }

    this.reservations.delete(orderId);
    if (res.customerHash) {
      const holdKey = buildHoldKey(res.eventId, res.customerHash);
      const hold = this.inventoryHolds.get(holdKey);
      if (hold && (hold.activeOrderId === orderId || hold.activeOrderId === null)) {
        this.inventoryHolds.delete(holdKey);
      }
    }
    return true;
  }

  releaseReservation(orderId: string, _reason?: string): boolean {
    const res = this.reservations.get(orderId);
    if (!res) {
      return false;
    }

    const state = this.stockMap.get(res.eventId);
    if (state) {
      state.reservedStock = Math.max(0, state.reservedStock - res.quantity);
      state.availableStock += res.quantity;
    }

    this.reservations.delete(orderId);
    if (res.customerHash) {
      const holdKey = buildHoldKey(res.eventId, res.customerHash);
      const hold = this.inventoryHolds.get(holdKey);
      if (hold && hold.activeOrderId === orderId) {
        this.inventoryHolds.delete(holdKey);
      }
    }
    return true;
  }

  getReservation(orderId: string): ReservationRecord | null {
    this.sweepExpiredReservations();
    const res = this.reservations.get(orderId);
    return res ? { ...res } : null;
  }

  /**
   * Fuerza la expiración de Nivel 1 (TTL de pago 5 min) preservando el Soft-Lock de 20 min
   * para que el cupo siga descontado del stock público (`availableStock`) y retenido en `reservedStock`.
   */
  expirePaymentKeepHold(orderId: string): {
    expired: boolean;
    holdActive: boolean;
    holdExpiresAtMs: number | null;
    stock: StockState | null;
  } {
    const res = this.reservations.get(orderId);
    if (!res) {
      return { expired: false, holdActive: false, holdExpiresAtMs: null, stock: null };
    }

    const { eventId, customerHash } = res;
    res.expiresAtMs = this.clock.nowMs();
    this.sweepExpiredReservations();

    const hold = customerHash ? this.getInventoryHold(eventId, customerHash) : null;
    return {
      expired: true,
      holdActive: Boolean(hold),
      holdExpiresAtMs: hold ? hold.expiresAtMs : null,
      stock: this.getStock(eventId),
    };
  }

  /**
   * Simula estado Sold Out (0 disponibles) para demostración de flujo agotado.
   */
  setEventSoldOut(eventId: string): StockState | null {
    const state = this.stockMap.get(eventId);
    if (!state) return null;

    for (const [orderId, res] of this.reservations.entries()) {
      if (res.eventId === eventId) {
        this.reservations.delete(orderId);
      }
    }
    for (const [holdKey, hold] of this.inventoryHolds.entries()) {
      if (hold.eventId === eventId) {
        this.inventoryHolds.delete(holdKey);
      }
    }

    state.availableStock = 0;
    state.reservedStock = 0;
    state.soldStock = state.totalStock;
    return { ...state };
  }

  /**
   * Restaura el inventario de un evento a su aforo original limpio (para demostración de flujo).
   */
  restockEvent(eventId: string, originalTotalStock?: number): StockState | null {
    const state = this.stockMap.get(eventId);
    const total = originalTotalStock ?? state?.totalStock;
    if (total === undefined) return null;

    for (const [orderId, res] of this.reservations.entries()) {
      if (res.eventId === eventId) {
        this.reservations.delete(orderId);
      }
    }
    for (const [holdKey, hold] of this.inventoryHolds.entries()) {
      if (hold.eventId === eventId) {
        this.inventoryHolds.delete(holdKey);
      }
    }

    const nextState: StockState = {
      totalStock: total,
      availableStock: total,
      reservedStock: 0,
      soldStock: 0,
    };
    this.stockMap.set(eventId, nextState);
    return { ...nextState };
  }

  onReservationExpired(listener: ReservationExpiredListener): void {
    this.expirationListeners.push(listener);
  }

  sweepExpiredReservations(): string[] {
    const now = this.clock.nowMs();
    const expiredOrderIds: string[] = [];

    // 1. Nivel 1 (Payment TTL 300s): si la orden caduca, transfiere retención al soft-lock (si sigue vigente)
    for (const [orderId, res] of this.reservations.entries()) {
      if (res.expiresAtMs <= now) {
        expiredOrderIds.push(orderId);

        const hold = res.customerHash
          ? this.inventoryHolds.get(buildHoldKey(res.eventId, res.customerHash))
          : undefined;
        const hasValidHold =
          hold !== undefined &&
          hold.expiresAtMs > now &&
          hold.activeOrderId === orderId;

        if (hasValidHold && hold) {
          hold.activeOrderId = null;
        } else {
          const state = this.stockMap.get(res.eventId);
          if (state) {
            state.reservedStock = Math.max(0, state.reservedStock - res.quantity);
            state.availableStock += res.quantity;
          }
          if (hold && hold.activeOrderId === orderId) {
            this.inventoryHolds.delete(hold.key);
          }
        }

        this.reservations.delete(orderId);

        for (const listener of this.expirationListeners) {
          try {
            listener(res.orderId, res.eventId, res.quantity);
          } catch {
            // Ignore listener errors during sweep
          }
        }
      }
    }

    // 2. Nivel 2 (Inventory Hold TTL 1200s): al vencer 20 min sin pago, libera el cupo al pool público
    for (const [holdKey, hold] of this.inventoryHolds.entries()) {
      if (hold.expiresAtMs <= now) {
        if (hold.activeOrderId === null) {
          const state = this.stockMap.get(hold.eventId);
          if (state) {
            state.reservedStock = Math.max(0, state.reservedStock - hold.quantity);
            state.availableStock += hold.quantity;
          }
        }
        this.inventoryHolds.delete(holdKey);
      }
    }

    return expiredOrderIds;
  }

  // ==========================================
  // Idempotency Storage (TTL: 24h = 86400s)
  // ==========================================
  getIdempotency(key: string): IdempotencyRecord | null {
    const record = this.idempotencyStore.get(key);
    if (!record) return null;

    if (record.expiresAtMs <= this.clock.nowMs()) {
      this.idempotencyStore.delete(key);
      return null;
    }

    return record;
  }

  setIdempotency(
    key: string,
    data: {
      fingerprint: string;
      statusCode: number;
      responseBody: any;
      headers?: Record<string, string>;
    },
    ttlSeconds = 86400
  ): void {
    const expiresAtMs = this.clock.nowMs() + ttlSeconds * 1000;
    this.idempotencyStore.set(key, {
      key,
      fingerprint: data.fingerprint,
      statusCode: data.statusCode,
      responseBody: data.responseBody,
      headers: data.headers,
      expiresAtMs,
    });
  }

  // ==========================================
  // Sliding Window Rate Counter (TTL: 300s / 5m)
  // ==========================================
  incrementRequestFrequency5m(key: string, windowSeconds = 300): number {
    // Author's anti-vibecoding note: ventana deslizante real de 5 minutos para alimentar ip_request_frequency_5m sin valores fijos
    const nowMs = this.clock.nowMs();
    const cutoffMs = nowMs - windowSeconds * 1000;
    const activeTimestamps = (this.rateWindowStore.get(key) || []).filter(
      (ts) => ts > cutoffMs
    );
    activeTimestamps.push(nowMs);
    this.rateWindowStore.set(key, activeTimestamps);
    return activeTimestamps.length;
  }

  clearAll(): void {
    this.stockMap.clear();
    this.reservations.clear();
    this.inventoryHolds.clear();
    this.idempotencyStore.clear();
    this.rateWindowStore.clear();
  }
}

