# VelozTix — Evidencia de Endurecimiento de Seguridad AppSec (Front-End y Backend)

**Proyecto:** VelozTix — Equipo 3 (Mediador Comercial de Boletería, Simulador Propio InstaPago y Motor de Telemetría IA)  
**Marcos de Referencia:** PCI-DSS v4.0 (Alcance Delegador), OWASP Top 10 / OWASP API Security Top 10 y Normativas SUDEBAN 641.10 y 001-21  
**Equipo Responsable:** Equipo 3 (UCAB — Desarrollo de Software Fintech)  
**Entrega:** Sesión 3 — Saneamiento Previo, Blindaje AppSec / DevSecOps y Validación E2E  

---

## 1. Cabeceras de Seguridad HTTP (`vite.config.ts`, `index.html`, `vercel.json`, `public/_headers`)

Se configuraron las siguientes cabeceras de respuesta HTTP tanto en desarrollo/previsualización (`server.headers` y `preview.headers` en `vite.config.ts`) como en producción (`vercel.json` y `public/_headers`) y etiquetas `<meta>` equivalentes en `index.html`:

| Cabecera HTTP | Valor Configurado | Mitigación de Seguridad |
| :--- | :--- | :--- |
| `Content-Security-Policy` | `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'; upgrade-insecure-requests` | Bloquea ejecución de scripts externos no autorizados, inyección XSS, ataques Magecart / Formjacking y embebido en iframes. |
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains; preload` | Fuerza transporte cifrado estricto bajo HTTPS / TLS 1.3 durante 2 años. |
| `X-Frame-Options` | `DENY` | Impide ataques de *Clickjacking* sobre la vista del QR dinámico de Pago Móvil. |
| `X-Content-Type-Options` | `nosniff` | Impide ataques de *MIME-sniffing* sobre respuestas del servidor. |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | Evita que URLs de órdenes o tokens de sesión se filtren en la cabecera `Referer` hacia dominios terceros. |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=()` | Deshabilita APIs del navegador innecesarias en el flujo de compra. |
| `Cache-Control` | `no-store, no-cache, must-revalidate, proxy-revalidate` | Impide el almacenamiento de datos de órdenes o boletos QR en cachés de navegadores o proxies compartidos. |

---

## 2. Interceptor de Headers Seguros en el Cliente API (`src/services/apiClient.ts`)

Toda petición transaccional saliente (`/api/v1/orders/authorize`, `/api/v1/sandbox/trigger-webhook`, `/api/v1/settlements/reconcile`) inyecta automáticamente las siguientes cabeceras verificables en la pestaña **Network** de las herramientas de desarrollo:

- **`Idempotency-Key`**: UUID v4 criptográfico único generado por intento mediante `crypto.randomUUID()` (`generateIdempotencyKey` en `src/utils/security.ts`) para impedir ataques de doble gasto o duplicación por reintentos de red.
- **`X-Request-Timestamp`**: Marca de tiempo exacta en milisegundos (`Date.now()`) para validación de ventana temporal.
- **`X-Nonce`**: Token aleatorio criptográfico de 128 bits de un solo uso (`crypto.getRandomValues`) para bloquear ataques de repetición (*Replay Attacks*).
- **`X-Client-Signature`**: Firma criptográfica `HMAC-SHA256` calculada mediante **Web Crypto API** (`window.crypto.subtle.sign`) sobre `${timestamp}.${nonce}.${payloadJson}`. Garantiza la integridad del paquete para que un atacante no pueda alterar el precio de la entrada ni la comisión mixta (`4.5% + $0.20` por entrada) utilizando un proxy interceptor.
- **`X-Correlation-ID`**: Identificador único de traza por sesión en memoria volátil (`corr_<uuid>`) para auditoría forense conforme a **SUDEBAN 641.10 y 001-21**, sin incluir ningún dato personal (PII) en las cabeceras.

---

## 3. Prevención de Fuga de Datos Sensibles (`src/utils/security.ts` y `src/utils/privacyCrypto.ts`)

