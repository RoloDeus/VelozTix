import {
  BCV_RATE_BS,
  BcvExchangeRateInfo,
  BehavioralTelemetryVector,
  BuyerCheckoutForm,
  calculateVelozTixPricing,
  COMMISSION_RATE,
  CreateNewEventInput,
  EventItem,
  FLAT_FEE_PER_TICKET_USD,
  INVENTORY_HOLD_TTL_SECONDS,
  OrderListFilter,
  ORDER_TTL_SECONDS,
  PosterTheme,
  ReconciliationRow,
  TicketOrder,
} from '../types/veloztix';
import {
  generateCustomerHash,
  generateSignedGateToken,
  maskCedula,
  maskEmail,
  maskPhone,
} from '../utils/privacyCrypto';
import {
  computeHmacSha256Signature,
  enforceZeroPersistentPiiStorage,
  generateCryptographicNonce,
  generateIdempotencyKey,
  getSessionCorrelationId,
  sanitizeBuyerCheckoutForm,
  sanitizeOrganizerEventInput,
} from '../utils/security';
import { evaluateSilentTelemetry } from '../utils/aiScoringEngine';

const BACKEND_BASE_URL =
  import.meta.env.VITE_API_BASE_URL
    ? `${import.meta.env.VITE_API_BASE_URL.replace(/\/$/, '')}/api/v1`
    : 'http://localhost:8000/api/v1';
const API_KEY = import.meta.env.VITE_API_KEY || 'test_api_key_ucab_2026';

// Bandera reactiva para saber si el backend está respondiendo en vivo
let isBackendLive = false;

export function isBackendConnected(): boolean {
  return isBackendLive;
}

let currentBcvRateInfo: BcvExchangeRateInfo = {
  currency_pair: 'USD/VES',
  rate_bs: BCV_RATE_BS,
  rounded_decimals: 2,
  source: 'FALLBACK_ENV',
  cached_until: new Date(Date.now() + 3_600_000).toISOString(),
};

export function getCurrentBcvRate(): BcvExchangeRateInfo {
  return { ...currentBcvRateInfo };
}

export async function fetchLiveBcvRate(): Promise<BcvExchangeRateInfo> {
  try {
    const res = await fetch(`${BACKEND_BASE_URL}/exchange-rate/bcv`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) {
      return getCurrentBcvRate();
    }
    const data = (await res.json()) as Partial<BcvExchangeRateInfo>;
    const rawRate = Number(data.rate_bs);
    if (Number.isFinite(rawRate) && rawRate > 0) {
      const rateBs = Math.round(rawRate * 100) / 100;
      currentBcvRateInfo = {
        currency_pair: 'USD/VES',
        rate_bs: rateBs,
        rounded_decimals: 2,
        source:
          data.source === 'BCV_API_LIVE' || data.source === 'BCV_CACHE_STALE'
            ? data.source
            : 'FALLBACK_ENV',
        cached_until:
          typeof data.cached_until === 'string'
            ? data.cached_until
            : new Date(Date.now() + 3_600_000).toISOString(),
      };
      eventsStore = eventsStore.map((ev) => ({
        ...ev,
        priceBs: Math.round(ev.priceUsd * rateBs * 100) / 100,
      }));
    }
  } catch {
    // Fallback silencioso a la tasa local por defecto si el backend está apagado
  }
  return getCurrentBcvRate();
}

// ============================================================================
// INTERCEPTOR DE HEADERS SEGUROS EN EL CLIENTE API (APPSEC / PCI-DSS / SUDEBAN)
// ============================================================================

export async function buildSecureRequestHeaders(
  payload: unknown
): Promise<Record<string, string>> {
  const idempotencyKey = generateIdempotencyKey();
  const timestamp = String(Date.now());
  const nonce = generateCryptographicNonce();
  const correlationId = getSessionCorrelationId();
  const serializedPayload = JSON.stringify(payload ?? {});
  const signature = await computeHmacSha256Signature(
    serializedPayload,
    timestamp,
    nonce
  );

  return {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
    'Idempotency-Key': idempotencyKey,
    'X-Request-Timestamp': timestamp,
    'X-Nonce': nonce,
    'X-Client-Signature': signature,
    'X-Correlation-ID': correlationId,
  };
}

// ============================================================================
// CARTELERA INICIAL DE MICRO-EVENTOS (4 Eventos Comerciales)
// ============================================================================

let eventsStore: EventItem[] = [
  {
    id: 'evt-cyberfest-26',
    slug: 'cyberfest-ucab-2026',
    title: 'CyberFest UCAB 2026: Valorant Finals & Indie Party',
    tagline: 'Gran final universitaria 5v5 en vivo, bandas indie y afterparty electrónico.',
    description:
      'Vive la tarde más esperada del semestre con pantalla gigante para la Gran Final interuniversitaria de Valorant, área de consolas libres, foodtrucks y cierre musical con tres bandas indie caraqueñas en vivo.',
    highlights: [
      'Acceso completo a la Arena eSports y tarima musical',
      'Zona arcade libre + bebida de cortesía para los primeros 100',
      'Ingreso rápido sin filas escaneando tu QR en puerta',
    ],
    category: 'Gaming & Tech',
    posterTheme: 'violet',
    posterEmoji: '🎮',
    organizerName: 'Club de eSports & Cultura UCAB',
    instagramHandle: '@cyberfest.ucab',
    dateLabel: 'Sábado 21 de Noviembre',
    shortDateBadge: '21 NOV',
    timeLabel: '3:00 PM – 10:30 PM',
    venue: 'Centro Cultural Campus Montalbán',
    city: 'Caracas',
    priceUsd: 8.0,
    priceBs: 360.0,
    totalCapacity: 250,
    soldCount: 168,
    reservedCount: 0,
    availableCount: 82,
    maxPerOrder: 6,
    viewsCount: 640,
  },
  {
    id: 'evt-sunset-vinyl',
    slug: 'sunset-rooftop-caracas-indie',
    title: 'Sunset Rooftop Sessions: Indie & Vinyl',
    tagline: 'Atardecer frente al Ávila con DJs en vinilo, synth-pop y coctelería de autor.',
    description:
      'Una edición íntima al aire libre diseñada para amantes del sonido analógico y la escena alternativa local. Aforo estrictamente limitado para garantizar comodidad en terraza.',
    highlights: [
      '4 sets en vivo en formato vinilo y live-synth',
      'Vista 360° al Ávila desde las 5:00 PM',
      'Aforo íntimo de 180 asistentes',
    ],
    category: 'Música & Fiestas',
    posterTheme: 'emerald',
    posterEmoji: '🌅',
    organizerName: 'Colectivo Mirador Sonoro',
    instagramHandle: '@miradorsonoro.ccs',
    dateLabel: 'Viernes 27 de Noviembre',
    shortDateBadge: '27 NOV',
    timeLabel: '5:00 PM – 1:00 AM',
    venue: 'Terraza Nivel 8, Los Palos Grandes',
    city: 'Caracas',
    priceUsd: 12.0,
    priceBs: 540.0,
    totalCapacity: 180,
    soldCount: 134,
    reservedCount: 0,
    availableCount: 46,
    maxPerOrder: 4,
    viewsCount: 495,
  },
  {
    id: 'evt-standup-chacao',
    slug: 'standup-night-universitario',
    title: 'Stand-Up Night: Comedia sin Filtro',
    tagline: 'Cinco comediantes emergentes probando material nuevo en formato club.',
    description:
      'Noche de risas garantizadas con talento universitario e invitados sorpresa del circuito de comedia local. Mesas compartidas, ambiente relajado y servicio directo en sala.',
    highlights: [
      'Show de 90 minutos con 5 comediantes en escena',
      'Ubicación numerada por orden de llegada',
      'Promociones 2x1 en barra antes de las 8:00 PM',
    ],
    category: 'Comedia & Cultura',
    posterTheme: 'amber',
    posterEmoji: '🎙️',
    organizerName: 'La Caja Comedia Prod.',
    instagramHandle: '@lacajacomedia',
    dateLabel: 'Jueves 3 de Diciembre',
    shortDateBadge: '03 DIC',
    timeLabel: '7:30 PM – 10:00 PM',
    venue: 'Sala Experimental Chacao',
    city: 'Caracas',
    priceUsd: 6.0,
    priceBs: 270.0,
    totalCapacity: 120,
    soldCount: 89,
    reservedCount: 0,
    availableCount: 31,
    maxPerOrder: 6,
    viewsCount: 280,
  },
  {
    id: 'evt-neon-rave',
    slug: 'neon-warehouse-boiler-ccs',
    title: 'Boiler Room Universitario: Neon Pulse',
    tagline: 'Escenario 360° en formato club nocturno con house, techno melódico y visuales.',
    description:
      'Producción audiovisual inmersiva a nivel de piso donde el público rodea la cabina del DJ. Entrada exclusiva con código QR digital verificable en puerta.',
    highlights: [
      'Cabina 360° con sistema de sonido cuadrafónico',
      'Visuales reactivas láser durante toda la noche',
      'Seguridad privada y estacionamiento vigilado',
    ],
    category: 'Música & Fiestas',
    posterTheme: 'rose',
    posterEmoji: '⚡',
    organizerName: 'Pulse Clubbing CCS',
    instagramHandle: '@pulseclub.ve',
    dateLabel: 'Sábado 12 de Diciembre',
    shortDateBadge: '12 DIC',
    timeLabel: '9:00 PM – 4:00 AM',
    venue: 'Galpón Creativo Las Mercedes',
    city: 'Caracas',
    priceUsd: 10.0,
    priceBs: 450.0,
    totalCapacity: 350,
    soldCount: 210,
    reservedCount: 0,
    availableCount: 140,
    maxPerOrder: 5,
    viewsCount: 530,
  },
];

