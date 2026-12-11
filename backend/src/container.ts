import { DatabaseSync } from 'node:sqlite';
import { AppConfig } from './config/env.js';
import { IClock, SystemClock } from './services/clock.js';
import { InMemoryRedisService } from './services/redis-simulator.service.js';
import { PrivacyCryptoService } from './services/privacy-crypto.service.js';
import { BehaviorAiService, IBehaviorAiEngine } from './services/ai-scoring.service.js';
import { BcvRateService, IBcvRateService } from './services/bcv-rate.service.js';
import { IIsoSwitchGateway, Iso8583SwitchSimulator } from './services/iso8583-switch.service.js';
import { ExternalSettlementMockService } from './services/external-settlement-mock.service.js';
import {
  IInstaWebGatewayAdapter,
  InstaWebAdapterService,
} from './services/instaweb-adapter.service.js';
import { MerchantRepository } from './db/repositories/merchant.repository.js';
import { EventRepository } from './db/repositories/event.repository.js';
import { VaultRepository } from './db/repositories/vault.repository.js';
import { TelemetryRepository } from './db/repositories/telemetry.repository.js';
import { OrderRepository } from './db/repositories/order.repository.js';
import { TicketRepository } from './db/repositories/ticket.repository.js';
import { AuditRepository } from './db/repositories/audit.repository.js';
import { SettlementRepository } from './db/repositories/settlement.repository.js';
import { OrderService } from './services/order.service.js';
import { WebhookService } from './services/webhook.service.js';
import { ReconciliationService } from './services/reconciliation.service.js';
import { AnalyticsService } from './services/analytics.service.js';
import {
  ISmtpTransport,
  TicketEmailService,
} from './services/ticket-email.service.js';

export interface AppContainer {
  db: DatabaseSync;
  clock: IClock;
  config: AppConfig;
  redis: InMemoryRedisService;
  cryptoService: PrivacyCryptoService;
  aiEngine: IBehaviorAiEngine;
  bcvRateService: IBcvRateService;
  instaWebAdapter: IInstaWebGatewayAdapter;
  isoSwitch: IIsoSwitchGateway;
  externalMockService: ExternalSettlementMockService;
  merchantRepo: MerchantRepository;
  eventRepo: EventRepository;
  vaultRepo: VaultRepository;
  telemetryRepo: TelemetryRepository;
  orderRepo: OrderRepository;
  ticketRepo: TicketRepository;
  auditRepo: AuditRepository;
  settlementRepo: SettlementRepository;
  orderService: OrderService;
  webhookService: WebhookService;
  reconciliationService: ReconciliationService;
  analyticsService: AnalyticsService;
  ticketEmailService: TicketEmailService;
}

export function createContainer(
  db: DatabaseSync,
  config: AppConfig,
  clock: IClock = new SystemClock(),
  options: {
    startAutoSweep?: boolean;
    aiEngine?: IBehaviorAiEngine;
    bcvRateService?: IBcvRateService;
    instaWebAdapter?: IInstaWebGatewayAdapter;
    isoSwitch?: IIsoSwitchGateway;
    externalMockService?: ExternalSettlementMockService;
    smtpTransport?: ISmtpTransport;
    ticketEmailService?: TicketEmailService;
  } = {}
): AppContainer {
  const redis = new InMemoryRedisService(clock, options.startAutoSweep ?? true);
  const cryptoService = new PrivacyCryptoService(
    config.vaultMasterKey,
    config.privacySalt,
    config.jwtHmacSecret,
    config.webhookSecret
  );
  const aiEngine =
    options.aiEngine ??
    new BehaviorAiService({
      aiServiceUrl: config.aiServiceUrl,
      aiTimeoutMs: config.aiTimeoutMs,
      aiInternalToken: config.aiInternalToken,
    });
  const bcvRateService =
    options.bcvRateService ??
    new BcvRateService({
      apiUrl: config.bcvRateApiUrl,
      fallbackRate: config.bcvFallbackRate ?? config.bcvExchangeRate,
      cacheTtlMs: config.bcvCacheTtlMs,
      disableLiveFetch: config.nodeEnv === 'test',
      clock,
    });
  const isoSwitch = options.isoSwitch ?? new Iso8583SwitchSimulator();
  const externalMockService =
    options.externalMockService ?? new ExternalSettlementMockService();
  const instaWebAdapter =
    options.instaWebAdapter ??
    new InstaWebAdapterService(cryptoService, {
      isoSwitch,
      settlementStore: externalMockService,
    });

  const merchantRepo = new MerchantRepository(db);
  const eventRepo = new EventRepository(db);
  const vaultRepo = new VaultRepository(db);
  const telemetryRepo = new TelemetryRepository(db);
  const orderRepo = new OrderRepository(db);
  const ticketRepo = new TicketRepository(db);
  const auditRepo = new AuditRepository(db);
  const settlementRepo = new SettlementRepository(db);

  const orderService = new OrderService(
    clock,
    redis,
    cryptoService,
    aiEngine,
    instaWebAdapter,
    orderRepo,
    eventRepo,
    merchantRepo,
    vaultRepo,
    telemetryRepo,
    ticketRepo,
    auditRepo,
    bcvRateService,
    config.nodeEnv === 'test'
  );

  const ticketEmailService =
    options.ticketEmailService ??
    new TicketEmailService(
      clock,
      cryptoService,
      orderRepo,
      ticketRepo,
      eventRepo,
      merchantRepo,
      vaultRepo,
      auditRepo,
      config.smtp,
      options.smtpTransport
    );

  const webhookService = new WebhookService(
    clock,
    redis,
    cryptoService,
    orderRepo,
    ticketRepo,
    auditRepo,
    instaWebAdapter,
    ticketEmailService
  );

  const reconciliationService = new ReconciliationService(
    clock,
    orderRepo,
    settlementRepo,
    auditRepo,
    ticketRepo,
    eventRepo,
    redis,
    cryptoService,
    instaWebAdapter
  );

  const analyticsService = new AnalyticsService(
    clock,
    telemetryRepo,
    orderRepo,
    ticketRepo
  );

  return {
    db,
    clock,
    config,
    redis,
    cryptoService,
    aiEngine,
    bcvRateService,
    instaWebAdapter,
    isoSwitch,
    externalMockService,
    merchantRepo,
    eventRepo,
    vaultRepo,
    telemetryRepo,
    orderRepo,
    ticketRepo,
    auditRepo,
    settlementRepo,
    orderService,
    webhookService,
    reconciliationService,
    analyticsService,
    ticketEmailService,
  };
}
