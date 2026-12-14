import crypto from 'node:crypto';
import { IClock } from './clock.js';
import {
  InMemoryRedisService,
  RESERVATION_TTL_SECONDS,
} from './redis-simulator.service.js';
import { PrivacyCryptoService } from './privacy-crypto.service.js';
import { IBehaviorAiEngine } from './ai-scoring.service.js';
import { IBcvRateService } from './bcv-rate.service.js';
import { IInstaWebGatewayAdapter } from './instaweb-adapter.service.js';
import { OrderRepository } from '../db/repositories/order.repository.js';
import { EventRepository } from '../db/repositories/event.repository.js';
import { MerchantRepository } from '../db/repositories/merchant.repository.js';
import { VaultRepository } from '../db/repositories/vault.repository.js';
import { TelemetryRepository } from '../db/repositories/telemetry.repository.js';
import { TicketRepository } from '../db/repositories/ticket.repository.js';
import { AuditRepository } from '../db/repositories/audit.repository.js';
import { mapToCommercialProfileTag } from '../types/domain.js';
import { validateFullName } from '../utils/nameValidator.js';
import {
  OrderAuthorizationRequestDto,
  OrderAuthorizationResponseDto,
  OrderStatusResponseDto,
  FraudRejectionResponseDto,
} from '../types/openapi.js';

export class OrderService {
  constructor(
    private clock: IClock,
    private redis: InMemoryRedisService,
    private cryptoService: PrivacyCryptoService,
    private aiEngine: IBehaviorAiEngine,
    private instaWebAdapter: IInstaWebGatewayAdapter,
    private orderRepo: OrderRepository,
    private eventRepo: EventRepository,
    private merchantRepo: MerchantRepository,
    private vaultRepo: VaultRepository,
    private telemetryRepo: TelemetryRepository,
    private ticketRepo: TicketRepository,
    private auditRepo: AuditRepository,
    private bcvRateService: IBcvRateService,
    private useStaticSeedPrice = false
  ) {
    // Register auto-expire callback from Redis
    this.redis.onReservationExpired((orderId) => {
      this.handleReservationExpired(orderId);
    });
  }

  private handleReservationExpired(orderId: string): void {
    const order = this.orderRepo.findById(orderId);
    if (order && (order.status === 'AUTHORIZED' || order.status === 'PENDING_PAYMENT')) {
      const nowIso = this.clock.toISOString();
      this.orderRepo.updateStatus(orderId, 'REVERSED', null, nowIso);

      const auditTraceId = `aud_rev_${crypto.randomBytes(4).toString('hex')}`;
      const hold = this.redis.getInventoryHold(order.event_id, order.customer_hash);
      this.auditRepo.insert({
        audit_trace_id: auditTraceId,
        order_id: orderId,
        session_id: order.session_id,
        customer_hash: order.customer_hash,
        event_type: 'REVERSED',
        mti_code: '0400',
        de11_stan: order.de11_stan,
        de37_rrn: order.de37_rrn,
        de39_response_code: '54', // Expired card / expired payment hold
        metadata_snapshot: JSON.stringify({
          reason: 'TTL_EXPIRED_300S',
          soft_lock_active: Boolean(hold),
          inventory_hold_expires_at: hold ? new Date(hold.expiresAtMs).toISOString() : null,
        }),
        created_at_utc: nowIso,
      });
    }
  }