// ============================================================================
// ÓRDENES COMERCIALES INICIALES
// ============================================================================

const seedOrder1Pricing = calculateVelozTixPricing(8.0, 2);
const seedOrder2Pricing = calculateVelozTixPricing(12.0, 3);
const seedOrder3Pricing = calculateVelozTixPricing(6.0, 2);

let ordersStore: TicketOrder[] = [
  {
    id: 'VT-84912',
    eventId: 'evt-cyberfest-26',
    eventTitle: 'CyberFest UCAB 2026: Valorant Finals & Indie Party',
    eventDateLabel: 'Sábado 21 de Noviembre',
    eventTimeLabel: '3:00 PM – 10:30 PM',
    eventVenue: 'Centro Cultural Campus Montalbán',
    posterTheme: 'violet',
    quantity: 2,
    unitPriceUsd: 8.0,
    subtotalTicketsUsd: seedOrder1Pricing.subtotalUsd,
    percentageFeeUsd: seedOrder1Pricing.percentageFeeUsd,
    flatFeeUsd: seedOrder1Pricing.flatFeeUsd,
    totalCommissionUsd: seedOrder1Pricing.totalCommissionUsd,
    totalUsd: seedOrder1Pricing.totalUsd,
    totalBs: seedOrder1Pricing.totalBs,
    netOrganizerUsd: seedOrder1Pricing.netOrganizerUsd,
    status: 'paid',
    createdAtIso: new Date(Date.now() - 1000 * 60 * 18).toISOString(),
    buyerName: 'Mariana Gómez',
    maskedCedula: 'V-**.*18.402',
    maskedPhone: '0414-***-9102',
    maskedEmail: 'ma***@ucab.edu.ve',
    customerHashInternal: '9a8f12c40019b72e41a8d',
    pagoMovil: {
      bankName: 'Banco Mercantil (0105)',
      bankCode: '0105',
      rif: 'J-50482910-3',
      phone: '0414-288-9010',
      conceptRef: 'VT-84912',
      qrPayload: `PAGO_MOVIL|BANCO:0105|RIF:J504829103|TEL:04142889010|MONTO_BS:${seedOrder1Pricing.totalBs.toFixed(2)}|MONTO_USD:${seedOrder1Pricing.totalUsd.toFixed(2)}|REF:VT-84912`,
      expiresAtIso: new Date(Date.now() + 300000).toISOString(),
      ttlSeconds: 300,
    },
    gatePassQr: 'https://veloztix.app/verify/VT-84912?evt=evt-cyberfest-26&q=2',
    reconciled: true,
    buyerProfileInternal: 'fan_directo',
  },
  {
    id: 'VT-84895',
    eventId: 'evt-sunset-vinyl',
    eventTitle: 'Sunset Rooftop Sessions: Indie & Vinyl',
    eventDateLabel: 'Viernes 27 de Noviembre',
    eventTimeLabel: '5:00 PM – 1:00 AM',
    eventVenue: 'Terraza Nivel 8, Los Palos Grandes',
    posterTheme: 'emerald',
    quantity: 3,
    unitPriceUsd: 12.0,
    subtotalTicketsUsd: seedOrder2Pricing.subtotalUsd,
    percentageFeeUsd: seedOrder2Pricing.percentageFeeUsd,
    flatFeeUsd: seedOrder2Pricing.flatFeeUsd,
    totalCommissionUsd: seedOrder2Pricing.totalCommissionUsd,
    totalUsd: seedOrder2Pricing.totalUsd,
    totalBs: seedOrder2Pricing.totalBs,
    netOrganizerUsd: seedOrder2Pricing.netOrganizerUsd,
    status: 'paid',
    createdAtIso: new Date(Date.now() - 1000 * 60 * 47).toISOString(),
    buyerName: 'Andrés Salcedo',
    maskedCedula: 'V-**.*62.119',
    maskedPhone: '0424-***-3381',
    maskedEmail: 'an***@gmail.com',
    customerHashInternal: '7f11c82041ae98b0012c',
    pagoMovil: {
      bankName: 'Banco Mercantil (0105)',
      bankCode: '0105',
      rif: 'J-50482910-3',
      phone: '0414-288-9010',
      conceptRef: 'VT-84895',
      qrPayload: `PAGO_MOVIL|BANCO:0105|RIF:J504829103|TEL:04142889010|MONTO_BS:${seedOrder2Pricing.totalBs.toFixed(2)}|MONTO_USD:${seedOrder2Pricing.totalUsd.toFixed(2)}|REF:VT-84895`,
      expiresAtIso: new Date(Date.now() + 300000).toISOString(),
      ttlSeconds: 300,
    },
    gatePassQr: 'https://veloztix.app/verify/VT-84895?evt=evt-sunset-vinyl&q=3',
    reconciled: true,
    buyerProfileInternal: 'indeciso',
  },
  {
    id: 'VT-84860',
    eventId: 'evt-standup-chacao',
    eventTitle: 'Stand-Up Night: Comedia sin Filtro',
    eventDateLabel: 'Jueves 3 de Diciembre',
    eventTimeLabel: '7:30 PM – 10:00 PM',
    eventVenue: 'Sala Experimental Chacao',
    posterTheme: 'amber',
    quantity: 2,
    unitPriceUsd: 6.0,
    subtotalTicketsUsd: seedOrder3Pricing.subtotalUsd,
    percentageFeeUsd: seedOrder3Pricing.percentageFeeUsd,
    flatFeeUsd: seedOrder3Pricing.flatFeeUsd,
    totalCommissionUsd: seedOrder3Pricing.totalCommissionUsd,
    totalUsd: seedOrder3Pricing.totalUsd,
    totalBs: seedOrder3Pricing.totalBs,
    netOrganizerUsd: seedOrder3Pricing.netOrganizerUsd,
    status: 'cancelled',
    createdAtIso: new Date(Date.now() - 1000 * 60 * 95).toISOString(),
    buyerName: 'Daniela Rivas',
    maskedCedula: 'V-**.*04.775',
    maskedPhone: '0412-***-6044',
    maskedEmail: 'da***@outlook.com',
    customerHashInternal: '2b90e71155da019f4421',
    pagoMovil: {
      bankName: 'Banco Mercantil (0105)',
      bankCode: '0105',
      rif: 'J-50482910-3',
      phone: '0414-288-9010',
      conceptRef: 'VT-84860',
      qrPayload: `PAGO_MOVIL|BANCO:0105|RIF:J504829103|TEL:04142889010|MONTO_BS:${seedOrder3Pricing.totalBs.toFixed(2)}|MONTO_USD:${seedOrder3Pricing.totalUsd.toFixed(2)}|REF:VT-84860`,
      expiresAtIso: new Date(Date.now() - 300000).toISOString(),
      ttlSeconds: 300,
    },
    gatePassQr: '',
    reconciled: false,
    buyerProfileInternal: 'indeciso',
  },
];

let pendingUnmatchedPaymentResolved = false;
let blockedBotsCount = 24;
let protectedTicketsLocal = 96;
let localEvaluatedSessions = 100;
let localLatenciesMs: number[] = [14, 16, 18, 15, 19];
let cachedLiveAnalytics: AudienceAnalyticsSummary | null = null;

interface LocalSoftLockEntry {
  eventId: string;
  customerHash: string;
  quantity: number;
  expiresAtMs: number;
}
const localSoftLocks = new Map<string, LocalSoftLockEntry>();

function buildLocalHoldKey(eventId: string, customerHash: string): string {
  return `${eventId}::${customerHash}`;
}

function getActiveLocalSoftLock(
  eventId: string,
  customerHash: string
): LocalSoftLockEntry | null {
  const key = buildLocalHoldKey(eventId, customerHash);
  const entry = localSoftLocks.get(key);
  if (!entry) return null;
  if (entry.expiresAtMs <= Date.now()) {
    localSoftLocks.delete(key);
    return null;
  }
  return entry;
}

const BOT_BLOCKED_UI_MESSAGE =
  'Detectamos una actividad inusual en tu sesión. Por favor ingresa tus datos manualmente e inténtalo de nuevo.';

// Intento de sincronización silenciosa con el Backend en el inicio
void fetchLiveEvents();

export async function fetchLiveEvents(): Promise<EventItem[]> {
  try {
    const res = await fetch(`${BACKEND_BASE_URL}/events`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return getEventsCatalog();

    const backendEvents = await res.json();
    if (Array.isArray(backendEvents) && backendEvents.length > 0) {
      isBackendLive = true;
      // Author's anti-vibecoding note: sincronizar cupos reales desde Redis/SQLite preservando priceBs a la tasa BCV vigente
      const activeRate = currentBcvRateInfo.rate_bs || BCV_RATE_BS;
      eventsStore = eventsStore.map((localEv) => {
        const remote = backendEvents.find(
          (b: any) => b.event_id === localEv.id || b.event_id === localEv.slug
        );
        if (!remote) return localEv;
        return {
          ...localEv,
          priceBs: Math.round(localEv.priceUsd * activeRate * 100) / 100,
          totalCapacity: remote.total_stock || localEv.totalCapacity,
          availableCount: remote.available_stock ?? localEv.availableCount,
          reservedCount: remote.reserved_stock ?? localEv.reservedCount,
          soldCount: remote.sold_stock ?? localEv.soldCount,
        };
      });
    }
  } catch {
    isBackendLive = false;
  }
  return getEventsCatalog();
}

export const syncEventsFromBackend = fetchLiveEvents;

// ============================================================================
// SERVICIOS DE EVENTOS Y CARTELERA
// ============================================================================

export function getEventsCatalog(): EventItem[] {
  return [...eventsStore];
}

export function getEventById(eventId: string): EventItem | undefined {
  const found = eventsStore.find((e) => e.id === eventId);
  return found ? { ...found } : undefined;
}

export function incrementEventViewCount(eventId: string): void {
  eventsStore = eventsStore.map((ev) =>
    ev.id === eventId ? { ...ev, viewsCount: ev.viewsCount + 1 } : ev
  );
  fetch(`${BACKEND_BASE_URL}/analytics/event-view`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event_id: eventId }),
  }).catch(() => {});
}