- **Cero Almacenamiento Persistente de PII (Zero Persistent Storage):** La función `enforceZeroPersistentPiiStorage()` garantiza que nunca se almacenen números de cédula, teléfonos, correos ni tokens de QR en `localStorage`, `sessionStorage`, `IndexedDB` ni `Cookies`.
- **Memoria Volátil Efímera:** Los datos del formulario de compra residen únicamente en estado volátil de React con `autoComplete="off"` y se limpian de inmediato (`createEmptyCheckoutFormState()`) apenas se reserva la orden, se cancela o se desmonta la vista.
- **Seudonimización en Cliente con Web Crypto API:** Antes de empaquetar la telemetría o despachar la solicitud de orden, `generatePseudonymizedCustomerHash()` aplica `window.crypto.subtle.digest('SHA-256', ...)` con sal sobre la cédula y el teléfono para producir el `customer_hash` irreversible.
- **Desactivación de Source Maps y Limpieza de Consola:** Se configuró `build: { sourcemap: false }` en `vite.config.ts` para impedir la reconstrucción del código fuente en producción desde las DevTools, y se eliminó cualquier `console.log`/`console.info` de datos sensibles.

---

## 4. Sanitización Estricta de Entradas y Anti-Tabnabbing (`src/utils/security.ts`)

- **Sanitización Activa contra XSS / Inyección:** Las funciones `sanitizePersonNameInput`, `sanitizeDigitsOnly`, `sanitizeEmailInput`, `sanitizeDecimalPriceInput`, `sanitizeIntegerInput`, `sanitizeBuyerCheckoutForm` y `sanitizeOrganizerEventInput` restringen estrictamente el formato por campo y eliminan en tiempo real etiquetas HTML, vectores `<script>`, esquemas `javascript:`/`data:`, manejadores de eventos inline (`onerror=`, `onload=`), comillas de escape y caracteres de control.
- **Protección Anti-Tabnabbing:** Todos los enlaces externos utilizan `SAFE_EXTERNAL_LINK_PROPS` (`target="_blank" rel="noopener noreferrer"`).

---

## 5. Refuerzos AppSec / DevSecOps en el Backend Express (OWASP API Top 10 & DAST)

Para alinear el servidor API (`backend/src/app.ts`) con la **Matriz STRIDE**, **OWASP API Security Top 10** y el escaneo **DAST (OWASP ZAP)** bajo **SUDEBAN 641.10 y 001-21** y **PCI-DSS v4.0**:

- **Cabeceras HTTP de Seguridad (`backend/src/middlewares/security-headers.middleware.ts`, OWASP API8):**
  - Se desactivó `X-Powered-By` (`app.disable('x-powered-by')`) para no filtrar la versión de Express.
  - Todas las respuestas emiten `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`, `Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate` y `X-Correlation-ID`.
- **Rate Limiting por IP en Endpoints Sensibles (`backend/src/middlewares/rate-limit.middleware.ts`, OWASP API4):**
  - Protección en memoria por IP sobre `POST /api/v1/orders/authorize` (`30 req/min`) y `POST /api/v1/webhooks/pago-movil` (`60 req/min`), respondiendo **`HTTP 429 Too Many Requests`** al superar el umbral.
  - Configurable mediante variables de entorno (`DISABLE_RATE_LIMIT`, `RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_ORDERS_MAX`, `RATE_LIMIT_WEBHOOKS_MAX`) y desactivado automáticamente cuando `NODE_ENV=test` o `DISABLE_RATE_LIMIT=true` para no interferir con el benchmark de 200 TXS.
- **Manejo Global de Errores sin Stack Traces (`backend/src/middlewares/error.middleware.ts`, OWASP API8):**
  - Toda excepción no controlada devuelve exclusivamente `{ error: "INTERNAL_ERROR", error_code: "INTERNAL_SERVER_ERROR", message: "No se pudo procesar la solicitud", correlation_id }`, sin filtrar nunca rutas internas, consultas SQL ni stack traces al cliente.