  async authorizeOrder(
    dto: OrderAuthorizationRequestDto,
    clientIp = 'unknown'
  ): Promise<
    | { success: true; response: OrderAuthorizationResponseDto }
    | { success: false; status: 403; response: FraudRejectionResponseDto }
    | { success: false; status: 400 | 404 | 409; message: string; errorCode: string }
  > {
    const nowIso = this.clock.toISOString();

    // 0. Strict Whitelist Validation for full_name (BEFORE Vault PII, AI, Inventory or Tickets)
    if (dto.buyer_pii && 'full_name' in dto.buyer_pii && dto.buyer_pii.full_name !== undefined) {
      const fullNameCheck = validateFullName(dto.buyer_pii.full_name);
      if (!fullNameCheck.valid) {
        return {
          success: false,
          status: 400,
          message: fullNameCheck.message,
          errorCode: fullNameCheck.errorCode,
        };
      }
      dto.buyer_pii.full_name = fullNameCheck.normalized;
    }

    // 1. Validate Event & Merchant
    const event = this.eventRepo.findById(dto.event_id);
    if (!event || event.status === 'CLOSED') {
      return {
        success: false,
        status: 404,
        message: 'Evento no encontrado o no disponible.',
        errorCode: 'EVENT_NOT_FOUND',
      };
    }

    const merchant = this.merchantRepo.findById(event.merchant_id);
    if (!merchant) {
      return {
        success: false,
        status: 404,
        message: 'Comercio organizador no registrado.',
        errorCode: 'MERCHANT_NOT_FOUND',
      };
    }

    // 2. Validate Items & Amount Calculation (Zero-Trust Anti Price-Tampering)
    const totalQty = dto.items.reduce((sum, item) => sum + item.quantity, 0);
    if (totalQty <= 0 || totalQty > 10) {
      return {
        success: false,
        status: 400,
        message: 'La cantidad solicitada supera el ratio permitido (máximo 10 boletos).',
        errorCode: 'INVALID_QUANTITY',
      };
    }

    // Obtener tasa BCV oficial vigente (redondeada a 2 decimales, caché 1h o fallback seguro)
    const bcvRateInfo = await this.bcvRateService.getRate();
    const bcvRate = bcvRateInfo.rate_bs;

    // Author's anti-vibecoding note: derivar precio USD base del seed (tasa histórica 45.0) y proyectar a tasa BCV vigente
    const basePriceUsd = Number((event.ticket_price_bs / 45.0).toFixed(2));
    const expectedUnitPriceBs = this.useStaticSeedPrice
      ? event.ticket_price_bs
      : Math.round(basePriceUsd * bcvRate * 100) / 100;

    // Validar integridad de precios contra el precio esperado en Bs (tolerancia ±0.02 Bs por redondeo)
    for (const item of dto.items) {
      if (Math.abs(item.unit_price_bs - expectedUnitPriceBs) > 0.02) {
        return {
          success: false,
          status: 400,
          message: `El precio unitario enviado (${item.unit_price_bs} Bs) no coincide con el precio oficial vigente (${expectedUnitPriceBs} Bs).`,
          errorCode: 'PRICE_TAMPERING_DETECTED',
        };
      }
    }

    // Cálculo oficial basado exclusivamente en el precio verificado a tasa BCV vigente (2 decimales)
    const grossAmountBs = Math.round(totalQty * expectedUnitPriceBs * 100) / 100;

    // Fee calculation: [gross * 0.045] + [0.20 * bcv_rate]
    const commissionPct = merchant.commission_pct ?? 0.045;
    const fixedFeeUsd = merchant.fixed_fee_usd ?? 0.2;
    const pctFeeBs = Math.round(grossAmountBs * commissionPct * 100) / 100;
    const fixedFeeBs = Math.round(fixedFeeUsd * bcvRate * 100) / 100;
    const feeAmountBs = Math.round((pctFeeBs + fixedFeeBs) * 100) / 100;
    const netAmountBs = Math.round((grossAmountBs - feeAmountBs) * 100) / 100;

    // 3. Vault & PII protection (AES-256-GCM + Customer Hash)
    const customerHash = this.cryptoService.generateCustomerHash(dto.buyer_pii);
    const encryptedFullName = dto.buyer_pii.full_name
      ? this.cryptoService.encryptGcm(dto.buyer_pii.full_name)
      : null;
    const encryptedDni = this.cryptoService.encryptGcm(dto.buyer_pii.national_id);
    const encryptedPhone = this.cryptoService.encryptGcm(dto.buyer_pii.phone_number);
    const encryptedEmail = this.cryptoService.encryptGcm(dto.buyer_pii.email);
    const dniMasked = this.cryptoService.maskCedula(dto.buyer_pii.national_id);
    const phoneMasked = this.cryptoService.maskPhone(dto.buyer_pii.phone_number);

    this.vaultRepo.upsert({
      customer_hash: customerHash,
      encrypted_full_name: encryptedFullName,
      encrypted_dni: encryptedDni,
      encrypted_phone: encryptedPhone,
      encrypted_email: encryptedEmail,
      phone_masked: phoneMasked,
      dni_masked: dniMasked,
      created_at: nowIso,
    });

    // 4. AI Telemetry Evaluation (< 80 ms)
    // Author's anti-vibecoding note: contabilizar ráfaga real en ventana deslizante de 300s antes de inferir
    const sessionId = `ses_${crypto.randomUUID()}`;
    const rateKey = `rate:5m:${clientIp}:${dto.telemetry.device_fingerprint || 'unknown'}`;
    const requestFrequency5m = this.redis.incrementRequestFrequency5m(rateKey, 300);
    const aiEval = await this.aiEngine.evaluate(dto.telemetry, {
      customerHash,
      ipRequestFrequency5m: requestFrequency5m,
      ticketQuantity: totalQty,
      ipRequests5m: requestFrequency5m,
    });

    this.telemetryRepo.insert({
      session_id: sessionId,
      customer_hash: customerHash,
      event_id: event.event_id,
      dwell_time: dto.telemetry.dwell_time,
      scroll_depth: dto.telemetry.scroll_depth,
      checkout_fill_time_ms: dto.telemetry.checkout_fill_time_ms,
      avg_flight_time_ms: dto.telemetry.keystroke_dynamics?.avg_flight_time_ms ?? 0,
      cursor_linearity_index:
        dto.telemetry.keystroke_dynamics?.cursor_linearity_index ?? 0,
      copy_paste_flag: dto.telemetry.copy_paste_flag ? 1 : 0,
      tab_switch_count: dto.telemetry.tab_switch_count,
      device_fingerprint: dto.telemetry.device_fingerprint,
      risk_score: aiEval.risk_score,
      verdict: aiEval.verdict,
      profile_tag: aiEval.profile_tag,
      inference_latency_ms: aiEval.inference_latency_ms,
      evaluated_at: nowIso,
    });

    // Persistencia comercial anonimizada para VelozTix Pro (Zero PII, indexada por customer_hash)
    this.telemetryRepo.insertAiEvent({
      eval_id: `aiev_${crypto.randomBytes(6).toString('hex')}`,
      session_id: sessionId,
      customer_hash: customerHash,
      event_id: event.event_id,
      requested_quantity: totalQty,
      risk_score: aiEval.risk_score,
      verdict: aiEval.verdict,
      profile_tag: mapToCommercialProfileTag(aiEval.verdict, aiEval.profile_tag),
      inference_latency_ms: aiEval.inference_latency_ms,
      evaluated_at: nowIso,
    });

    // Handle Bot Rejection (403)
    if (aiEval.verdict === 'REJECT_BOT') {
      const rejectTraceId = `aud_rej_${crypto.randomBytes(4).toString('hex')}`;
      this.auditRepo.insert({
        audit_trace_id: rejectTraceId,
        order_id: null,
        session_id: sessionId,
        customer_hash: customerHash,
        event_type: 'REJECT_BOT',
        mti_code: '0100',
        de11_stan: '000000',
        de37_rrn: '000000000000',
        de39_response_code: '05', // Do not honor / security rejection
        metadata_snapshot: JSON.stringify({
          risk_score: aiEval.risk_score,
          telemetry: dto.telemetry,
        }),
        created_at_utc: nowIso,
      });

      return {
        success: false,
        status: 403,
        response: {
          status: 403,
          verdict: 'REJECT_BOT',
          risk_score: aiEval.risk_score,
          message:
            'Orden rechazada por políticas de seguridad: se detectó patrón de automatización o acaparamiento de entradas (scalping).',
          audit_trace_id: rejectTraceId,
        },
      };
    }

    // 5. Atomic Stock Reservation (Doble TTL: Pago 300s + Soft-Lock 1200s por customer_hash)
    const existingHoldBefore = this.redis.getInventoryHold(event.event_id, customerHash);
    const orderId = `ord_vz_${Math.floor(10000000 + Math.random() * 89999999)}`;
    const reserved = this.redis.reserveStock(
      event.event_id,
      orderId,
      totalQty,
      RESERVATION_TTL_SECONDS,
      customerHash
    );
    if (!reserved) {
      return {
        success: false,
        status: 409,
        message: 'No hay stock disponible suficiente para completar la orden.',
        errorCode: 'STOCK_EXHAUSTED',
      };
    }

    // 6. Intención de cobro Pago Móvil vía adaptador InstaWeb (encapsula MTI 0100 -> 0110) — [SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]
    // Emula la frontera comercial REST/JSON sin utilizar endpoints privados de la API real de InstaPago.
    const paymentIntent = await this.instaWebAdapter.registerMobilePaymentIntent({
      orderId,
      merchantId: merchant.merchant_id,
      merchantBankCode: merchant.bank_code,
      merchantTaxIdMasked: merchant.rif_masked,
      merchantPhoneMasked: merchant.phone_masked,
      amountBs: grossAmountBs,
      ttlSeconds: RESERVATION_TTL_SECONDS,
    });
    const isoTrace = paymentIntent.bank_trace;

    // 7. Dynamic QR Payload & Signature (TTL exacto de 300s / 05:00 min)
    const ttlSeconds = RESERVATION_TTL_SECONDS;
    const expiresAtDate = new Date(this.clock.nowMs() + ttlSeconds * 1000);
    const expiresAtIso = expiresAtDate.toISOString();
    const expiresAtUnix = Math.floor(expiresAtDate.getTime() / 1000);

    const qrResult = this.cryptoService.generateDynamicQrPayload({
      bankCode: merchant.bank_code,
      rif: merchant.rif_masked,
      phoneMasked: merchant.phone_masked,
      exactAmountBs: grossAmountBs,
      rrn: isoTrace.de37_rrn,
      ttlSeconds,
      expiresAtUnix,
    });

    const qrDynamicPayload = {
      qr_string_token: qrResult.qrToken,
      destination_bank_code: merchant.bank_code,
      merchant_phone_masked: merchant.phone_masked,
      merchant_tax_id: merchant.rif_masked,
      exact_amount_bs: grossAmountBs,
      de37_rrn: isoTrace.de37_rrn,
      ttl_seconds: ttlSeconds,
      hmac_signature: qrResult.hmacSignature,
    };

    // 8. Insert Order Record
    this.orderRepo.insert({
      order_id: orderId,
      event_id: event.event_id,
      merchant_id: merchant.merchant_id,
      customer_hash: customerHash,
      session_id: sessionId,
      status: 'AUTHORIZED',
      ticket_tier_id: dto.items[0]?.ticket_tier_id || 'general',
      quantity: totalQty,
      bcv_exchange_rate: bcvRate,
      gross_amount_bs: grossAmountBs,
      fee_amount_bs: feeAmountBs,
      net_amount_bs: netAmountBs,
      de11_stan: isoTrace.de11_stan,
      de37_rrn: isoTrace.de37_rrn,
      de38_auth_code: isoTrace.de38_auth_code,
      payment_reference: null,
      qr_dynamic_payload: JSON.stringify(qrDynamicPayload),
      expires_at: expiresAtIso,
      updated_at: nowIso,
      created_at: nowIso,
    });

    // 9. Audit Trail (SUDEBAN Res. 641.10 / Res. 001-21)
    const auditTraceId = `aud_auth_${crypto.randomBytes(4).toString('hex')}`;
    this.auditRepo.insert({
      audit_trace_id: auditTraceId,
      order_id: orderId,
      session_id: sessionId,
      customer_hash: customerHash,
      event_type: 'AUTHORIZED',
      mti_code: '0100',
      de11_stan: isoTrace.de11_stan,
      de37_rrn: isoTrace.de37_rrn,
      de39_response_code: isoTrace.de39_response_code,
      metadata_snapshot: JSON.stringify({
        order_id: orderId,
        amount_bs: grossAmountBs,
        quantity: totalQty,
      }),
      created_at_utc: nowIso,
    });

    const activeHold = this.redis.getInventoryHold(event.event_id, customerHash);
    const holdRemainingSec = activeHold
      ? Math.max(0, Math.floor((activeHold.expiresAtMs - this.clock.nowMs()) / 1000))
      : 0;

    return {
      success: true,
      response: {
        order_id: orderId,
        status: 'AUTHORIZED',
        amount_bs: grossAmountBs,
        customer_hash: customerHash,
        ai_evaluation: aiEval,
        iso8583_trace: isoTrace,
        qr_dynamic_payload: qrDynamicPayload,
        expires_at: expiresAtIso,
        inventory_hold_expires_at: activeHold
          ? new Date(activeHold.expiresAtMs).toISOString()
          : null,
        inventory_hold_ttl_seconds: holdRemainingSec,
        soft_lock_resumed: Boolean(existingHoldBefore),
        resumed_quantity: existingHoldBefore ? existingHoldBefore.quantity : 0,
      },
    };
  }