export function createOrganizerEvent(rawInput: CreateNewEventInput): EventItem {
  enforceZeroPersistentPiiStorage();
  const input = sanitizeOrganizerEventInput(rawInput);

  const themes: PosterTheme[] = ['violet', 'emerald', 'amber', 'rose'];
  const emojis: Record<EventItem['category'], string> = {
    'Música & Fiestas': '🎵',
    'Gaming & Tech': '🕹️',
    'Comedia & Cultura': '🎭',
  };

  const priceUsd = Math.max(1, Number(input.priceUsd));
  const priceBs = Math.round(priceUsd * currentBcvRateInfo.rate_bs * 100) / 100;
  const capacity = Math.max(10, Math.round(input.totalCapacity));
  const slug = input.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');

  const newEvent: EventItem = {
    id: `evt-${Date.now().toString(36)}`,
    slug: slug || `evento-${Date.now()}`,
    title: input.title,
    tagline: input.description.slice(0, 95),
    description: input.description,
    highlights: [
      'Entrada digital inmediata pagando con Pago Móvil',
      'Acceso rápido mostrando tu código QR desde el celular',
      'Cupos controlados en tiempo real',
    ],
    category: input.category,
    posterTheme: themes[eventsStore.length % themes.length],
    posterEmoji: emojis[input.category] || '✨',
    organizerName: 'Organizador Verificado VelozTix',
    instagramHandle: `@${(slug || 'evento').slice(0, 14)}`,
    dateLabel: input.dateLabel || 'Próximamente',
    shortDateBadge: 'NUEVO',
    timeLabel: input.timeLabel || '8:00 PM',
    venue: input.venue || 'Caracas',
    city: 'Caracas',
    priceUsd,
    priceBs,
    totalCapacity: capacity,
    soldCount: 0,
    reservedCount: 0,
    availableCount: capacity,
    maxPerOrder: 6,
    viewsCount: 1,
  };

  eventsStore = [newEvent, ...eventsStore];
  return newEvent;
}

// ============================================================================
// FLUJO TRANSACCIONAL DEL COMPRADOR (Autorización, Captura y Reverso)
// ============================================================================

/**
 * Paso 1 -> Paso 2: Reserva temporal de cupos + Generación de Orden QR Dinámico
 * Conexión con POST /api/v1/orders/authorize con cabeceras seguras y fallback en memoria.
 */
export async function createTicketReservation(
  eventId: string,
  quantity: number,
  rawBuyer: BuyerCheckoutForm,
  telemetry: BehavioralTelemetryVector
): Promise<TicketOrder> {
  enforceZeroPersistentPiiStorage();
  const buyer = sanitizeBuyerCheckoutForm(rawBuyer);

  const event = eventsStore.find((e) => e.id === eventId);
  if (!event) {
    throw new Error('El evento seleccionado no está disponible.');
  }
  const localCustomerHashPreview = await generateCustomerHash(buyer);
  const localHoldPreview = getActiveLocalSoftLock(eventId, localCustomerHashPreview);
  if (!isBackendLive && event.availableCount + (localHoldPreview?.quantity ?? 0) < quantity) {
    throw new Error('No quedan suficientes cupos disponibles para esta cantidad.');
  }

  const activeRateBs = currentBcvRateInfo.rate_bs || BCV_RATE_BS;
  const pricing = calculateVelozTixPricing(
    event.priceUsd,
    quantity,
    activeRateBs
  );
  const maskedCedulaValue = maskCedula(buyer.docPrefix, buyer.cedulaDigits);
  const maskedPhoneValue = maskPhone(buyer.phonePrefix, buyer.phoneDigits);
  const maskedEmailValue = maskEmail(buyer.email);

  const nationalId = `${buyer.docPrefix}-${buyer.cedulaDigits}`;
  const phoneNumber = `+58${buyer.phonePrefix.replace(/^0/, '')}${buyer.phoneDigits}`;
  const clientOrderId = `VT-${Math.floor(85000 + Math.random() * 14999)}`;

  const buildAuthorizePayload = (rateBs: number) => ({
    event_id: event.id,
    items: [
      {
        ticket_tier_id: 'general',
        quantity,
        unit_price_bs: Math.round(event.priceUsd * rateBs * 100) / 100,
      },
    ],
    buyer_pii: {
      full_name: buyer.fullName,
      national_id: nationalId,
      phone_number: phoneNumber,
      email: buyer.email,
    },
    telemetry: {
      dwell_time: telemetry.dwell_time_ms,
      scroll_depth: telemetry.scroll_depth_pct,
      checkout_fill_time_ms:
        telemetry.keystroke_dynamics?.checkout_fill_time_ms ?? 0,
      keystroke_dynamics: {
        avg_flight_time_ms:
          telemetry.keystroke_dynamics?.avg_inter_key_ms || 120,
        // Cuando hay pegado instantáneo (copy_paste_flag), el índice refleja trayectoria lineal automatizada
        cursor_linearity_index: telemetry.keystroke_dynamics?.copy_paste_flag
          ? 0.94
          : telemetry.cursor_linearity_index ??
            (telemetry.pointer_events_count > 0 ? 0.35 : 0.82),
      },
      copy_paste_flag:
        telemetry.keystroke_dynamics?.copy_paste_flag ?? false,
      tab_switch_count: telemetry.tab_switch_count,
      device_fingerprint: telemetry.device_fingerprint || 'dfp_web_client',
    },
  });

  // Intento de conexión al Backend Merchant real (POST /api/v1/orders/authorize)
  try {
    let authorizePayload = buildAuthorizePayload(activeRateBs);
    let secureHeaders = await buildSecureRequestHeaders(authorizePayload);
    let response = await fetch(`${BACKEND_BASE_URL}/orders/authorize`, {
      method: 'POST',
      headers: {
        ...secureHeaders,
        'X-VelozTix-API-Key': API_KEY,
      },
      body: JSON.stringify(authorizePayload),
    });

    if (response.status === 400) {
      const errBody = await response.clone().json().catch(() => null);
      if (errBody?.error_code === 'PRICE_TAMPERING_DETECTED') {
        const refreshedBcv = await fetchLiveBcvRate();
        authorizePayload = buildAuthorizePayload(refreshedBcv.rate_bs);
        secureHeaders = await buildSecureRequestHeaders(authorizePayload);
        response = await fetch(`${BACKEND_BASE_URL}/orders/authorize`, {
          method: 'POST',
          headers: {
            ...secureHeaders,
            'X-VelozTix-API-Key': API_KEY,
          },
          body: JSON.stringify(authorizePayload),
        });
      } else if (errBody?.error_code === 'INVALID_FULL_NAME' || errBody?.error_code === 'INVALID_INPUT') {
        isBackendLive = true;
        throw new Error(
          errBody?.message ||
            'El nombre y apellido ingresado no cumple con la política de validación.'
        );
      }
    }

    if (response.status === 403) {
      isBackendLive = true;
      blockedBotsCount += 1;
      protectedTicketsLocal += quantity;
      localEvaluatedSessions += 1;
      throw new Error(BOT_BLOCKED_UI_MESSAGE);
    }

    if (response.status === 409) {
      isBackendLive = true;
      const conflictData = await response.json().catch(() => null);
      throw new Error(
        conflictData?.message ||
          'No hay stock disponible suficiente para completar la orden.'
      );
    }

    if (response.status === 201) {
      const authData = await response.json();
      isBackendLive = true;
      localEvaluatedSessions += 1;
      if (typeof authData.ai_evaluation?.inference_latency_ms === 'number') {
        localLatenciesMs.push(authData.ai_evaluation.inference_latency_ms);
      }

      const totalBs = authData.amount_bs || pricing.totalBs;
      const resumedFromSoftLock = Boolean(authData.soft_lock_resumed);
      const resumedQty = resumedFromSoftLock ? Number(authData.resumed_quantity || 0) : 0;
      const deltaQty = quantity - resumedQty;

      eventsStore = eventsStore.map((ev) =>
        ev.id === eventId
          ? {
              ...ev,
              availableCount: Math.max(0, ev.availableCount - deltaQty),
              reservedCount: Math.max(0, ev.reservedCount + deltaQty),
            }
          : ev
      );
      if (authData.customer_hash) {
        localSoftLocks.set(buildLocalHoldKey(event.id, authData.customer_hash), {
          eventId: event.id,
          customerHash: authData.customer_hash,
          quantity,
          expiresAtMs: authData.inventory_hold_expires_at
            ? new Date(authData.inventory_hold_expires_at).getTime()
            : Date.now() + INVENTORY_HOLD_TTL_SECONDS * 1000,
        });
      }
      void fetchLiveEvents();

      const dynamicQrString =
        authData.qr_dynamic_payload?.qr_string_token ||
        `PAGO_MOVIL|BANCO:${authData.qr_dynamic_payload?.destination_bank_code || '0102'}|RIF:${authData.qr_dynamic_payload?.merchant_tax_id || 'J501234567'}|TEL:${authData.qr_dynamic_payload?.merchant_phone_masked || '0414-4589'}|MONTO_BS:${totalBs.toFixed(2)}|MONTO_USD:${pricing.totalUsd.toFixed(2)}|REF:${authData.order_id}`;

      const connectedOrder: TicketOrder = {
        id: authData.order_id,
        eventId: event.id,
        eventTitle: event.title,
        eventDateLabel: event.dateLabel,
        eventTimeLabel: event.timeLabel,
        eventVenue: event.venue,
        posterTheme: event.posterTheme,
        quantity,
        unitPriceUsd: event.priceUsd,
        subtotalTicketsUsd: pricing.subtotalUsd,
        percentageFeeUsd: pricing.percentageFeeUsd,
        flatFeeUsd: pricing.flatFeeUsd,
        totalCommissionUsd: pricing.totalCommissionUsd,
        totalUsd: pricing.totalUsd,
        totalBs,
        netOrganizerUsd: pricing.netOrganizerUsd,
        status: 'pending',
        createdAtIso: new Date().toISOString(),
        buyerName: buyer.fullName.trim(),
        maskedCedula: maskedCedulaValue,
        maskedPhone: maskedPhoneValue,
        maskedEmail: maskedEmailValue,
        customerHashInternal: authData.customer_hash,
        pagoMovil: {
          bankName: 'Banco de Venezuela (0102)',
          bankCode: authData.qr_dynamic_payload?.destination_bank_code || '0102',
          rif: authData.qr_dynamic_payload?.merchant_tax_id || 'J-501234567',
          phone: authData.qr_dynamic_payload?.merchant_phone_masked || '0414-4589',
          conceptRef: authData.order_id,
          qrPayload: dynamicQrString,
          expiresAtIso: authData.expires_at,
          ttlSeconds: authData.qr_dynamic_payload?.ttl_seconds || ORDER_TTL_SECONDS,
          inventoryHoldExpiresAtIso: authData.inventory_hold_expires_at ?? null,
          inventoryHoldTtlSeconds:
            authData.inventory_hold_ttl_seconds ?? INVENTORY_HOLD_TTL_SECONDS,
        },
        gatePassQr: '',
        reconciled: false,
        softLockResumed: resumedFromSoftLock,
        resumedQuantity: resumedQty,
        buyerProfileInternal:
          authData.ai_evaluation?.profile_tag === 'COMPRADOR_INDECISO'
            ? 'indeciso'
            : 'fan_directo',
      };

      ordersStore = [connectedOrder, ...ordersStore];
      return connectedOrder;
    }
  } catch (err: any) {
    if (
      err?.message &&
      (err.message.includes('actividad inusual') ||
        err.message.includes('stock disponible'))
    ) {
      throw err;
    }
    isBackendLive = false;
  }

  // ==========================================
  // FALLBACK AUTÓNOMO 100% EN MEMORIA
  // ==========================================
  const customerHash = localCustomerHashPreview;
  const silentEval = evaluateSilentTelemetry(telemetry);
  localEvaluatedSessions += 1;
  localLatenciesMs.push(silentEval.inferenceLatencyMs);

  if (!silentEval.approved) {
    blockedBotsCount += 1;
    protectedTicketsLocal += quantity;
    throw new Error(BOT_BLOCKED_UI_MESSAGE);
  }

  const existingLocalHold = getActiveLocalSoftLock(eventId, customerHash);
  const localResumedQty = existingLocalHold ? existingLocalHold.quantity : 0;
  const localDeltaQty = quantity - localResumedQty;
  if (event.availableCount < localDeltaQty) {
    throw new Error('No quedan suficientes cupos disponibles para esta cantidad.');
  }

  eventsStore = eventsStore.map((ev) =>
    ev.id === eventId
      ? {
          ...ev,
          availableCount: Math.max(0, ev.availableCount - localDeltaQty),
          reservedCount: Math.max(0, ev.reservedCount + localDeltaQty),
        }
      : ev
  );

  const holdExpiresAtMs =
    existingLocalHold?.expiresAtMs ?? Date.now() + INVENTORY_HOLD_TTL_SECONDS * 1000;
  localSoftLocks.set(buildLocalHoldKey(eventId, customerHash), {
    eventId,
    customerHash,
    quantity,
    expiresAtMs: holdExpiresAtMs,
  });

  const ttlSeconds = ORDER_TTL_SECONDS;
  const expiresAtIso = new Date(Date.now() + ttlSeconds * 1000).toISOString();

  const newOrder: TicketOrder = {
    id: clientOrderId,
    eventId: event.id,
    eventTitle: event.title,
    eventDateLabel: event.dateLabel,
    eventTimeLabel: event.timeLabel,
    eventVenue: event.venue,
    posterTheme: event.posterTheme,
    quantity,
    unitPriceUsd: event.priceUsd,
    subtotalTicketsUsd: pricing.subtotalUsd,
    percentageFeeUsd: pricing.percentageFeeUsd,
    flatFeeUsd: pricing.flatFeeUsd,
    totalCommissionUsd: pricing.totalCommissionUsd,
    totalUsd: pricing.totalUsd,
    totalBs: pricing.totalBs,
    netOrganizerUsd: pricing.netOrganizerUsd,
    status: 'pending',
    createdAtIso: new Date().toISOString(),
    buyerName: buyer.fullName,
    maskedCedula: maskedCedulaValue,
    maskedPhone: maskedPhoneValue,
    maskedEmail: maskedEmailValue,
    customerHashInternal: customerHash,
    pagoMovil: {
      bankName: 'Banco Mercantil (0105)',
      bankCode: '0105',
      rif: 'J-50482910-3',
      phone: '0414-288-9010',
      conceptRef: clientOrderId,
      qrPayload: `PAGO_MOVIL|BANCO:0105|RIF:J504829103|TEL:04142889010|MONTO_BS:${pricing.totalBs.toFixed(2)}|MONTO_USD:${pricing.totalUsd.toFixed(2)}|REF:${clientOrderId}`,
      expiresAtIso,
      ttlSeconds,
      inventoryHoldExpiresAtIso: new Date(holdExpiresAtMs).toISOString(),
      inventoryHoldTtlSeconds: Math.max(
        0,
        Math.floor((holdExpiresAtMs - Date.now()) / 1000)
      ),
    },
    gatePassQr: '',
    reconciled: false,
    softLockResumed: Boolean(existingLocalHold),
    resumedQuantity: localResumedQty,
    buyerProfileInternal:
      silentEval.buyerProfile === 'indeciso' ? 'indeciso' : 'fan_directo',
  };

  ordersStore = [newOrder, ...ordersStore];
  return newOrder;
}

