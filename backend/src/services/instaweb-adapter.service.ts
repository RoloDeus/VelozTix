import { PrivacyCryptoService } from './privacy-crypto.service.js';
import {
  IIsoSwitchGateway,
  Iso8583SwitchSimulator,
} from './iso8583-switch.service.js';
import {
  ExternalSettlementMockService,
  ExternalSettlementRecord,
} from './external-settlement-mock.service.js';
import { normalizePagoMovilWebhook } from '../utils/webhook-normalizer.js';
import {
  Iso8583AuthorizationTraceDto,
  PagoMovilWebhookPayloadDto,
} from '../types/openapi.js';

export type { ExternalSettlementRecord };

export const INSTAWEB_SANDBOX_LABEL =
  '[SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]';

export interface MobilePaymentIntentRequest {
  orderId: string;
  merchantId: string;
  merchantBankCode: string;
  merchantTaxIdMasked: string;
  merchantPhoneMasked: string;
  amountBs: number;
  ttlSeconds: number;
}

export interface MobilePaymentIntentResult {
  provider: string;
  commercial_reference: string;
  amount_bs: number;
  merchant_destination: {
    merchant_id: string;
    bank_code: string;
    tax_id_masked: string;
    phone_masked: string;
  };
  ttl_seconds: number;
  bank_trace: Iso8583AuthorizationTraceDto;
}

export type WebhookNotificationValidationResult =
  | {
      valid: true;
      payload: PagoMovilWebhookPayloadDto;
    }
  | {
      valid: false;
      status: 401 | 400;
      errorCode: 'INVALID_SIGNATURE' | 'INVALID_WEBHOOK_PAYLOAD';
      message: string;
    };

export interface IInstaWebGatewayAdapter {
  registerMobilePaymentIntent(
    params: MobilePaymentIntentRequest
  ): Promise<MobilePaymentIntentResult>;
  validateWebhookNotification(params: {
    body: unknown;
    rawBody: Buffer;
    signatureHeader?: string;
  }): WebhookNotificationValidationResult;
  fetchSettlementReport(merchantId?: string): ExternalSettlementRecord[];
  recordSettledPayment(record: ExternalSettlementRecord): void;
  clearSimulatedSettlements(): void;
}

/**
 * [SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]
 * Adaptador REST/JSON que representa la frontera comercial entre VelozTix y el servicio
 * comercial InstaWeb de InstaPago (módulo Validador de Pago M).
 *
 * Encapsula internamente el simulador interbancario ISO 8583 (`Iso8583SwitchSimulator`)
 * y el repositorio simulado de liquidaciones (`ExternalSettlementMockService`) para
 * emular el ruteo interno del proveedor detrás de su API HTTPS/JSON sin utilizar
 * endpoints privados de la API real de InstaPago.
 */
export class InstaWebAdapterService implements IInstaWebGatewayAdapter {
  private readonly isoSwitch: IIsoSwitchGateway;
  private readonly settlementStore: ExternalSettlementMockService;

  constructor(
    private readonly cryptoService: PrivacyCryptoService,
    dependencies: {
      isoSwitch?: IIsoSwitchGateway;
      settlementStore?: ExternalSettlementMockService;
    } = {}
  ) {
    this.isoSwitch = dependencies.isoSwitch ?? new Iso8583SwitchSimulator();
    this.settlementStore =
      dependencies.settlementStore ?? new ExternalSettlementMockService();
  }

  async registerMobilePaymentIntent(
    params: MobilePaymentIntentRequest
  ): Promise<MobilePaymentIntentResult> {
    const bankTrace = await this.isoSwitch.requestAuthorization({
      merchantId: params.merchantId,
      amountBs: params.amountBs,
      orderId: params.orderId,
    });

    return {
      provider: INSTAWEB_SANDBOX_LABEL,
      commercial_reference: `IW-${bankTrace.de37_rrn}`,
      amount_bs: params.amountBs,
      merchant_destination: {
        merchant_id: params.merchantId,
        bank_code: params.merchantBankCode,
        tax_id_masked: params.merchantTaxIdMasked,
        phone_masked: params.merchantPhoneMasked,
      },
      ttl_seconds: params.ttlSeconds,
      bank_trace: bankTrace,
    };
  }

  validateWebhookNotification(params: {
    body: unknown;
    rawBody: Buffer;
    signatureHeader?: string;
  }): WebhookNotificationValidationResult {
    const isValidSignature = this.cryptoService.validateWebhookSignature(
      params.rawBody,
      params.signatureHeader
    );
    if (!isValidSignature) {
      return {
        valid: false,
        status: 401,
        errorCode: 'INVALID_SIGNATURE',
        message:
          'La firma criptográfica HMAC-SHA256 del webhook no es válida o no coincide con el payload.',
      };
    }

    const normalizedPayload = normalizePagoMovilWebhook(params.body);
    if (!normalizedPayload || !normalizedPayload.order_id) {
      return {
        valid: false,
        status: 400,
        errorCode: 'INVALID_WEBHOOK_PAYLOAD',
        message: 'Campos requeridos faltantes en el payload del webhook.',
      };
    }

    return {
      valid: true,
      payload: normalizedPayload,
    };
  }

  fetchSettlementReport(merchantId?: string): ExternalSettlementRecord[] {
    return this.settlementStore.getReport(merchantId);
  }

  recordSettledPayment(record: ExternalSettlementRecord): void {
    this.settlementStore.recordSettlement({
      ...record,
      gateway_provider: record.gateway_provider || INSTAWEB_SANDBOX_LABEL,
    });
  }

  clearSimulatedSettlements(): void {
    this.settlementStore.clear();
  }
}