  getOrderStatus(orderId: string): OrderStatusResponseDto | null {
    // Check if expired in Redis and synchronize
    this.redis.sweepExpiredReservations();

    const order = this.orderRepo.findById(orderId);
    if (!order) return null;

    let ticketQr: string | null = null;
    if (
      order.status === 'SETTLED' ||
      order.status === 'CAPTURED' ||
      order.status === 'RECONCILED'
    ) {
      const tickets = this.ticketRepo.findByOrderId(orderId);
      const activeTicket = tickets.find((t) => t.status === 'ACTIVE') || tickets[0];
      if (activeTicket) {
        ticketQr = activeTicket.ticket_qr;
      }
    }

    const activeHold = this.redis.getInventoryHold(
      order.event_id,
      order.customer_hash
    );
    const holdRemainingSec = activeHold
      ? Math.max(0, Math.floor((activeHold.expiresAtMs - this.clock.nowMs()) / 1000))
      : 0;

    return {
      order_id: order.order_id,
      status: order.status,
      amount_bs: order.gross_amount_bs,
      payment_reference: order.payment_reference,
      ticket_qr: ticketQr,
      updated_at: order.updated_at,
      inventory_hold_expires_at: activeHold
        ? new Date(activeHold.expiresAtMs).toISOString()
        : null,
      inventory_hold_ttl_seconds: holdRemainingSec,
    };
  }
}