/**
 * Paso 2 -> Paso 3: Confirmación de Pago Móvil y Emisión de Boleto Digital
 * [SIMULADO - SANDBOX ACADÉMICO INSTAPAGO]
 * Simulador propio que emula el contrato de mediación sin utilizar endpoints privados de la API real de InstaPago.
 * Zero-Trust Frontend: El cliente llama a POST /api/v1/sandbox/trigger-webhook
 */
export async function confirmTicketOrderPayment(
  orderId: string
): Promise<TicketOrder> {
  const existing = ordersStore.find((o) => o.id === orderId);
  if (!existing) {
    throw new Error('No se encontró la orden.');
  }
  if (existing.status === 'paid') {
    return existing;
  }

  let gateQr: string | null = null;

  // 1. Intento de disparo a través del Sandbox Seguro en el Backend
  try {
    const triggerPayload = {
      order_id: existing.id,
      event_type: 'payment.captured',
    };
    const secureHeaders = await buildSecureRequestHeaders(triggerPayload);
    const triggerRes = await fetch(`${BACKEND_BASE_URL}/sandbox/trigger-webhook`, {
      method: 'POST',
      headers: secureHeaders,
      body: JSON.stringify(triggerPayload),
    });

    if (triggerRes.ok) {
      // 2. Consultar el estado real de la orden para obtener el boleto JWT firmado sin PII
      const statusRes = await fetch(`${BACKEND_BASE_URL}/orders/${existing.id}/status`, {
        headers: {
          'X-VelozTix-API-Key': API_KEY,
        },
      });
      if (statusRes.ok) {
        const statusJson = await statusRes.json();
        if (statusJson.ticket_qr) {
          gateQr = statusJson.ticket_qr;
        }
      }
    }
  } catch {
    // Si el backend no responde, gateQr usará el fallback firmado en memoria
  }

  if (!gateQr) {
    gateQr = await generateSignedGateToken(
      existing.id,
      existing.eventId,
      existing.quantity
    );
  }

  eventsStore = eventsStore.map((ev) => {
    if (ev.id !== existing.eventId) return ev;
    if (existing.status === 'pending') {
      return {
        ...ev,
        reservedCount: Math.max(0, ev.reservedCount - existing.quantity),
        soldCount: ev.soldCount + existing.quantity,
      };
    }
    return {
      ...ev,
      availableCount: Math.max(0, ev.availableCount - existing.quantity),
      soldCount: ev.soldCount + existing.quantity,
    };
  });

  const updated: TicketOrder = {
    ...existing,
    status: 'paid',
    gatePassQr: gateQr,
  };

  ordersStore = ordersStore.map((o) => (o.id === orderId ? updated : o));
  localSoftLocks.delete(buildLocalHoldKey(existing.eventId, existing.customerHashInternal));
  return updated;
}

/**
 * Secuencia de Reverso / Anulación: Libera el cupo y cancela la orden
 */
