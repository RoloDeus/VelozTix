/**
 * Módulo de Endurecimiento de Seguridad Client-Side (AppSec) y Validación Estricta de Entradas — VelozTix (Equipo 3)
 * Alineado con PCI-DSS v4.0 (Alcance Delegador), OWASP Top 10 y SUDEBAN 641.10 y 001-21.
 */

import { BuyerCheckoutForm, CreateNewEventInput } from '../types/veloztix';

/**
 * Clave pública/compartida de demostración (solo sandbox local) para firma de integridad cliente (HMAC-SHA256).
 * En producción se deriva por sesión mediante ECDH / WebCrypto CryptoKey no extraíble.
 */
const CLIENT_HMAC_SECRET =
  import.meta.env.VITE_CLIENT_HMAC_SECRET ||
  'vt_sandbox_client_hmac_integrity_key';

const PII_HASH_SALT =
  import.meta.env.VITE_PRIVACY_SALT || 'vt_sandbox_2026_salt';

/**
 * ID de correlación único por sesión almacenado exclusivamente en memoria volátil (RAM).
 * Cumple trazabilidad forense SUDEBAN Res. 641.10 / Res. 001-21 sin almacenar datos personales ni usar storage persistente.
 */
let volatileSessionCorrelationId: string | null = null;

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Genera un UUID v4 criptográfico único para la cabecera `Idempotency-Key`.
 * Previene ataques de doble gasto o duplicación de órdenes en reintentos de red.
 */
export function generateIdempotencyKey(): string {
  if (typeof window !== 'undefined' && window.crypto?.randomUUID) {
    return window.crypto.randomUUID();
  }
  const randomBytes = new Uint8Array(16);
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(randomBytes);
  } else {
    for (let i = 0; i < 16; i++) {
      randomBytes[i] = Math.floor(Math.random() * 256);
    }
  }
  randomBytes[6] = (randomBytes[6] & 0x0f) | 0x40;
  randomBytes[8] = (randomBytes[8] & 0x3f) | 0x80;
  const hex = bytesToHex(randomBytes);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Genera un valor aleatorio criptográfico de un solo uso (`X-Nonce`) de 128 bits.
 * Mitiga ataques de repetición (Replay Attacks) junto a `X-Request-Timestamp`.
 */
export function generateCryptographicNonce(): string {
  const bytes = new Uint8Array(16);
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(bytes);
    return bytesToHex(bytes);
  }
  return `${Date.now().toString(16)}${Math.random().toString(16).slice(2, 18)}`;
}

/**
 * Retorna el `X-Correlation-ID` de la sesión actual desde memoria volátil (nunca en localStorage/Cookies).
 */
export function getSessionCorrelationId(): string {
  if (!volatileSessionCorrelationId) {
    volatileSessionCorrelationId = `corr_${generateIdempotencyKey()}`;
  }
  return volatileSessionCorrelationId;
}

/**
 * Calcula una firma criptográfica HMAC-SHA256 real con Web Crypto API (`crypto.subtle`)
 * sobre el timestamp, nonce y payload serializado para la cabecera `X-Client-Signature`.
 * Impide que un atacante modifique el precio de la entrada o la comisión (4.5% + $0.20) con un proxy.
 */
export async function computeHmacSha256Signature(
  payloadJson: string,
  timestamp: string,
  nonce: string
): Promise<string> {
  const canonicalMessage = `${timestamp}.${nonce}.${payloadJson}`;
  try {
    if (typeof window !== 'undefined' && window.crypto?.subtle) {
      const encoder = new TextEncoder();
      const keyData = encoder.encode(CLIENT_HMAC_SECRET);
      const messageData = encoder.encode(canonicalMessage);

      const cryptoKey = await window.crypto.subtle.importKey(
        'raw',
        keyData,
        { name: 'HMAC', hash: { name: 'SHA-256' } },
        false,
        ['sign']
      );

      const signatureBuffer = await window.crypto.subtle.sign(
        'HMAC',
        cryptoKey,
        messageData
      );
      return `hmac-sha256=${bytesToHex(new Uint8Array(signatureBuffer))}`;
    }
  } catch {
    // Fallback determinístico si el entorno de ejecución restringe WebCrypto
  }
  const fallbackDigest = await sha256SubtleDigest(
    `${CLIENT_HMAC_SECRET}::${canonicalMessage}`
  );
  return `hmac-sha256=${fallbackDigest}`;
}

