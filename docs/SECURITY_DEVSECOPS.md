# VelozTix — Arquitectura DevSecOps, Hardening y Evidencias de Seguridad (Sesión 3)

**Equipo:** Equipo 3 — Cátedra de Desarrollo de Software Fintech (UCAB)  
**Integrantes:** Rolando Rodrigo Varela · Jesús Acosta · Leonel Rojas  
**Marco Regulatorio:** SUDEBAN Res. 641.10 / Res. 001-21 · PCI-DSS v4.0 (Alcance Delegador, cero captura de PAN)  
**Pasarela Simulada:** `[SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]`  
**Esquema de Doble TTL de Inventario:** Nivel 1 Pago/QR `300 segundos` (5 min) + Nivel 2 Soft-Lock por comprador `(event_id, customer_hash)` `1200 segundos` (20 min, límite estricto de 1 soft-lock activo por comprador/evento como mitigación anti-DoS y anti-acaparamiento)

---

## 1. Arquitectura del Pipeline CI/CD DevSecOps

El pipeline automatizado se encuentra definido en [`.github/workflows/devsecops.yml`](file:///c:/Users/User/OneDrive/Desktop/VelozTix/VelozTix/.github/workflows/devsecops.yml) y se dispara en eventos `push` y `pull_request` hacia `main`, así como manualmente mediante `workflow_dispatch`. Fija **Node.js 22** (requerido por el módulo nativo `node:sqlite`) y **Python 3.12**.

```mermaid
flowchart LR
    Trigger["Push / PR a main / workflow_dispatch"] --> Secret["1. secret-scanning (Gitleaks CLI)"]
    Trigger --> Build["2. build-and-test (Node 22 + Python 3.12)"]
    Trigger --> SAST["3. sast (Semgrep Scan)"]
    Trigger --> SCA["4. sca (Trivy + npm audit + pip-audit)"]
    Build --> DAST["5. dast (Suite HTTP Security + OWASP ZAP)"]
```

### Resumen de los 5 Jobs del Pipeline

| Job | Herramientas | Alcance | Criterio de Falla | Evidencia / Artifact |
| :--- | :--- | :--- | :--- | :--- |
| **`secret-scanning`** | Gitleaks CLI v8.21.2 (`.gitleaks.toml`) | Historial completo Git (`fetch-depth: 0`) | Cualquier secreto real detectado fuera de fixtures permitidos | `gitleaks-report.json` + `$GITHUB_STEP_SUMMARY` |
| **`build-and-test`** | `tsc --noEmit`, Vite, `tsx --test`, Python `unittest` | Compilación TS/Vite + 29 tests backend + 3 tests IA Python | Fallo de tipado, build o cualquier caso de prueba | Logs de tests + `$GITHUB_STEP_SUMMARY` |
| **`sast`** | Semgrep CLI (`semgrep scan`) | Reglas `p/owasp-top-ten`, `p/typescript`, `p/python`, `p/secrets` | Hallazgos de severidad `ERROR` (Críticos/Altos) | `semgrep-report.json` + `$GITHUB_STEP_SUMMARY` |
| **`sca`** | Trivy FS + `npm audit` + `pip-audit` | Lockfiles Node.js (`package-lock.json`) y `ai_service/requirements.txt` | CVEs `CRITICAL` sin parchear en dependencias de producción | `trivy-sca-report.json`, `npm-audit-*.json`, `pip-audit-report.json` |
| **`dast`** | Suite `test:security` (DAST-01..07) + OWASP ZAP Baseline | Servidor vivo en `0.0.0.0:8000` (modo sandbox) | Fallo de cualquier control en `test:security` o error de escaneo ZAP | `dast-reports/` (`zap-report.html`, `.md`, `.json`) |

---

## 2. Controles de Hardening Implementados

### 2.1. Backend Express (`backend/src/`)
* **Cabeceras Defensivas HTTP (`app.ts`):** Deshabilitación de `X-Powered-By` (`app.disable('x-powered-by')`) e inyección global de:
  * `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`
  * `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`
  * `X-Frame-Options: DENY`
  * `X-Content-Type-Options: nosniff`
  * `Referrer-Policy: no-referrer`
  * `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()`
  * `Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate`
* **CORS Acotado y Límites de Payload:** Lista blanca configurable vía `CORS_ORIGINS` (sin `*` abierto indiscriminadamente) y límite de cuerpo JSON de `100kb`.
* **Manejo Seguro de Errores (`error.middleware.ts`):** Intercepta JSON malformado (`400 INVALID_JSON`), payloads excesivos (`413 PAYLOAD_TOO_LARGE`) y errores internos (`500 INTERNAL_SERVER_ERROR`) sin exponer `err.stack` ni trazas internas de SQLite. Incluye manejador 404 JSON limpio.
* **Autenticación Estricta en Tiempo Constante (`auth.middleware.ts`):** Comparación con `crypto.timingSafeEqual` contra `API_KEY` y `BEARER_TOKEN`.
* **Validación Anti-XSS / Anti-SQLi (`orders.routes.ts`):** Rechazo explícito de marcado peligroso (`<`, `>`, `javascript:`, manejadores `on*=`) y validación estricta de formato para `:order_id`.
* **Microservicio IA FastAPI (`ai_service/app.py`):** CORS acotado por `CORS_ORIGINS` y middleware HTTP de cabeceras de seguridad (`X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Cache-Control`).

### 2.2. Higiene de Secretos y Gestión de Llaves (`.env.example`, `.gitignore`, `.gitleaks.toml`)
* Variables criptográficas documentadas explícitamente sin secretos reales en `.env.example` y `backend/.env.example`:
  * `PII_VAULT_MASTER_KEY` (AES-256-GCM para `BUYERS_PII_VAULT`)
  * `WEBHOOK_HMAC_SECRET` (Firma HMAC-SHA256 para `[SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]`)
  * `JWT_TICKET_SECRET` (Firma HS256 de boletos QR sin PII)
  * `PII_HASH_SALT` (Seudonimización irreversible `customer_hash`)
* En `NODE_ENV=production`, `backend/src/config/env.ts` exige todas las variables definidas en entorno; los fallbacks de sandbox aplican únicamente fuera de producción.
* `.gitignore` excluye `.env`, `.env.*` (excepto `.env.example`), bases SQLite temporales (`*.sqlite*`, `backend/data/`), reportes de escaneo (`dast-reports/`, `*-report.json`) y cachés.
* `.gitleaks.toml` extiende las reglas por defecto permitiendo exclusivamente fixtures sintéticos de prueba en `backend/tests/`, `backend/scripts/kpi_benchmark.ts`, plantillas `.env.example`, `openapi.yaml` y artefactos del dataset sintético.

### 2.3. Frontera de Integración Real con InstaWeb de InstaPago
* **Contrato Comercial REST/JSON:** `InstaWebAdapterService` (`backend/src/services/instaweb-adapter.service.ts`) desacopla la capa de negocio (`OrderService`, `WebhookService`, `ReconciliationService`) de los simuladores internos (`Iso8583SwitchSimulator`, `ExternalSettlementMockService`).
* **Esquema Productivo Proyectado:** Uso del producto comercial **InstaWeb de InstaPago** (módulo **Validador de Pago M** para validar pagos móviles interbancarios y eventual **Botón de Pago delegador**), invocando exclusivamente los métodos oficiales provistos por el proveedor al comercio afiliado, sin exponer ni depender de métodos privados internos.
* **Cifrado en Tránsito e Integridad:** Toda conexión desde la frontera comercial de VelozTix hacia InstaWeb (y sus webhooks de retorno) cursa sobre **HTTPS con TLS 1.2/1.3**, suites de cifrado autenticado (**`ECDHE` + `AES-256-GCM`**), cabecera **HSTS** (`Strict-Transport-Security: max-age=63072000; includeSubDomains; preload`) y firmas criptográficas **`HMAC-SHA256`** verificadas en tiempo constante (`crypto.timingSafeEqual`).

---

## 3. Comandos Locales para Ejecutar Cada Control

Desde la raíz del repositorio (`VelozTix/`):

```bash
# 1. Compilación estricta (Type-check + Build Frontend y Backend)
npm run backend:build
npm run build

# 2. Suite de Pruebas Funcionales y Certificación (29 tests: backend.spec.ts + certification.test.ts)
npm run test:backend

# 3. Suite DAST de Seguridad HTTP Automatizada (7 controles DAST-01 a DAST-07)
npm run test:security

# 4. Validación del Motor IA Python (Dataset 2,500 muestras + Random Forest + Isolation Forest)
python -m py_compile ai_service/generate_dataset.py ai_service/train_baseline.py ai_service/app.py ai_service/test_ai_service.py
python ai_service/test_ai_service.py

# 5. SCA — Auditoría de Dependencias Node.js y Python
npm audit --omit=dev
npm --prefix backend audit
# (Con pip-audit instalado): pip-audit -r ai_service/requirements.txt

# 6. Secret Scanning — Gitleaks CLI (si está instalado o vía Docker)
gitleaks detect --source . --config .gitleaks.toml --verbose --redact

# 7. SAST — Semgrep CLI (si está instalado)
semgrep scan --config p/owasp-top-ten --config p/typescript --config p/python --config p/secrets --exclude node_modules --exclude dist --exclude .git .

# 8. DAST — OWASP ZAP Baseline Scan contra servidor local en puerto 8000
docker run --rm --network host -v "${PWD}/dast-reports:/zap/wrk/:rw" ghcr.io/zaproxy/zaproxy:stable zap-baseline.py -t http://127.0.0.1:8000 -r zap-report.html -w zap-report.md -J zap-report.json
```

---

## 4. Registro de Hallazgos y Remediaciones Aplicadas (Evidencia Sesión 3)

| ID | Severidad | Hallazgo Detectado en Auditoría | Remediación Implementada | Estado |
| :--- | :---: | :--- | :--- | :---: |
| **F-01** | **CRÍTICA** | Bypass de autenticación en `auth.middleware.ts`: aceptaba cualquier `Bearer` o `X-VelozTix-API-Key` con `length > 10` sin validar coincidencia con la clave esperada. | Eliminado `length > 10`; implementada comparación en tiempo constante mediante `crypto.timingSafeEqual`. | **Remediado** |
| **F-02** | **CRÍTICA (SCA)** | `backend/package.json` incluía la dependencia no utilizada `vitest@2.1.8`, arrastrando **6 vulnerabilidades** (`2 CRITICAL` en `tinypool`, `1 HIGH`, `3 MODERATE`). | Eliminado `vitest` y `backend/vitest.config.ts`; regenerado `backend/package-lock.json`. `npm --prefix backend audit` bajó a **0 vulnerabilidades**. | **Remediado** |
| **F-03** | **ALTA** | `error.middleware.ts` exponía `err.stack` en `details` cuando `NODE_ENV === 'development'`, y `express.json()` emitía respuestas HTML/stack ante JSON malformado. | Eliminado todo retorno de `err.stack`; manejo explícito de `SyntaxError`/`entity.parse.failed` (`400 INVALID_JSON`), `413` y `500` genérico sin detalles internos. | **Remediado** |
| **F-04** | **MEDIA** | Ausencia de cabeceras defensivas en Express (`X-Powered-By` activo, sin `CSP`, `HSTS`, `X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Cache-Control`) y CORS abierto (`cors()`). | Desactivado `x-powered-by`, aplicadas todas las cabeceras HTTP defensivas, CORS restringido por `CORS_ORIGINS` y manejador JSON 404 limpio. | **Remediado** |
| **F-05** | **MEDIA** | En `ai_service/app.py`, `CORSMiddleware` tenía el typo `allow_Methods=["*"]` y `allow_origins=["*"]` sin cabeceras de seguridad. | Corregido a `allow_methods=["GET", "POST", "OPTIONS"]`, orígenes acotados vía `CORS_ORIGINS` y middleware de cabeceras defensivas en FastAPI. | **Remediado** |
| **F-06** | **BAJA / HIGIENE** | `test_webhook.js` contenía un fallback hardcodeado y hacía `console.log` del secreto; referencias normativas desactualizadas (`Equipo A`, `SUDEBAN 12441/12221`, pasarela sin etiqueta sandbox). | Redactado secreto en logs de `test_webhook.js`, unificadas variables en `.env.example`, actualizado todo el repo a **Equipo 3**, **SUDEBAN Res. 641.10 / Res. 001-21** y **`[SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]`**. | **Remediado** |
| **F-07** | **INFORMATIVA (Residual Dev-Only)** | `npm audit` en raíz reporta `esbuild <=0.24.2` / `vite <=6.4.3` (1 moderada, 1 alta, **solo en servidor de desarrollo Vite**; **0 vulnerabilidades en producción** con `--omit=dev`). | Riesgo aceptado en entorno académico para evitar ruptura de compatibilidad con React 18 / Tailwind 3 (`vite@8`). Mitigado vinculando el dev server únicamente en localhost y `build.sourcemap: false`. | **Documentado / Aceptado** |
| **F-08** | **ALTA (SAST + Secret Scan)** | Semgrep (`gcm-no-tag-length`) detectó que `crypto.createDecipheriv('aes-256-gcm', ...)` en `privacy-crypto.service.ts` no fijaba explícitamente `authTagLength: 16`; Gitleaks reportó 4 fixtures históricos en el historial Git. | Añadido `{ authTagLength: 16 }` y validación estricta `tag.length !== 16` en `encryptGcm`/`decryptGcm` (`privacy-crypto.service.ts`); acotados los 4 fingerprints históricos ya remediados en HEAD mediante `.gitleaksignore` y sustituidas las llaves dummy de CI por ceros de baja entropía. | **Remediado** |