export function cancelOrReverseTicketOrder(orderId: string): TicketOrder {
  const existing = ordersStore.find((o) => o.id === orderId);
  if (!existing) {
    throw new Error('No se encontró la orden.');
  }
  if (existing.status === 'cancelled') {
    return existing;
  }

  // Notificación asíncrona segura al backend sandbox
  fetch(`${BACKEND_BASE_URL}/sandbox/trigger-webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      order_id: existing.id,
      event_type: 'payment.failed',
      rejection_reason: 'CANCELACION_USUARIO_O_TIMEOUT',
    }),
  }).catch(() => {
    // Silencioso en caso de backend apagado
  });

  eventsStore = eventsStore.map((ev) => {
    if (ev.id !== existing.eventId) return ev;
    if (existing.status === 'pending') {
      return {
        ...ev,
        reservedCount: Math.max(0, ev.reservedCount - existing.quantity),
        availableCount: ev.availableCount + existing.quantity,
      };
    }
    if (existing.status === 'paid') {
      return {
        ...ev,
        soldCount: Math.max(0, ev.soldCount - existing.quantity),
        availableCount: ev.availableCount + existing.quantity,
      };
    }
    return ev;
  });

  const updated: TicketOrder = {
    ...existing,
    status: 'cancelled',
    gatePassQr: '',
    reconciled: false,
  };

  ordersStore = ordersStore.map((o) => (o.id === orderId ? updated : o));
  localSoftLocks.delete(buildLocalHoldKey(existing.eventId, existing.customerHashInternal));
  return updated;
}

/**
 * Expiración del TTL de pago (05:00 / 300s) conservando el Soft-Lock de 20 minutos:
 * La orden pasa a REVERSED, pero las entradas SIGUEN descontadas de `availableCount` (retenidas en `reservedCount`)
 * para que el mismo comprador pueda retomar su pago con los mismos datos sin perder su cupo.
 */
export async function expireTicketOrderKeepHold(orderId: string): Promise<TicketOrder> {
  const existing = ordersStore.find((o) => o.id === orderId);
  if (!existing) {
    throw new Error('No se encontró la orden.');
  }

  try {
    await fetch(`${BACKEND_BASE_URL}/sandbox/expire-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order_id: existing.id }),
    });
    await fetchLiveEvents();
  } catch {
    // Modo offline: mantiene reservedCount y availableCount sin devolver al pool público
  }

  const holdExpiresAtMs = existing.pagoMovil.inventoryHoldExpiresAtIso
    ? new Date(existing.pagoMovil.inventoryHoldExpiresAtIso).getTime()
    : Date.now() + INVENTORY_HOLD_TTL_SECONDS * 1000;
  localSoftLocks.set(buildLocalHoldKey(existing.eventId, existing.customerHashInternal), {
    eventId: existing.eventId,
    customerHash: existing.customerHashInternal,
    quantity: existing.quantity,
    expiresAtMs: holdExpiresAtMs,
  });

  const updated: TicketOrder = {
    ...existing,
    status: 'cancelled',
    gatePassQr: '',
    reconciled: false,
  };
  ordersStore = ordersStore.map((o) => (o.id === orderId ? updated : o));
  return updated;
}

/**
 * Simula estado Sold Out (0 entradas disponibles) en un evento para demostración de flujo agotado.
 */