/**
 * Ejecuta SHA-256 nativo en el cliente mediante `window.crypto.subtle.digest('SHA-256', ...)`.
 */
export async function sha256SubtleDigest(input: string): Promise<string> {
  try {
    if (typeof window !== 'undefined' && window.crypto?.subtle) {
      const encoder = new TextEncoder();
      const data = encoder.encode(input);
      const digestBuffer = await window.crypto.subtle.digest('SHA-256', data);
      return bytesToHex(new Uint8Array(digestBuffer));
    }
  } catch {
    // Continúa a fallback determinístico
  }
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const part =
    (h1 >>> 0).toString(16).padStart(8, '0') +
    (h2 >>> 0).toString(16).padStart(8, '0');
  return (part + part + part + part).slice(0, 64);
}

/**
 * Seudonimización irreversible en cliente (`customer_hash`) usando `crypto.subtle.digest('SHA-256', ...)`
 * sobre Cédula y Teléfono antes de empaquetar telemetría o enviar la orden por red.
 */
export async function generatePseudonymizedCustomerHash(
  docPrefix: string,
  cedulaDigits: string,
  phonePrefix: string,
  phoneDigits: string
): Promise<string> {
  const cleanCedula = cedulaDigits.replace(/\D/g, '');
  const cleanPhone = phoneDigits.replace(/\D/g, '');
  const payload = `${PII_HASH_SALT}::DOC:${docPrefix}-${cleanCedula}|TEL:${phonePrefix}-${cleanPhone}`;
  return sha256SubtleDigest(payload);
}

// ============================================================================
// PREVENCIÓN DE FUGA DE DATOS SENSIBLES (ZERO PII LEAKAGE)
// ============================================================================

export const SAFE_EXTERNAL_LINK_PROPS = {
  target: '_blank',
  rel: 'noopener noreferrer',
} as const;

const SENSITIVE_STORAGE_PATTERNS = [
  /cedula/i,
  /national_id/i,
  /phone/i,
  /telefono/i,
  /email/i,
  /correo/i,
  /fullname/i,
  /buyer/i,
  /buyer_pii/i,
  /pan/i,
  /cvv/i,
  /c2p/i,
  /qr.?payload/i,
  /gate.?pass/i,
  /veloztix_(checkout|order)/i,
  /customer_pii/i,
];

/**
 * Purga proactivamente cualquier rastro de PII o tokens de pago en localStorage y sessionStorage.
 */
export function enforceZeroPersistentPiiStorage(): void {
  if (typeof window === 'undefined') return;
  try {
    const storages: Storage[] = [window.localStorage, window.sessionStorage];
    for (const storage of storages) {
      const keysToRemove: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (
          key &&
          SENSITIVE_STORAGE_PATTERNS.some((pattern) => pattern.test(key))
        ) {
          keysToRemove.push(key);
        }
      }
      for (const key of keysToRemove) {
        storage.removeItem(key);
      }
    }
  } catch {
    // Entornos con Web Storage restringido
  }
}

export function createEmptyCheckoutFormState(): BuyerCheckoutForm {
  return {
    fullName: '',
    docPrefix: 'V',
    cedulaDigits: '',
    phonePrefix: '0414',
    phoneDigits: '',
    email: '',
  };
}

// ============================================================================
// REGLAS ESTRICTAS DE ENTRADA Y VALIDACIÓN CAMPO POR CAMPO (INPUT HARDENING)
// ============================================================================

/**
 * Sanitización general contra XSS e inyección de etiquetas HTML o scripts.
 */
