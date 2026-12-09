/**
 * Validador estricto por lista blanca para el campo `full_name` (Observación 2 - Entrega 4).
 * Alineado con OWASP Input Validation, SUDEBAN Res. 641.10 / Res. 001-21 y PCI-DSS v4.0 (alcance delegador).
 *
 * Rechaza explícitamente (sin sanitizar silenciosamente) cualquier payload con:
 * - Caracteres de control ASCII (\x00-\x1F, \x7F), saltos de línea o tabuladores
 * - Prefijos de Formula / CSV Injection (=, +, -, @)
 * - Etiquetas HTML / vectores XSS (<, >, javascript:, vbscript:, on*=)
 * - Metacaracteres SQL (', ", ;, --, /*, * /, OR 1=1)
 * - Dígitos, símbolos fuera de la lista blanca, longitud fuera de [3, 80] o menos de 2 palabras
 */

export const FULL_NAME_MIN_LENGTH = 3;
export const FULL_NAME_MAX_LENGTH = 80;

export const FULL_NAME_WHITELIST_REGEX =
  /^[A-Za-zÁÉÍÓÚáéíóúÑñÜü]+(?: [A-Za-zÁÉÍÓÚáéíóúÑñÜü]+)+$/;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_REGEX = /[\x00-\x1F\x7F]/;
const FORMULA_INJECTION_PREFIX_REGEX = /^\s*[=+\-@]/;
const HTML_XSS_REGEX = /[<>]|javascript\s*:|vbscript\s*:|data\s*:|on[a-z]+\s*=/i;
const SQL_METACHARS_REGEX = /['";]|--|\/\*|\*\/|\bOR\s+1\s*=\s*1\b/i;

export type FullNameValidationResult =
  | {
      valid: true;
      normalized: string;
    }
  | {
      valid: false;
      errorCode: 'INVALID_FULL_NAME';
      message: string;
      reason:
        | 'NOT_STRING'
        | 'CONTROL_CHARS'
        | 'FORMULA_INJECTION'
        | 'HTML_XSS'
        | 'SQL_INJECTION'
        | 'INVALID_LENGTH'
        | 'WHITELIST_MISMATCH';
    };

export function validateFullName(raw: unknown): FullNameValidationResult {
  if (typeof raw !== 'string') {
    return {
      valid: false,
      errorCode: 'INVALID_FULL_NAME',
      reason: 'NOT_STRING',
      message:
        'El nombre y apellido debe ser una cadena de texto válida (mínimo dos palabras, solo letras latinas).',
    };
  }

  // 1. Rechazar caracteres de control ASCII (\x00-\x1F, \x7F), \r, \n, \t ANTES de normalizar
  if (CONTROL_CHARS_REGEX.test(raw)) {
    return {
      valid: false,
      errorCode: 'INVALID_FULL_NAME',
      reason: 'CONTROL_CHARS',
      message:
        'El nombre y apellido contiene caracteres de control o saltos de línea no permitidos.',
    };
  }

  // 2. Rechazar prefijos de Formula / CSV Injection (=, +, -, @)
  if (FORMULA_INJECTION_PREFIX_REGEX.test(raw)) {
    return {
      valid: false,
      errorCode: 'INVALID_FULL_NAME',
      reason: 'FORMULA_INJECTION',
      message:
        'El nombre y apellido no puede iniciar con caracteres de fórmula (=, +, -, @).',
    };
  }

  // 3. Rechazar etiquetas HTML o vectores XSS
  if (HTML_XSS_REGEX.test(raw)) {
    return {
      valid: false,
      errorCode: 'INVALID_FULL_NAME',
      reason: 'HTML_XSS',
      message:
        'El nombre y apellido contiene etiquetas o patrones HTML/script no permitidos.',
    };
  }

  // 4. Rechazar metacaracteres SQL
  if (SQL_METACHARS_REGEX.test(raw)) {
    return {
      valid: false,
      errorCode: 'INVALID_FULL_NAME',
      reason: 'SQL_INJECTION',
      message:
        'El nombre y apellido contiene caracteres reservados no permitidos.',
    };
  }

  // 5. Normalizar espacios internos duplicados y recortar extremos (solo tras validar ausencia de payloads)
  const normalized = raw.trim().replace(/ {2,}/g, ' ');

  if (
    normalized.length < FULL_NAME_MIN_LENGTH ||
    normalized.length > FULL_NAME_MAX_LENGTH
  ) {
    return {
      valid: false,
      errorCode: 'INVALID_FULL_NAME',
      reason: 'INVALID_LENGTH',
      message: `El nombre y apellido debe tener entre ${FULL_NAME_MIN_LENGTH} y ${FULL_NAME_MAX_LENGTH} caracteres.`,
    };
  }

  // 6. Lista blanca estricta: únicamente letras latinas, acentos españoles y espacios simples (mínimo 2 palabras)
  if (!FULL_NAME_WHITELIST_REGEX.test(normalized)) {
    return {
      valid: false,
      errorCode: 'INVALID_FULL_NAME',
      reason: 'WHITELIST_MISMATCH',
      message:
        'Ingresa tu nombre y apellido (mínimo dos palabras) usando únicamente letras latinas y espacios simples.',
    };
  }

  return {
    valid: true,
    normalized,
  };
}