export async function simulateEventSoldOut(eventId: string): Promise<void> {
  try {
    await fetch(`${BACKEND_BASE_URL}/sandbox/events/${encodeURIComponent(eventId)}/sold-out`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
  } catch {
    // Fallback local
  }

  for (const [key, hold] of localSoftLocks.entries()) {
    if (hold.eventId === eventId) {
      localSoftLocks.delete(key);
    }
  }

  eventsStore = eventsStore.map((ev) =>
    ev.id === eventId
      ? {
          ...ev,
          availableCount: 0,
          reservedCount: 0,
          soldCount: ev.totalCapacity,
        }
      : ev
  );
  await fetchLiveEvents();
}

/**
 * Restaura el stock de un evento (o 'all' para todos) a su aforo original limpio.
 */
export async function restockEventToOriginal(eventId: string): Promise<void> {
  try {
    await fetch(`${BACKEND_BASE_URL}/sandbox/events/${encodeURIComponent(eventId)}/restock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
  } catch {
    // Fallback local
  }

  if (eventId === 'all') {
    localSoftLocks.clear();
    eventsStore = eventsStore.map((ev) => ({
      ...ev,
      availableCount: ev.totalCapacity,
      reservedCount: 0,
      soldCount: 0,
    }));
  } else {
    for (const [key, hold] of localSoftLocks.entries()) {
      if (hold.eventId === eventId) {
        localSoftLocks.delete(key);
      }
    }
    eventsStore = eventsStore.map((ev) =>
      ev.id === eventId
        ? {
            ...ev,
            availableCount: ev.totalCapacity,
            reservedCount: 0,
            soldCount: 0,
          }
        : ev
    );
  }
  await fetchLiveEvents();
}

export interface TicketEmailDispatchResult {
  status: 'dispatched';
  order_id: string;
  ticket_id: string;
  masked_email: string;
  dispatched_at_utc: string;
  dispatch_mode: '[SIMULADO - DESPACHO DE CORREO]' | 'SMTP_LIVE';
  audit_trace_id: string;
}

/**
 * Reenvía la entrada digital al correo electrónico cifrado en bóveda del comprador.
 * Llama a POST /api/v1/orders/:order_id/resend-email con fallback determinístico en modo demo/offline.
 */
export async function resendTicketOrderEmail(
  orderId: string
): Promise<TicketEmailDispatchResult> {
  const existing = ordersStore.find((o) => o.id === orderId);

  try {
    const secureHeaders = await buildSecureRequestHeaders({ order_id: orderId });
    const response = await fetch(
      `${BACKEND_BASE_URL}/orders/${encodeURIComponent(orderId)}/resend-email`,
      {
        method: 'POST',
        headers: {
          ...secureHeaders,
          'X-VelozTix-API-Key': API_KEY,
        },
      }
    );

    if (response.ok) {
      isBackendLive = true;
      return (await response.json()) as TicketEmailDispatchResult;
    }

    if (
      response.status === 400 ||
      response.status === 401 ||
      response.status === 404 ||
      response.status === 409 ||
      response.status === 429
    ) {
      isBackendLive = true;
      const errBody = await response.json().catch(() => null);
      if (!(response.status === 404 && existing)) {
        throw new Error(
          errBody?.message || 'No pudimos reenviar tu entrada en este momento.'
        );
      }
    }
  } catch (err: any) {
    if (
      err instanceof Error &&
      isBackendLive &&
      !err.message.toLowerCase().includes('fetch')
    ) {
      throw err;
    }
  }

  if (!existing || existing.status !== 'paid') {
    throw new Error(
      'La orden debe estar pagada y vigente para reenviar la entrada por correo.'
    );
  }

  return {
    status: 'dispatched',
    order_id: existing.id,
    ticket_id: `tkt_demo_${existing.id.replace(/[^a-zA-Z0-9]/g, '').slice(-6)}`,
    masked_email: existing.maskedEmail,
    dispatched_at_utc: new Date().toISOString(),
    dispatch_mode: '[SIMULADO - DESPACHO DE CORREO]',
    audit_trace_id: `aud_eml_${Date.now().toString(16)}`,
  };
}

export interface TicketScanVerdict {
  outcome: 'ACCESS_GRANTED' | 'ALREADY_USED' | 'INVALID_OR_REVOKED';
  http_status: number;
  error_code?: string;
  message: string;
  ticket_id?: string;
  order_id?: string;
  event_id?: string;
  event_name?: string;
  quantity?: number;
  holder_dni_masked?: string;
  holder_phone_masked?: string;
  used_at_utc?: string;
  redeemed_by_gate?: string;
  audit_trace_id?: string;
}

/**
 * Valida y redime en puerta un token QR JWT de entrada digital contra POST /api/v1/merchant/tickets/scan.
 */
export async function scanMerchantTicketQr(
  qrToken: string,
  gateLabel = 'Puerta Principal'
): Promise<TicketScanVerdict> {
  const payload = {
    qr_token: qrToken.trim(),
    gate_label: gateLabel.trim() || 'Puerta Principal',
  };

  try {
    const secureHeaders = await buildSecureRequestHeaders(payload);
    const response = await fetch(`${BACKEND_BASE_URL}/merchant/tickets/scan`, {
      method: 'POST',
      headers: {
        ...secureHeaders,
        'X-VelozTix-API-Key': API_KEY,
      },
      body: JSON.stringify(payload),
    });

    const data = await response.json().catch(() => ({}));

    if (response.ok) {
      isBackendLive = true;
      return {
        outcome: 'ACCESS_GRANTED',
        http_status: response.status,
        message: 'Entrada verificada y redimida exitosamente en puerta.',
        ticket_id: data.ticket_id,
        order_id: data.order_id,
        event_id: data.event_id,
        event_name: data.event_name,
        quantity: data.quantity,
        holder_dni_masked: data.holder_dni_masked,
        holder_phone_masked: data.holder_phone_masked,
        used_at_utc: data.used_at_utc,
        redeemed_by_gate: data.redeemed_by_gate,
        audit_trace_id: data.audit_trace_id,
      };
    }

    if (response.status === 409) {
      isBackendLive = true;
      return {
        outcome: 'ALREADY_USED',
        http_status: 409,
        error_code: data.error_code || 'TICKET_ALREADY_USED',
        message:
          data.message ||
          'Entrada ya utilizada previamente. Intento de reingreso bloqueado.',
        ticket_id: data.ticket_id,
        order_id: data.order_id,
        used_at_utc: data.used_at_utc,
        redeemed_by_gate: data.redeemed_by_gate,
        audit_trace_id: data.audit_trace_id,
      };
    }

    if (response.status === 401 || response.status === 403 || response.status === 429) {
      isBackendLive = true;
      return {
        outcome: 'INVALID_OR_REVOKED',
        http_status: response.status,
        error_code:
          data.error_code ||
          (response.status === 403 ? 'TICKET_REVOKED' : 'INVALID_TICKET_QR'),
        message:
          data.message ||
          'El código QR no es válido, fue manipulado o el boleto fue revocado.',
        ticket_id: data.ticket_id,
        order_id: data.order_id,
        audit_trace_id: data.audit_trace_id,
      };
    }

    return {
      outcome: 'INVALID_OR_REVOKED',
      http_status: response.status,
      error_code: data.error_code || 'SCAN_ERROR',
      message: data.message || 'No se pudo validar el código QR en este momento.',
    };
  } catch {
    return {
      outcome: 'INVALID_OR_REVOKED',
      http_status: 0,
      error_code: 'BACKEND_UNREACHABLE',
      message:
        'No se pudo conectar con el servidor de validación de VelozTix. Verifica que el backend esté activo.',
    };
  }
}

// ============================================================================
// PORTAL ORGANIZADOR: ÓRDENES, CONCILIACIÓN Y ANALÍTICA COMERCIAL
// ============================================================================

export interface PaginationMeta {
  page: number;
  page_size: number;
  total_items: number;
  total_pages: number;
  has_next: boolean;
  has_prev: boolean;
}

export interface MerchantOrdersSummary {
  total_orders: number;
  pending_reconciliation_count: number;
  total_tickets_sold: number;
  subtotal_tickets_usd: number;
  gross_collected_usd: number;
  gross_collected_bs: number;
  veloz_percentage_fee_usd: number;
  veloz_flat_fee_usd: number;
  veloz_commission_usd: number;
  net_payout_usd: number;
}

export interface PaginatedOrdersResult {
  items: TicketOrder[];
  pagination: PaginationMeta;
  summary: MerchantOrdersSummary | null;
}

export interface FetchOrganizerOrdersParams {
  page?: number;
  pageSize?: number;
  status?: OrderListFilter;
  sort?: 'recent' | 'reconciliation_priority';
}

interface BackendMerchantOrderDto {
  order_id: string;
  event_id: string;
  event_title: string;
  customer_hash: string;
  dni_masked: string;
  phone_masked: string;
  status: string;
  quantity: number;
  bcv_exchange_rate: number;
  gross_amount_bs: number;
  payment_reference: string | null;
  de37_rrn: string;
  ticket_count: number;
  redeemed_tickets_count?: number;
  is_redeemed?: boolean;
  active_ticket_qr: string | null;
  profile_tag: string;
  has_pending_issue: boolean;
  created_at: string;
}

interface BackendPaginatedOrdersResponse {
  items: BackendMerchantOrderDto[];
  pagination: PaginationMeta;
  summary: MerchantOrdersSummary;
}

let lastMerchantSummary: MerchantOrdersSummary | null = null;

function mapRemoteOrderToTicketOrder(ord: BackendMerchantOrderDto): TicketOrder {
  const matchedEvent = eventsStore.find((e) => e.id === ord.event_id);
  const rate =
    ord.bcv_exchange_rate || currentBcvRateInfo.rate_bs || BCV_RATE_BS;
  const qty = Math.max(1, Number(ord.quantity) || 1);
  const unitPriceUsd =
    matchedEvent?.priceUsd ??
    Number((ord.gross_amount_bs / qty / rate).toFixed(2));
  const pricing = calculateVelozTixPricing(unitPriceUsd, qty, rate);

  let status: TicketOrder['status'] = 'pending';
  if (
    ord.status === 'SETTLED' ||
    ord.status === 'CAPTURED' ||
    ord.status === 'RECONCILED'
  ) {
    status = 'paid';
  } else if (ord.status === 'REVERSED' || ord.status === 'REFUND_PENDING') {
    status = 'cancelled';
  }

  const paymentRef = ord.payment_reference || ord.de37_rrn || ord.order_id;
  const qrToken = `PAGO_MOVIL|BANCO:0102|RIF:J501234567|TEL:0414-4589|MONTO_BS:${Number(ord.gross_amount_bs).toFixed(2)}|MONTO_USD:${pricing.totalUsd.toFixed(2)}|REF:${ord.order_id}`;

  return {
    id: ord.order_id,
    eventId: ord.event_id,
    eventTitle: matchedEvent?.title || ord.event_title || ord.event_id,
    eventDateLabel: matchedEvent?.dateLabel || 'Fecha confirmada',
    eventTimeLabel: matchedEvent?.timeLabel || 'Horario del evento',
    eventVenue: matchedEvent?.venue || 'Caracas',
    posterTheme: matchedEvent?.posterTheme || 'violet',
    quantity: qty,
    unitPriceUsd,
    subtotalTicketsUsd: pricing.subtotalUsd,
    percentageFeeUsd: pricing.percentageFeeUsd,
    flatFeeUsd: pricing.flatFeeUsd,
    totalCommissionUsd: pricing.totalCommissionUsd,
    totalUsd: pricing.totalUsd,
    totalBs: Number(ord.gross_amount_bs) || pricing.totalBs,
    netOrganizerUsd: pricing.netOrganizerUsd,
    status,
    createdAtIso: ord.created_at,
    buyerName: 'Asistente Verificado',
    maskedCedula: ord.dni_masked || 'V-**.*00.000',
    maskedPhone: ord.phone_masked || '0414-***-0000',
    maskedEmail: 'asistente@protegido.ve',
    customerHashInternal: ord.customer_hash,
    pagoMovil: {
      bankName: 'Banco de Venezuela (0102)',
      bankCode: '0102',
      rif: 'J-501234567',
      phone: '0414-4589',
      conceptRef: paymentRef,
      qrPayload: qrToken,
      expiresAtIso: new Date(
        new Date(ord.created_at).getTime() + 300_000
      ).toISOString(),
      ttlSeconds: 300,
    },
    gatePassQr: ord.active_ticket_qr || '',
    reconciled: ord.status === 'RECONCILED',
    redeemedTicketsCount: ord.redeemed_tickets_count ?? 0,
    isRedeemed: Boolean(ord.is_redeemed),
    buyerProfileInternal:
      ord.profile_tag === 'COMPRADOR_INDECISO' ? 'indeciso' : 'fan_directo',
  };
}

function paginateLocalOrders(
  page: number,
  pageSize: number,
  status: OrderListFilter
): PaginatedOrdersResult {
  const filtered =
    status === 'all'
      ? [...ordersStore]
      : status === 'redeemed'
      ? ordersStore.filter((o) => Boolean(o.isRedeemed))
      : ordersStore.filter((o) => o.status === status);
  const totalItems = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const offset = (safePage - 1) * pageSize;
  return {
    items: filtered.slice(offset, offset + pageSize),
    pagination: {
      page: safePage,
      page_size: pageSize,
      total_items: totalItems,
      total_pages: totalPages,
      has_next: safePage < totalPages,
      has_prev: safePage > 1,
    },
    summary: lastMerchantSummary,
  };
}

export async function fetchLiveOrganizerOrders(
  params: FetchOrganizerOrdersParams = {}
): Promise<PaginatedOrdersResult> {
  const page = Math.max(1, params.page ?? 1);
  const pageSize = Math.min(50, Math.max(1, params.pageSize ?? 10));
  const status = params.status ?? 'all';
  const sort = params.sort ?? 'recent';

  try {
    // Author's anti-vibecoding note: paginación real server-side (10 filas/petición) con totales globales desde SQLite
    const query = new URLSearchParams({
      page: String(page),
      page_size: String(pageSize),
      status,
      sort,
    });
    const res = await fetch(
      `${BACKEND_BASE_URL}/merchant/orders?${query.toString()}`,
      {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'X-VelozTix-API-Key': API_KEY,
        },
      }
    );
    if (!res.ok) {
      return paginateLocalOrders(page, pageSize, status);
    }

    const payload = (await res.json()) as BackendPaginatedOrdersResponse;
    if (!payload || !Array.isArray(payload.items)) {
      return paginateLocalOrders(page, pageSize, status);
    }

    isBackendLive = true;
    lastMerchantSummary = payload.summary;

    const mappedRemote = payload.items.map(mapRemoteOrderToTicketOrder);
    const mergedMap = new Map<string, TicketOrder>();
    for (const o of ordersStore) {
      mergedMap.set(o.id, o);
    }
    for (const r of mappedRemote) {
      mergedMap.set(r.id, r);
    }
    ordersStore = Array.from(mergedMap.values());

    if (payload.summary.total_orders === 0) {
      return paginateLocalOrders(page, pageSize, status);
    }

    return {
      items: mappedRemote,
      pagination: payload.pagination,
      summary: payload.summary,
    };
  } catch {
    // Fallback silencioso a paginación en memoria si el backend está offline
    return paginateLocalOrders(page, pageSize, status);
  }
}

export function getAllOrders(): TicketOrder[] {
  return [...ordersStore];
}

export interface ReconciliationSummary {
  subtotalTicketsUsd: number;
  grossUsd: number;
  grossBs: number;
  reconciledTicketsCount: number;
  veloztixPercentageFeeUsd: number;
  veloztixFlatFeeUsd: number;
  veloztixTotalCommissionUsd: number;
  netOrganizerUsd: number;
  allMatched: boolean;
  pendingCount: number;
  rows: ReconciliationRow[];
  pagination?: PaginationMeta;
}

function mapOrderToReconciliationRow(ord: TicketOrder): ReconciliationRow {
  const percentageFeeUsd = Number(
    (ord.subtotalTicketsUsd * COMMISSION_RATE).toFixed(2)
  );
  const flatFeeUsd = Number(
    (ord.quantity * FLAT_FEE_PER_TICKET_USD).toFixed(2)
  );
  const veloztixCommissionUsd = Number(
    (percentageFeeUsd + flatFeeUsd).toFixed(2)
  );
  const netOrganizerUsd = Number(
    (ord.totalUsd - veloztixCommissionUsd).toFixed(2)
  );
  const hasMissingTicket = !ord.gatePassQr;
  const refDisplay = ord.pagoMovil.conceptRef.startsWith('VT-')
    ? `PM-${ord.pagoMovil.conceptRef.replace('VT-', '90')}`
    : ord.pagoMovil.conceptRef;

  return {
    id: `rec-${ord.id}`,
    orderId: ord.id,
    eventId: ord.eventId,
    eventTitle: ord.eventTitle,
    buyerDisplay: `${ord.buyerName} (${ord.maskedCedula})`,
    quantity: ord.quantity,
    subtotalTicketsUsd: ord.subtotalTicketsUsd,
    amountUsd: ord.totalUsd,
    amountBs: ord.totalBs,
    percentageFeeUsd,
    flatFeeUsd,
    veloztixCommissionUsd,
    netOrganizerUsd,
    paymentRef: refDisplay,
    state: hasMissingTicket ? 'payment_without_ticket' : 'matched',
    note: hasMissingTicket
      ? 'Pago Móvil recibido · Pendiente emitir entrada al comprador'
      : 'Pago Móvil verificado y entrada activa',
  };
}

function buildPendingSeedRow(): ReconciliationRow {
  const pendingPricing = calculateVelozTixPricing(
    8.0,
    2,
    currentBcvRateInfo.rate_bs
  );
  return {
    id: 'rec-pending-pm',
    orderId: 'VT-84877',
    eventId: 'evt-cyberfest-26',
    eventTitle: 'CyberFest UCAB 2026: Valorant Finals & Indie Party',
    buyerDisplay: 'Carlos Mendoza (V-**.*39.104)',
    quantity: 2,
    subtotalTicketsUsd: pendingPricing.subtotalUsd,
    amountUsd: pendingPricing.totalUsd,
    amountBs: pendingPricing.totalBs,
    percentageFeeUsd: pendingPricing.percentageFeeUsd,
    flatFeeUsd: pendingPricing.flatFeeUsd,
    veloztixCommissionUsd: pendingPricing.totalCommissionUsd,
    netOrganizerUsd: pendingPricing.netOrganizerUsd,
    paymentRef: 'PM-9084877',
    state: 'payment_without_ticket',
    note: 'Pago Móvil recibido en cuenta · Pendiente emitir entrada al comprador',
  };
}

export async function fetchLiveReconciliationPage(
  page = 1,
  pageSize = 10
): Promise<ReconciliationSummary> {
  const result = await fetchLiveOrganizerOrders({
    page,
    pageSize,
    status: 'paid',
    sort: 'reconciliation_priority',
  });

  if (isBackendLive && result.summary && result.summary.total_orders > 0) {
    const pageRows = result.items.map(mapOrderToReconciliationRow);
    if (page === 1 && !pendingUnmatchedPaymentResolved) {
      pageRows.unshift(buildPendingSeedRow());
      if (pageRows.length > pageSize) {
        pageRows.pop();
      }
    }

    pageRows.sort((a, b) => {
      const aPending = a.state !== 'matched' ? 0 : 1;
      const bPending = b.state !== 'matched' ? 0 : 1;
      return aPending - bPending;
    });

    const extraPending = !pendingUnmatchedPaymentResolved ? 1 : 0;
    const totalItems = result.pagination.total_items + extraPending;
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
    const safePage = Math.min(Math.max(1, page), totalPages);
    const pendingCount =
      result.summary.pending_reconciliation_count + extraPending;

    return {
      subtotalTicketsUsd: result.summary.subtotal_tickets_usd,
      grossUsd: result.summary.gross_collected_usd,
      grossBs: result.summary.gross_collected_bs,
      reconciledTicketsCount: result.summary.total_tickets_sold,
      veloztixPercentageFeeUsd: result.summary.veloz_percentage_fee_usd,
      veloztixFlatFeeUsd: result.summary.veloz_flat_fee_usd,
      veloztixTotalCommissionUsd: result.summary.veloz_commission_usd,
      netOrganizerUsd: result.summary.net_payout_usd,
      allMatched: pendingCount === 0,
      pendingCount,
      rows: pageRows,
      pagination: {
        page: safePage,
        page_size: pageSize,
        total_items: totalItems,
        total_pages: totalPages,
        has_next: safePage < totalPages,
        has_prev: safePage > 1,
      },
    };
  }

  const localSummary = getReconciliationSummary();
  const totalItems = localSummary.rows.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const offset = (safePage - 1) * pageSize;

  return {
    ...localSummary,
    rows: localSummary.rows.slice(offset, offset + pageSize),
    pagination: {
      page: safePage,
      page_size: pageSize,
      total_items: totalItems,
      total_pages: totalPages,
      has_next: safePage < totalPages,
      has_prev: safePage > 1,
    },
  };
}

export function getReconciliationSummary(): ReconciliationSummary {
  const paidOrders = ordersStore.filter((o) => o.status === 'paid');
  const rows: ReconciliationRow[] = paidOrders.map(mapOrderToReconciliationRow);

  if (!pendingUnmatchedPaymentResolved) {
    rows.unshift(buildPendingSeedRow());
  }

  // Author's anti-vibecoding note: garantizar que los casos pendientes aparezcan siempre arriba en Cierre y Conciliación
  rows.sort((a, b) => {
    const aPending = a.state !== 'matched' ? 0 : 1;
    const bPending = b.state !== 'matched' ? 0 : 1;
    return aPending - bPending;
  });

  const matchedRows = rows.filter((r) => r.state === 'matched');
  const reconciledTicketsCount = matchedRows.reduce(
    (sum, r) => sum + r.quantity,
    0
  );
  const subtotalTicketsUsd = Number(
    matchedRows.reduce((sum, r) => sum + r.subtotalTicketsUsd, 0).toFixed(2)
  );
  const grossUsd = Number(
    matchedRows.reduce((sum, r) => sum + r.amountUsd, 0).toFixed(2)
  );
  const grossBs = Number(
    matchedRows.reduce((sum, r) => sum + r.amountBs, 0).toFixed(2)
  );
  const veloztixPercentageFeeUsd = Number(
    matchedRows.reduce((sum, r) => sum + r.percentageFeeUsd, 0).toFixed(2)
  );
  const veloztixFlatFeeUsd = Number(
    (reconciledTicketsCount * FLAT_FEE_PER_TICKET_USD).toFixed(2)
  );
  const veloztixTotalCommissionUsd = Number(
    (veloztixPercentageFeeUsd + veloztixFlatFeeUsd).toFixed(2)
  );
  const netOrganizerUsd = Number(
    (grossUsd - veloztixTotalCommissionUsd).toFixed(2)
  );

  const pendingCount = rows.filter((r) => r.state !== 'matched').length;

  return {
    subtotalTicketsUsd,
    grossUsd,
    grossBs,
    reconciledTicketsCount,
    veloztixPercentageFeeUsd,
    veloztixFlatFeeUsd,
    veloztixTotalCommissionUsd,
    netOrganizerUsd,
    allMatched: pendingCount === 0,
    pendingCount,
    rows,
  };
}

/**
 * Ejecuta el Cuadre de Pagos resolviendo órdenes con cobro confirmado
 * Invoca POST /api/v1/settlements/reconcile en el backend real con fallback
 */
export async function runCommercialReconciliation(): Promise<ReconciliationSummary> {
  try {
    const reconcilePayload = {
      merchant_id: 'MRC_UCAB_00129',
      action: 'EXECUTE_COMMERCIAL_SETTLEMENT',
      fee_model: '4.5% + $0.20/ticket',
    };
    const secureHeaders = await buildSecureRequestHeaders(reconcilePayload);
    await fetch(`${BACKEND_BASE_URL}/settlements/reconcile`, {
      method: 'POST',
      headers: secureHeaders,
      body: JSON.stringify(reconcilePayload),
    });
  } catch {
    // Si el backend está inactivo, opera fluidamente en memoria
  }

  if (!pendingUnmatchedPaymentResolved) {
    pendingUnmatchedPaymentResolved = true;
    const gateQr = await generateSignedGateToken(
      'VT-84877',
      'evt-cyberfest-26',
      2
    );
    const healedPricing = calculateVelozTixPricing(
      8.0,
      2,
      currentBcvRateInfo.rate_bs
    );
    const healedOrder: TicketOrder = {
      id: 'VT-84877',
      eventId: 'evt-cyberfest-26',
      eventTitle: 'CyberFest UCAB 2026: Valorant Finals & Indie Party',
      eventDateLabel: 'Sábado 21 de Noviembre',
      eventTimeLabel: '3:00 PM – 10:30 PM',
      eventVenue: 'Centro Cultural Campus Montalbán',
      posterTheme: 'violet',
      quantity: 2,
      unitPriceUsd: 8.0,
      subtotalTicketsUsd: healedPricing.subtotalUsd,
      percentageFeeUsd: healedPricing.percentageFeeUsd,
      flatFeeUsd: healedPricing.flatFeeUsd,
      totalCommissionUsd: healedPricing.totalCommissionUsd,
      totalUsd: healedPricing.totalUsd,
      totalBs: healedPricing.totalBs,
      netOrganizerUsd: healedPricing.netOrganizerUsd,
      status: 'paid',
      createdAtIso: new Date().toISOString(),
      buyerName: 'Carlos Mendoza',
      maskedCedula: 'V-**.*39.104',
      maskedPhone: '0414-***-7712',
      maskedEmail: 'ca***@gmail.com',
      customerHashInternal: '8c12ab9904ee712a',
      pagoMovil: {
        bankName: 'Banco Mercantil (0105)',
        bankCode: '0105',
        rif: 'J-50482910-3',
        phone: '0414-288-9010',
        conceptRef: 'VT-84877',
        qrPayload: `PAGO_MOVIL|BANCO:0105|RIF:J504829103|TEL:04142889010|MONTO_BS:${healedPricing.totalBs.toFixed(2)}|MONTO_USD:${healedPricing.totalUsd.toFixed(2)}|REF:VT-84877`,
        expiresAtIso: new Date().toISOString(),
        ttlSeconds: 300,
      },
      gatePassQr: gateQr,
      reconciled: true,
      buyerProfileInternal: 'fan_directo',
    };

    ordersStore = [
      healedOrder,
      ...ordersStore.map((o) =>
        o.status === 'paid' ? { ...o, reconciled: true } : o
      ),
    ];

    eventsStore = eventsStore.map((ev) =>
      ev.id === 'evt-cyberfest-26'
        ? {
            ...ev,
            availableCount: Math.max(0, ev.availableCount - 2),
            soldCount: ev.soldCount + 2,
          }
        : ev
    );
  } else {
    ordersStore = ordersStore.map((o) =>
      o.status === 'paid' ? { ...o, reconciled: true } : o
    );
  }

  return getReconciliationSummary();
}

export interface AudienceAnalyticsSummary {
  totalViews: number;
  evaluatedSessionsCount: number;
  conversionRatePct: number;
  directFansCount: number;
  directFansPct: number;
  indecisiveBuyersCount: number;
  indecisiveBuyersPct: number;
  blockedBotsCount: number;
  protectedTicketsCount: number;
  totalTicketsSold: number;
  activeUnusedTickets: number;
  redeemedTickets: number;
  attendanceRatePct: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  isLiveBackend: boolean;
  totalTelemetrySessions?: number;
  avgRiskScore?: number;
  avgInferenceLatencyMs?: number;
  telemetrySource?: 'BACKEND_LIVE' | 'MOCK_FALLBACK';
}

interface BackendTelemetryAnalyticsDto {
  total_sessions: number;
  approved_count: number;
  rejected_bots_count: number;
  profile_distribution: {
    FAN_DECIDIDO: number;
    COMPRADOR_INDECISO: number;
    RIESGO_MODERADO: number;
  };
  avg_risk_score: number;
  avg_inference_latency_ms: number;
}

let liveTelemetryAnalytics: BackendTelemetryAnalyticsDto | null = null;

export async function fetchLiveTelemetryAnalytics(): Promise<AudienceAnalyticsSummary> {
  try {
    const res = await fetch(`${BACKEND_BASE_URL}/analytics/telemetry`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (res.ok) {
      liveTelemetryAnalytics =
        (await res.json()) as BackendTelemetryAnalyticsDto;
      isBackendLive = true;
    } else {
      liveTelemetryAnalytics = null;
    }
  } catch {
    liveTelemetryAnalytics = null;
  }
  return getAudienceAnalytics();
}

function buildLocalFallbackAnalytics(): AudienceAnalyticsSummary {
  const totalViews = eventsStore.reduce((sum, e) => sum + e.viewsCount, 0);
  const totalTicketsSold = eventsStore.reduce((sum, e) => sum + e.soldCount, 0);
  const conversionRatePct = Number(
    Math.min(48.5, (totalTicketsSold / Math.max(1, totalViews)) * 100).toFixed(1)
  );

  // Author's anti-vibecoding note: si el backend responde en vivo con 0 sesiones, no mezclar estado en vivo con el 68/32 estático
  if (liveTelemetryAnalytics !== null) {
    if (liveTelemetryAnalytics.total_sessions === 0) {
      return {
        totalViews,
        evaluatedSessionsCount: 0,
        conversionRatePct,
        directFansCount: 0,
        directFansPct: 0,
        indecisiveBuyersCount: 0,
        indecisiveBuyersPct: 0,
        blockedBotsCount: 0,
        protectedTicketsCount: 0,
        totalTicketsSold,
        activeUnusedTickets: totalTicketsSold,
        redeemedTickets: 0,
        attendanceRatePct: 0,
        avgLatencyMs: 0,
        p95LatencyMs: 0,
        isLiveBackend: true,
        totalTelemetrySessions: 0,
        avgRiskScore: 0,
        avgInferenceLatencyMs: 0,
        telemetrySource: 'BACKEND_LIVE',
      };
    }

    const fans =
      liveTelemetryAnalytics.profile_distribution?.FAN_DECIDIDO ?? 0;
    const indecisive =
      liveTelemetryAnalytics.profile_distribution?.COMPRADOR_INDECISO ?? 0;
    const directFansPct =
      fans + indecisive > 0 ? Math.round((fans / (fans + indecisive)) * 100) : 0;
    const indecisiveBuyersPct = fans + indecisive > 0 ? 100 - directFansPct : 0;
    const effectiveBlockedBots = liveTelemetryAnalytics.rejected_bots_count;

    return {
      totalViews,
      evaluatedSessionsCount: liveTelemetryAnalytics.total_sessions,
      conversionRatePct,
      directFansCount: fans,
      directFansPct,
      indecisiveBuyersCount: indecisive,
      indecisiveBuyersPct,
      blockedBotsCount: effectiveBlockedBots,
      protectedTicketsCount: effectiveBlockedBots * 4,
      totalTicketsSold,
      activeUnusedTickets: totalTicketsSold,
      redeemedTickets: 0,
      attendanceRatePct: 0,
      avgLatencyMs: liveTelemetryAnalytics.avg_inference_latency_ms,
      p95LatencyMs: liveTelemetryAnalytics.avg_inference_latency_ms,
      isLiveBackend: true,
      totalTelemetrySessions: liveTelemetryAnalytics.total_sessions,
      avgRiskScore: liveTelemetryAnalytics.avg_risk_score,
      avgInferenceLatencyMs: liveTelemetryAnalytics.avg_inference_latency_ms,
      telemetrySource: 'BACKEND_LIVE',
    };
  }

  const paidOrders = ordersStore.filter((o) => o.status === 'paid');
  const directFansCount =
    68 +
    paidOrders.filter((o) => o.buyerProfileInternal === 'fan_directo').length;
  const indecisiveBuyersCount =
    32 + paidOrders.filter((o) => o.buyerProfileInternal === 'indeciso').length;
  const totalProfiled = Math.max(1, directFansCount + indecisiveBuyersCount);

  const directFansPct = Math.round((directFansCount / totalProfiled) * 100);
  const indecisiveBuyersPct = 100 - directFansPct;

  const sortedLatencies = [...localLatenciesMs].sort((a, b) => a - b);
  const avgLatencyMs =
    sortedLatencies.length > 0
      ? Number(
          (
            sortedLatencies.reduce((s, v) => s + v, 0) / sortedLatencies.length
          ).toFixed(1)
        )
      : 16.0;
  const p95Idx = Math.min(
    sortedLatencies.length - 1,
    Math.max(0, Math.ceil(sortedLatencies.length * 0.95) - 1)
  );
  const p95LatencyMs =
    sortedLatencies.length > 0 ? sortedLatencies[p95Idx] : 18;

  return {
    totalViews,
    evaluatedSessionsCount: localEvaluatedSessions,
    conversionRatePct,
    directFansCount,
    directFansPct,
    indecisiveBuyersCount,
    indecisiveBuyersPct,
    blockedBotsCount,
    protectedTicketsCount: protectedTicketsLocal,
    totalTicketsSold,
    activeUnusedTickets: totalTicketsSold,
    redeemedTickets: 0,
    attendanceRatePct: 0,
    avgLatencyMs,
    p95LatencyMs,
    isLiveBackend: false,
    telemetrySource: 'MOCK_FALLBACK',
  };
}

export function getAudienceAnalytics(): AudienceAnalyticsSummary {
  if (cachedLiveAnalytics) {
    return { ...cachedLiveAnalytics };
  }
  return buildLocalFallbackAnalytics();
}

/**
 * Conecta en tiempo real la pestaña "Analítica de Audiencia (VelozTix Pro)"
 * con GET /api/v1/analytics/merchant-insights (salidas reales anonimizadas de SQLite).
 * Si el backend está apagado, conmuta transparentemente al fallback dinámico en memoria.
 */
export async function fetchLiveAudienceAnalytics(): Promise<AudienceAnalyticsSummary> {
  try {
    const res = await fetch(`${BACKEND_BASE_URL}/analytics/merchant-insights`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });

    if (res.ok) {
      const data = await res.json();
      isBackendLive = true;

      const localViews = eventsStore.reduce((sum, e) => sum + e.viewsCount, 0);
      const liveSummary: AudienceAnalyticsSummary = {
        totalViews: Math.max(data.total_event_views || 0, localViews),
        evaluatedSessionsCount: data.total_sessions_evaluated ?? 0,
        conversionRatePct: data.conversion_rate_pct ?? 0,
        directFansCount: data.profile_distribution?.direct_fans_count ?? 0,
        directFansPct: data.profile_distribution?.direct_fans_pct ?? 0,
        indecisiveBuyersCount:
          data.profile_distribution?.indecisive_buyers_count ?? 0,
        indecisiveBuyersPct:
          data.profile_distribution?.indecisive_buyers_pct ?? 0,
        blockedBotsCount: data.anti_bot_protection?.rejected_bot_attempts ?? 0,
        protectedTicketsCount:
          data.anti_bot_protection?.protected_tickets_count ?? 0,
        totalTicketsSold: data.total_tickets_sold ?? 0,
        activeUnusedTickets: data.active_unused_tickets ?? 0,
        redeemedTickets: data.redeemed_tickets ?? 0,
        attendanceRatePct: data.attendance_rate_pct ?? 0,
        avgLatencyMs: data.ai_latency_ms?.avg_ms ?? 0,
        p95LatencyMs: data.ai_latency_ms?.p95_ms ?? 0,
        isLiveBackend: true,
      };

      cachedLiveAnalytics = liveSummary;
      return liveSummary;
    }
  } catch {
    isBackendLive = false;
  }

  cachedLiveAnalytics = null;
  return buildLocalFallbackAnalytics();
}