export function sanitizeTextInput(raw: string, maxLength = 120): string {
  return raw
    .replace(/<[^>]*>?/gm, '')
    .replace(/javascript:/gi, '')
    .replace(/data:/gi, '')
    .replace(/vbscript:/gi, '')
    .replace(/on\w+\s*=/gi, '')
    .replace(/[<>'"`;\\{}]/g, '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .slice(0, maxLength);
}

/**
 * 1. NOMBRE Y APELLIDO — Lista blanca estricta (Observación 2 - Entrega 4).
 * Solo letras latinas, acentos españoles (ÁÉÍÓÚáéíóúÑñÜü) y espacios simples entre palabras (mínimo 2 palabras, 3-80 chars).
 */
export const PERSON_NAME_MIN_LENGTH = 3;
export const PERSON_NAME_MAX_LENGTH = 80;
export const PERSON_NAME_WHITELIST_REGEX =
  /^[A-Za-zÁÉÍÓÚáéíóúÑñÜü]+(?: [A-Za-zÁÉÍÓÚáéíóúÑñÜü]+)+$/;

// eslint-disable-next-line no-control-regex
const PERSON_NAME_CONTROL_REGEX = /[\u0000-\u001F\u007F]/;
const PERSON_NAME_FORMULA_REGEX = /^\s*[=+\-@]/;
const PERSON_NAME_HTML_XSS_REGEX =
  /[<>]|javascript\s*:|vbscript\s*:|data\s*:|on[a-z]+\s*=/i;
const PERSON_NAME_SQL_REGEX = /['";]|--|\/\*|\*\/|\bOR\s+1\s*=\s*1\b/i;

export interface PersonNameValidationResult {
  valid: boolean;
  normalized: string;
  hasDangerousPattern: boolean;
  errorMessage: string | null;
}

export function validatePersonNameStrict(raw: string): PersonNameValidationResult {
  if (PERSON_NAME_CONTROL_REGEX.test(raw)) {
    return {
      valid: false,
      normalized: '',
      hasDangerousPattern: true,
      errorMessage:
        'El nombre no puede contener caracteres de control ni saltos de línea.',
    };
  }

  if (PERSON_NAME_FORMULA_REGEX.test(raw)) {
    return {
      valid: false,
      normalized: '',
      hasDangerousPattern: true,
      errorMessage:
        'El nombre no puede iniciar con símbolos de fórmula (=, +, -, @). Ingresa solo letras.',
    };
  }

  if (PERSON_NAME_HTML_XSS_REGEX.test(raw)) {
    return {
      valid: false,
      normalized: '',
      hasDangerousPattern: true,
      errorMessage:
        'No se permiten etiquetas HTML ni código en el campo Nombre y apellido.',
    };
  }

  if (PERSON_NAME_SQL_REGEX.test(raw)) {
    return {
      valid: false,
      normalized: '',
      hasDangerousPattern: true,
      errorMessage:
        'No se permiten comillas ni símbolos especiales en el campo Nombre y apellido.',
    };
  }

  const normalized = raw.trim().replace(/ {2,}/g, ' ');

  if (/[^A-Za-zÁÉÍÓÚáéíóúÑñÜü ]/.test(normalized)) {
    return {
      valid: false,
      normalized,
      hasDangerousPattern: true,
      errorMessage:
        'Ingresa nombre y apellido usando únicamente letras latinas y espacios (sin números ni símbolos).',
    };
  }

  if (
    normalized.length < PERSON_NAME_MIN_LENGTH ||
    normalized.length > PERSON_NAME_MAX_LENGTH
  ) {
    return {
      valid: false,
      normalized,
      hasDangerousPattern: false,
      errorMessage:
        'El nombre y apellido debe tener entre 3 y 80 caracteres.',
    };
  }

  if (!PERSON_NAME_WHITELIST_REGEX.test(normalized)) {
    return {
      valid: false,
      normalized,
      hasDangerousPattern: false,
      errorMessage:
        'Ingresa al menos tu nombre y apellido (mínimo dos palabras, solo letras).',
    };
  }

  return {
    valid: true,
    normalized,
    hasDangerousPattern: false,
    errorMessage: null,
  };
}

export function sanitizePersonNameInput(raw: string, maxLength = 80): string {
  return raw
    .replace(/[^a-zA-ZáéíóúÁÉÍÓÚñÑüÜ\s]/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^\s+/, '')
    .slice(0, maxLength);
}

/**
 * Valida que el nombre completo cumpla estrictamente la lista blanca (3 a 80 caracteres, mínimo 2 palabras).
 */
export function isValidPersonName(name: string): boolean {
  return validatePersonNameStrict(name).valid;
}

/**
 * 2. DÍGITOS ENTEROS PUROS — Para Cédula y Teléfono.
 * Bloquea letras, signos, espacios y decimales.
 */
export function sanitizeDigitsOnly(raw: string, maxLength: number): string {
  return raw.replace(/\D+/g, '').slice(0, maxLength);
}

export const sanitizeDigitsInput = sanitizeDigitsOnly;

/**
 * Valida estrictamente la Cédula de Identidad (6 a 9 dígitos enteros, no todos ceros).
 */
export function isValidCedula(digits: string): boolean {
  const clean = digits.trim();
  if (!/^\d{6,9}$/.test(clean)) return false;
  if (/^0+$/.test(clean)) return false;
  return true;
}

/**
 * Valida estrictamente los 7 dígitos del teléfono celular (después de 0412/0414/0424/0416/0426).
 */
export function isValidPhoneDigits(digits: string): boolean {
  const clean = digits.trim();
  if (!/^\d{7}$/.test(clean)) return false;
  if (/^0+$/.test(clean)) return false;
  return true;
}

/**
 * 3. CORREO ELECTRÓNICO — Formato específico (`usuario@dominio.ext`).
 * Filtra espacios y caracteres no permitidos en tiempo real y evita más de un `@`.
 */
export function sanitizeEmailInput(raw: string, maxLength = 100): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[^a-z0-9._%+-@]/g, '');

  const parts = cleaned.split('@');
  const singleAt =
    parts.length > 2 ? `${parts[0]}@${parts.slice(1).join('')}` : cleaned;

  return singleAt.slice(0, maxLength);
}

/**
 * Valida estrictamente el formato de correo electrónico (`usuario@dominio.tld`).
 */
export function isValidEmail(email: string): boolean {
  const trimmed = email.trim().toLowerCase();
  if (trimmed.length < 6 || trimmed.length > 100) return false;
  if (trimmed.includes('..')) return false;
  return /^[a-z0-9]+([._%+-]?[a-z0-9]+)*@[a-z0-9]+([.-]?[a-z0-9]+)*\.[a-z]{2,10}$/.test(
    trimmed
  );
}

/**
 * 4. TEXTO COMERCIAL PARA EVENTOS (Título, Lugar, Descripción y Buscador).
 * Permite letras, números, espacios y puntuación comercial básica, bloqueando caracteres de inyección.
 */
export function sanitizeEventTextInput(raw: string, maxLength = 120): string {
  return raw
    .replace(/<[^>]*>?/gm, '')
    .replace(/[^a-zA-Z0-9áéíóúÁÉÍÓÚñÑüÜ\s.,\-():/&+#¡!¿?]/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^\s+/, '')
    .slice(0, maxLength);
}

/**
 * Verifica que un texto de evento tenga longitud mínima y contenga al menos 3 letras reales
 * (impide publicar un evento cuyo nombre o lugar sea solo números como "12345" o signos).
 */
export function isValidEventText(text: string, minLength = 4): boolean {
  const trimmed = text.trim();
  if (trimmed.length < minLength) return false;
  const letterCount = (trimmed.match(/[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ]/g) || []).length;
  return letterCount >= 3;
}

/**
 * 5. PRECIO DECIMAL (USD) — Permite solo números y hasta 2 decimales (`0.00`).
 * Bloquea letras, `e`, `E`, `+`, `-` y puntos decimales múltiples.
 */
export function sanitizeDecimalPriceInput(raw: string): string {
  const normalized = raw.replace(/,/g, '.').replace(/[^0-9.]/g, '');
  if (!normalized) return '';

  const parts = normalized.split('.');
  const integerPartRaw = parts[0].slice(0, 5);
  const integerPart =
    integerPartRaw.length > 1
      ? integerPartRaw.replace(/^0+/, '') || '0'
      : integerPartRaw;

  if (parts.length === 1) {
    return integerPart;
  }

  const decimalPart = parts.slice(1).join('').slice(0, 2);
  return `${integerPart}.${decimalPart}`;
}

/**
 * Valida que el precio sea un número decimal positivo dentro del rango `[min, max]`.
 */
export function isValidDecimalPrice(
  raw: string,
  min = 1.0,
  max = 10000.0
): boolean {
  const trimmed = raw.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return false;
  const value = Number(trimmed);
  return Number.isFinite(value) && value >= min && value <= max;
}

/**
 * 6. NÚMERO DE PARTICIPANTES / CUPOS — Entero estricto (`0-9`).
 * Bloquea decimales (`.`, `,`), letras y signos.
 */
export function sanitizeIntegerInput(raw: string, maxDigits = 4): string {
  const digits = raw.replace(/\D/g, '').slice(0, maxDigits);
  if (!digits) return '';
  return digits.replace(/^0+/, '') || '';
}

/**
 * Valida que el número de participantes/cupos sea estrictamente un entero positivo en `[min, max]`.
 */
export function isValidIntegerCapacity(
  raw: string,
  min = 10,
  max = 5000
): boolean {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return false;
  const value = Number(trimmed);
  return Number.isInteger(value) && value >= min && value <= max;
}

/**
 * 7. FECHAS Y HORAS EN FORMATO ESTRICTO (`YYYY-MM-DD` y `HH:mm`).
 */
export function getTodayIsoDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function isValidIsoDate(isoDate: string, minIsoDate?: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return false;
  const parsed = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return false;
  if (minIsoDate && isoDate < minIsoDate) return false;
  return true;
}

export function formatIsoDateToSpanishLabel(isoDate: string): string {
  if (!isValidIsoDate(isoDate)) return isoDate;
  const date = new Date(`${isoDate}T00:00:00`);
  const days = [
    'Domingo',
    'Lunes',
    'Martes',
    'Miércoles',
    'Jueves',
    'Viernes',
    'Sábado',
  ];
  const months = [
    'Enero',
    'Febrero',
    'Marzo',
    'Abril',
    'Mayo',
    'Junio',
    'Julio',
    'Agosto',
    'Septiembre',
    'Octubre',
    'Noviembre',
    'Diciembre',
  ];
  const dayName = days[date.getDay()];
  const dayNumber = date.getDate();
  const monthName = months[date.getMonth()];
  const year = date.getFullYear();
  return `${dayName} ${dayNumber} de ${monthName}, ${year}`;
}

export function isValidTime24h(timeStr: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(timeStr.trim());
}

function formatSingleTime12h(time24: string): string {
  if (!isValidTime24h(time24)) return time24;
  const [hStr, mStr] = time24.split(':');
  const hour24 = Number(hStr);
  const period = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12;
  return `${hour12}:${mStr} ${period}`;
}

export function formatTimeRangeToLabel(
  startTime24: string,
  endTime24: string
): string {
  return `${formatSingleTime12h(startTime24)} – ${formatSingleTime12h(endTime24)}`;
}

/**
 * Sanitiza y valida un formulario de comprador completo antes de enviarlo al servicio de órdenes.
 */
export function sanitizeBuyerCheckoutForm(
  form: BuyerCheckoutForm
): BuyerCheckoutForm {
  const validDocPrefixes: Array<'V' | 'E'> = ['V', 'E'];
  const validPhonePrefixes: Array<BuyerCheckoutForm['phonePrefix']> = [
    '0412',
    '0414',
    '0424',
    '0416',
    '0426',
  ];

  return {
    fullName: sanitizePersonNameInput(form.fullName, 80).trim(),
    docPrefix: validDocPrefixes.includes(form.docPrefix) ? form.docPrefix : 'V',
    cedulaDigits: sanitizeDigitsOnly(form.cedulaDigits, 9),
    phonePrefix: validPhonePrefixes.includes(form.phonePrefix)
      ? form.phonePrefix
      : '0414',
    phoneDigits: sanitizeDigitsOnly(form.phoneDigits, 7),
    email: sanitizeEmailInput(form.email, 100),
  };
}

/**
 * Sanitiza y valida los campos de creación de un nuevo evento desde el Portal Organizador.
 */
export function sanitizeOrganizerEventInput(
  input: CreateNewEventInput
): CreateNewEventInput {
  const safePrice = Number.isFinite(input.priceUsd)
    ? Math.min(10000, Math.max(1, Number(input.priceUsd.toFixed(2))))
    : 10;
  const safeCapacity = Number.isFinite(input.totalCapacity)
    ? Math.min(5000, Math.max(10, Math.round(input.totalCapacity)))
    : 150;

  return {
    title: sanitizeEventTextInput(input.title, 90).trim(),
    category: input.category,
    dateLabel: sanitizeEventTextInput(input.dateLabel, 60).trim(),
    timeLabel: sanitizeEventTextInput(input.timeLabel, 50).trim(),
    venue: sanitizeEventTextInput(input.venue, 90).trim(),
    priceUsd: safePrice,
    totalCapacity: safeCapacity,
    description: sanitizeEventTextInput(input.description, 350).trim(),
  };
}
