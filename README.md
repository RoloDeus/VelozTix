# VelozTix — Boletería Comercial con Pago Móvil Instantáneo y QR Digital

**Cátedra:** Desarrollo de Software Fintech (Universidad Católica Andrés Bello - UCAB)  
**Proyecto:** Plataforma de Boletería y Mediador Comercial con Conciliación ISO 8583, Simulador Propio de InstaPago y Bóveda PII<br>
**Equipo 3:** Rolando Rodrigo Varela · Jesús Acosta · Leonel Rojas<br>
**Marco Normativo:** SUDEBAN 641.10 y 001-21 · PCI-DSS v4.0 (Alcance Delegador)

---

## 1. Descripción General del Sistema

**VelozTix** es una plataforma integral de boletería digital orientada a micro-eventos, festivales independientes y eventos universitarios de alta demanda en redes sociales. 

El ecosistema está integrado por:
1. **Front-End Interactivo en Modo Oscuro (Vite + React + TypeScript):** Inspirado en experiencias como Dice.fm y Eventbrite, incluye exploración de cartelera, checkout rápido con recolección silenciosa de telemetría conductual anti-bot, generación de QR dinámico para Pago Móvil y emisión de boletos con pases de acceso QR verificables.
2. **Backend Merchant & Ticketing Mediator API (Node.js + Express + TypeScript):** Implementación estricta del contrato **OpenAPI 3.0** (`openapi.yaml`), emulador de mensajería financiera **ISO 8583**, almacenamiento transaccional en **SQLite** nativo (`node:sqlite`), simulador de **Redis en memoria** para reservas atómicas con TTL y control de idempotencia (< 15 ms), y **Bóveda Criptográfica PII** con `AES-256-GCM` y `customer_hash` con sal irreversible.
3. **Cliente Front-End Híbrido con Modo Resiliente:** Se conecta de forma fluida a `http://localhost:8000/api/v1` cuando el servidor está encendido, y conmuta automáticamente a un mock en memoria si el backend se encuentra fuera de línea, garantizando que la navegación visual nunca se interrumpa.

### Modelo de Ingresos Comercial
- **Comisión Mixta por Entrada:** Tarifa de servicio VelozTix de **`4.5% + $0.20 USD` por cada entrada vendida** (`(subtotal * 4.5%) + ($0.20 * cantidad)`).
- **Suscripción Organizadora SaaS (`VelozTix Pro`):** Plan recurrente para productores y organizadores que habilita analítica avanzada de audiencia, métricas de conversión y resguardo antibots en preventas.

---

## 2. Estructura de Vistas y Flujos (Front-End)

### 1. Explorar Eventos (Vista Comprador)
- **Cartelera y Detalle del Evento (`src/views/CatalogView.tsx`):** Catálogo filtrable de eventos con póster, fecha, lugar, precio en USD/Bs, cupos disponibles en tiempo real y resumen transparente con **Tarifa de servicio VelozTix: `4.5% + $0.20` por entrada**.
- **Paso 1 — Datos del Asistente (`src/views/BuyerCheckoutView.tsx`):** Formulario comercial limpio (Nombre, Cédula, Teléfono, Correo) con protección y enmascaramiento automático de datos personales (`V-**.*45.892`), desglose de tarifa mixta (`4.5% + $0.20` por entrada) y selección de **Pago Móvil Instantáneo (QR Dinámico)**.
- **Paso 2 — Pantalla de Pago con QR Dinámico (`src/views/PaymentQRView.tsx`):** Reserva temporal estandarizada a **`05:00` minutos (`300` segundos)** con etiqueta obligatoria **`[SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]`**, código QR dinámico central, **botón de copiado rápido en un clic** de todos los datos de Pago Móvil (Banco, Teléfono, RIF y Monto exacto en Bs. con feedback `"¡Copiado!"`), confirmación de cobro vía adaptador REST/JSON simulado **InstaWeb de InstaPago** y **reintento ágil al expirar** (*"Generar nueva orden ahora"*, conservando el evento y la cantidad seleccionada tras liberar el cupo en estado `REVERSED` sin persistir PII en `localStorage`).
- **Paso 3 — Boleto Digital Emitido (`src/views/TicketSuccessView.tsx`):** Ticket digital moderno con bordes troquelados, datos protegidos del titular, **QR de Acceso en Puerta** y descarga real de la entrada en formato `.png`.

### 2. Portal Organizador (`src/views/OrganizerPortalView.tsx`)
Incluye 4 pestañas comerciales sincronizadas en vivo con las compras realizadas:
1. **Mis Eventos:** Tarjetas de ocupación (vendidas vs. disponibles), enlace y modal de QR para Historias de Instagram, y modal **Crear Nuevo Evento**.
2. **Gestión de Compras y Órdenes:** Tabla en vivo con estado comercial (*Pagada*, *Pendiente de pago*, *Anulada / Reversada*), verificación manual de entrada en puerta y gestión rápida de estado.
3. **Cierre y Conciliación de Pagos:** Resumen financiero comercial (Total Recaudado en Pago Móvil, **Comisión VelozTix (`4.5% + $0.20/ticket`)** y **Monto Neto a Liquidar al Organizador**) + botón **Ejecutar Cuadre de Pagos**.
4. **Analítica de Audiencia (Suscripción SaaS `VelozTix Pro`):** Panel comercial para organizadores suscritos con visitas al evento, tasa de conversión, perfiles de compradores (*Fans directos* vs. *Indecisos*) e intentos de reventa/bots bloqueados automáticamente.

### 3. Telemetría Silenciosa en Segundo Plano
- El hook `src/hooks/useBehavioralTelemetry.ts` instrumenta el DOM silenciosamente (`dwell_time_ms`, `scroll_depth_pct`, `keystroke_dynamics`, `tab_switch_count` y eventos de puntero) sin mostrar paneles técnicos al usuario, registrando el resumen de forma discreta en la consola del navegador al generar una orden.

---

## 3. Arquitectura del Backend Merchant y Base de Datos

El backend adopta un diseño limpio, modular e impulsado por inyección de dependencias (`AppContainer`):

```
                   ┌──────────────────────────────────────────────┐
                   │               CLIENTE FRONTEND               │
                   │      (Vite + React + Telemetría DOM)         │
                   └──────────────────────┬───────────────────────┘
                                          │ HTTP / REST (OpenAPI 3.0)
                                          ▼
                   ┌──────────────────────────────────────────────┐
                   │             EXPRESS API GATEWAY              │
                   │  - CORS + rawBody Buffer (Firma HMAC)        │
                   │  - Middlewares: Idempotencia & API Key       │
                   └──────────────────────┬───────────────────────┘
                                          │
            ┌─────────────────────────────┼─────────────────────────────┐
            ▼                             ▼                             ▼
  ┌───────────────────┐         ┌───────────────────┐         ┌───────────────────┐
  │   OrderService    │         │  WebhookService   │         │ Reconciliation    │
  │ - Anti-Tampering  │         │ - HMAC-SHA256     │         │ - Caso A: Match   │
  │ - AI Telemetría   │         │ - ISO 8583 MTI    │         │ - Caso B: Auto-rep│
  │ - ISO 0100 / 0110 │         │ - Emisión Boletos │         │ - Caso C: Revoke  │
  └─────────┬─────────┘         └─────────┬─────────┘         └─────────┬─────────┘
            │                             │                             │
            └─────────────────────────────┼─────────────────────────────┘
                                          │
                                          ▼
                     ┌─────────────────────────────────────────┐
                     │          SERVICIOS TRANSVERSALES        │
                     │  - InMemoryRedisService (Stock/TTL/Idemp│
                     │  - PrivacyCryptoService (AES-256-GCM)   │
                     │  - InstaWebAdapterService (REST/JSON)   │
                     │    └─ Encapsula Iso8583Switch & Reportes│
                     └────────────────────┬────────────────────┘
                                          │
                                          ▼
                     ┌─────────────────────────────────────────┐
                     │        BASE DE DATOS RELACIONAL         │
                     │        SQLite (node:sqlite WAL)         │
                     │  - EVENTS          - MERCHANTS          │
                     │  - ORDERS          - TICKETS            │
                     │  - AUDIT_LEDGER    - BUYERS_PII_VAULT   │
                     └─────────────────────────────────────────┘
```

### Modelo de Datos Relacional (SQLite)
* **`EVENTS`:** Catálogo de eventos, aforo total, inventario disponible/vendido/reservado y precios oficiales en USD y Bs.
* **`MERCHANTS`:** Comercios organizadores asociados, credenciales bancarias para Pago Móvil (banco, RIF enmascarado, teléfono enmascarado) y comisiones pactadas (4.5%).
* **`ORDERS`:** Maestro de órdenes comerciales con trazabilidad ISO 8583 (DE11 STAN, DE37 RRN, DE38 Auth Code), estado transaccional (`AUTHORIZED`, `SETTLED`, `RECONCILED`, `REVERSED`, `REFUND_PENDING`) y referencia de pago bancario.
* **`TICKETS`:** Boletos emitidos individualmente con UUID único, nonce aleatorio y token QR JWT firmado sin datos personales.
* **`AUDIT_LEDGER`:** Libro contable inmutable para cumplimiento normativo (**SUDEBAN Res. 641.10 / Res. 001-21**, junto con **PCI-DSS v4.0** en alcance delegador), registrando cada transición (`AUTHORIZED`, `CAPTURED`, `REVERSED`, `RECONCILED`, `REVOKED`, `ANOMALY`).
* **`BUYERS_PII_VAULT`:** Bóveda aislada que almacena la cédula, teléfono y correo electrónico cifrados con `AES-256-GCM` bajo clave maestra criptográfica, indexada exclusivamente por `customer_hash`.

### Simulador de Redis en Memoria (`InMemoryRedisService`)
* **Bloqueo Atómico de Inventario:** Reserva atómica de cupos por evento (`reserveStock`) evitando sobreventas concurrentes (*race conditions*).
* **Esquema de Doble TTL (Two-Tier Reservation Hold):**
  * **Nivel 1 — Payment TTL (`PAYMENT_TTL_SECONDS = 300` / 5 min):** tiempo límite para completar el Pago Móvil y vigencia del QR dinámico; al vencer, la orden pasa a `REVERSED` (`MTI 0400`) en SQLite/ledger.
  * **Nivel 2 — Soft-Lock de Inventario (`INVENTORY_HOLD_TTL_SECONDS = 1200` / 20 min):** retención por `(event_id, customer_hash)` (máximo **1 soft-lock activo por comprador y evento** como mitigación anti-acaparamiento/DoS) para permitir regenerar la orden ante caídas de red o túnel sin perder entradas frente a terceros. Al vencer los 20 min sin pago, el cupo retorna automáticamente al pool público.
* **Caché de Idempotencia (24 Horas):** Almacena el hash SHA-256 del cuerpo y la respuesta HTTP para devolver el resultado original en < 15 ms ante reintentos de red.

### Adaptador REST/JSON InstaWeb de InstaPago (`[SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]`)
* **Frontera Comercial Encapsulada (`InstaWebAdapterService`):** `OrderService`, `WebhookService` y `ReconciliationService` se comunican únicamente con la interfaz REST/JSON `InstaWebAdapterService` (`backend/src/services/instaweb-adapter.service.ts`), que expone `registerMobilePaymentIntent(...)`, `validateWebhookNotification(...)` y `fetchSettlementReport(...)`. Los simuladores de mensajería interbancaria (`Iso8583SwitchSimulator`) y liquidación (`ExternalSettlementMockService`) quedan **estrictamente encapsulados dentro** del adaptador, emulando el ruteo interno de InstaPago detrás de su API HTTPS/JSON sin usar endpoints privados reales.
* **Esquema Real de Integración Proyectado (Producción):** En entorno productivo, VelozTix se integrará con el servicio comercial **InstaWeb de InstaPago** (módulo **Validador de Pago M** para validar pagos móviles interbancarios y eventual **Botón de Pago delegador**), invocando exclusivamente los métodos oficiales provistos por el proveedor al comercio afiliado (sin ahondar ni depender de métodos privados internos).
* **Seguridad de Transporte e Integridad:** De la frontera comercial de **InstaWeb de InstaPago** en adelante, todas las conexiones cursan obligatoriamente vía **HTTPS sobre TLS 1.2/1.3** con cifrado autenticado (`ECDHE` + `AES-256-GCM`), **HSTS** (`Strict-Transport-Security`) y firmas de integridad **`HMAC-SHA256`** verificadas en tiempo constante (`crypto.timingSafeEqual`).

---

## 3. Arquitectura de Seguridad Financiera (Zero-Trust Frontend)

En cumplimiento de las directivas de seguridad bancaria y comercio electrónico seguro (**SUDEBAN 641.10 y 001-21** y **PCI-DSS v4.0** en alcance delegador):

### 1. Cero Secretos Criptográficos en el Front-End
* Se eliminó cualquier referencia a `WEBHOOK_SECRET` o cálculo de firmas `HMAC-SHA256` en el código cliente (`src/`).
* **Endpoint de Desarrollo Sandbox (`POST /api/v1/sandbox/trigger-webhook` — `[SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]`):** Para simular la confirmación del pago en la interfaz, el navegador invoca este endpoint pasando `{ order_id, event_type }`. El servidor backend es quien lee de forma segura el secreto privado de entorno, ensambla el payload REST/JSON con traza de InstaWeb, calcula la firma digital `X-Signature` e invoca la lógica de captura interna.

### 2. Prevención de Manipulación de Precios (Anti-Price Tampering)
* En `POST /api/v1/orders/authorize`, aunque el cliente envíe `unit_price_bs` para satisfacer el esquema OpenAPI, el backend valida estrictamente contra la tabla `EVENTS` en SQLite.
* Si el precio unitario del request difiere del valor oficial en base de datos, el backend rechaza la transacción de inmediato con **HTTP 400 Bad Request** (`PRICE_TAMPERING_DETECTED`), calculando el monto bruto (`gross_amount_bs`) exclusivamente a partir del catálogo oficial.

### 3. Aislamiento Estricto de la Bóveda PII y Minimización de Datos
* Ningún endpoint público ni vista de cliente expone datos sensibles desencriptados.
* Las respuestas de orden retornan exclusivamente datos enmascarados comercialmente (`V-28.***.***`, `0414***1234`), el seudónimo `customer_hash` (`SHA-256(DNI + Sal Secreta)`) y el token del boleto QR.
* La tabla `BUYERS_PII_VAULT` permanece estrictamente encapsulada en la capa de servicios del backend.

---

## 4. Cumplimiento OpenAPI 3.0, ISO 8583 y Conciliación

| Endpoint | Método | Descripción y Reglas de Negocio |
| :--- | :---: | :--- |
| `/api/v1/orders/authorize` | `POST` | Valida telemetría (< 80 ms), bloquea bots (`REJECT_BOT` 403), reserva stock con TTL estandarizado de **300s (05:00 min)**, registra la intención de cobro en `InstaWebAdapterService` (conservando trazabilidad ISO 8583 en BD) y emite QR dinámico firmado. Requiere header `Idempotency-Key`. |
| `/api/v1/orders/{order_id}/status` | `GET` | Consulta estado en tiempo real. Retorna `ticket_qr` como `null` en `AUTHORIZED`, y entrega el JWT firmado cuando el estado es `SETTLED` o `RECONCILED`. |
| `/api/v1/webhooks/pago-movil` | `POST` | Webhook REST/JSON simulado de InstaWeb (`[SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]`). Valida firma `X-Signature` HMAC-SHA256 sobre `req.rawBody` (401 si falla) e idempotencia (< 15 ms). Procesa `payment.captured` (MTI 0200) o `payment.failed` (MTI 0400). |
| `/api/v1/settlements/reconcile` | `POST` | Motor de conciliación contable de 3 vías contra el reporte simulado de liquidación consultado vía `InstaWebAdapterService.fetchSettlementReport(...)`. |
| `/api/v1/sandbox/trigger-webhook` | `POST` | Disparador de pruebas seguro del lado del servidor que emula confirmaciones sin filtrar secretos ni llamar endpoints privados reales de InstaPago. |
| `/settlements/report` | `GET` | Reporte simulado de liquidación provisto por el adaptador InstaWeb (`[SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]`). |

### Lógica del Motor de Conciliación (Worker de 3 Vías)
* **Caso A (Matched):** Orden en `SETTLED` que coincide por `order_id`, `payment_reference` o `de37_rrn` con el mismo monto en el reporte simulado de InstaPago. Pasa a estado **`RECONCILED`**.
* **Caso B (Auto-reparación / Webhook Perdido):** Pago registrado en el reporte simulado de InstaPago pero la orden quedó en `AUTHORIZED` o `REVERSED` debido a falla en la entrega del webhook. El motor verifica stock:
  * Si hay inventario disponible, emite los boletos automáticamente y pasa la orden a **`RECONCILED`**.
  * Si el evento ya se agotó (`SOLD_OUT`), marca la orden como **`REFUND_PENDING`** y genera una alerta contable para evitar sobreventa.
* **Caso C (Revocación Inmediata / Fraude):** Orden con boletos emitidos en `SETTLED` pero sin ningún respaldo de cobro en el reporte simulado de InstaPago. Los boletos se revocan inmediatamente a estado **`REVOKED`** y se audita la discrepancia.

---

## 5. Matriz de Certificación Técnica (TC-01 a TC-11)

Ubicada en `backend/tests/certification.test.ts`, valida los 11 casos de certificación (más soft-lock de inventario de 20 minutos):

* **TC-01:** Autorización exitosa con telemetría orgánica (HTTP 201, bloqueo atómico en caché, estado `AUTHORIZED`).
* **TC-02:** Captura exitosa por webhook con firma `X-Signature` válida (HTTP 200, estado `SETTLED`, boleto JWT sin PII).
* **TC-03:** Rechazo en tiempo real por telemetría de bot/scalping (HTTP 403 `REJECT_BOT` en < 80 ms, inventario intacto).
* **TC-04:** Rechazo de webhook por firma HMAC corrupta o ausente (HTTP 401 Unauthorized `INVALID_SIGNATURE`).
* **TC-05:** Idempotencia ante webhook duplicado con misma `Idempotency-Key` (HTTP 200 `already_processed` en < 15 ms).
* **TC-06:** Reverso automático ante expiración de los 300s de TTL (Orden pasa a `REVERSED` y libera el stock).
* **TC-07:** Reverso por rechazo en `[SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]` `payment.failed` (HTTP 200 `reversed`, libera stock).
* **TC-08:** Webhook tardío o monto discrepante (HTTP 200 `acknowledge_with_internal_alert`, auditoría de anomalía).
* **TC-09:** Conciliación Caso B / Auto-reparación (Emite boletos si hay cupo ante caída del webhook).
* **TC-10:** Conciliación Caso C / Discrepancia crítica (Revocación inmediata a `REVOKED` sin cobro en `[SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]`).
* **TC-11:** Hardening estricto de `full_name` por lista blanca (HTTP 400 `INVALID_FULL_NAME` ante XSS, SQLi, caracteres de control, Formula/CSV Injection, longitud fuera de 3–80 o menos de 2 palabras, con cero impacto en inventario, `ORDERS` y `BUYERS_PII_VAULT`).

---

## 6. Benchmark de Rendimiento Transaccional (200 TXS)

El script `backend/scripts/kpi_benchmark.ts` somete el servidor HTTP Express y la base de datos SQLite en memoria a un lote concurrente de **200 transacciones reales**, evaluando latencias p95 y rendimiento sostenido (TPS):

| KPI Operacional | Resultado Obtenido | Objetivo / SLA | Cumplimiento |
| :--- | :---: | :---: | :---: |
| **Tasa de Aprobación (Legítimos)** | **91.18 %** | $\ge$ 90.0 % | **CUMPLE** |
| **Rendimiento Sostenido (TPS)** | **152.41 TPS** | $\ge$ 30.0 TPS | **CUMPLE** |
| **Latencia Inferencia IA p95** | **18 ms** | < 80.0 ms | **CUMPLE** |
| **Tasa de Reversos (% Total)** | **7.5 %** | $\le$ 10.0 % | **CUMPLE** |
| **Integridad Transaccional** | **100 % (0 errores SQLite)** | 100 % | **CUMPLE** |

*Los resultados se exportan automáticamente en formato JSON estructurado a `kpi_results.json`.*

---

## 6.1. Motor Comercializable de IA (FastAPI), Algoritmo Baseline y Dataset Sintético

En cumplimiento de la **Sección 5 y 6.7 del Documento de Concepto** y la **Sección 6 de la Rúbrica (Baseline de IA y Dataset Sintético Estructurado)**, el directorio `ai_service/` implementa el ecosistema completo en **Python + FastAPI**:

### 1. Algoritmo Baseline Funcional (`ai_service/train_baseline.py` y `ai_service/app.py`)
* **Modelo Híbrido Entrenado:** Combina un **Random Forest Classifier** (25 árboles CART con criterio de impureza Gini) para clasificación supervisada y un **Isolation Forest** (25 árboles de aislamiento aleatorio) para detección no supervisada de anomalías, compras masivas y ráfagas de *scalping*.
* **Desempeño en Validación (Test Set = 500 sesiones):**
  * **Accuracy:** `99.80 %` · **Precision:** `100.00 %` · **Recall:** `99.39 %` · **F1-Score:** `99.69 %` · **ROC-AUC:** `1.0000`
  * **Latencia de Inferencia p95:** `0.0645 ms` (cumple holgadamente el SLA estricto `< 80 ms`).
* **Integración en Tiempo Real:** El artefacto entrenado (`ai_service/models/baseline_rf_iforest_model.json`) es consumido tanto por el microservicio **FastAPI** (`ai_service/app.py` en puerto `8001`) como directamente en memoria por `BehaviorAiService` (`backend/src/services/ai-scoring.service.ts`).

### 2. Dataset Sintético Estructurado (`ai_service/dataset/`)
* **Volumen de Muestras:** **2,500 sesiones sintéticas** distribuidas en los 4 arquetipos del negocio (`FAN_DECIDIDO`: 1,150, `COMPRADOR_INDECISO`: 600, `BOT_AUTOFILL`: 400, `SCALPER_MASIVO`: 350).
* **Telemetría Anonimizada y Normalizada:** Incluye hashes con sal (`customer_hash`, `device_fingerprint`) y las 13 variables conductuales normalizadas mediante **Min-Max ($[0,1]$)** y **Z-Score ($\mu=0, \sigma=1$)** en `synthetic_telemetry_normalized.csv`.
* **Diccionario de Variables:** Documentado exhaustivamente en `ai_service/dataset/DICCIONARIO_VARIABLES.md`.

```bash
# Regenerar el dataset sintético estructurado (2,500 muestras raw + normalizadas)
npm run ai:dataset

# Entrenar y evaluar el modelo Baseline (Random Forest + Isolation Forest)
npm run ai:train

# Levantar el microservicio de IA (FastAPI en http://127.0.0.1:8001)
npm run ai:serve
```

---

## 7. Instrucciones de Instalación y Ejecución

### Prerrequisitos
* **Node.js:** v22.x o superior (utiliza el módulo nativo `node:sqlite` y `node:crypto`).
* **npm:** v10.x o superior.

### 1. Instalación de Dependencias
Ejecuta en la raíz del repositorio:
```bash
# Instala dependencias del frontend y del backend
npm install
npm --prefix backend install
```

### 2. Inicializar la Base de Datos (Seed)
Puebla los eventos y comercios iniciales en la base de datos SQLite:
```bash
npm run backend:seed
```

### 3. Ejecutar los Servidores en Modo Desarrollo

#### Opción A: Orquestador Completo (IA + Backend + Frontend Público + Consola Admin)
Inicia simultáneamente el Motor IA (`8001`), Backend (`8000`), Frontend Comprador (`5173`) y la Consola de Administrador aislada (`5174`, imprimiendo el `X-Admin-Token` efímero de sesión en consola):
```bash
npm run dev:all
```

#### Opción B: Ejecución en Terminales Separadas
```bash
# Terminal 1: Backend Merchant & Admin API (http://localhost:8000)
npm run dev:backend

# Terminal 2: Frontend Público Comprador / Organizador (http://localhost:5173)
npm run dev

# Terminal 3: Consola de Administrador RegTech Aislada (http://localhost:5174)
npm run dev:admin
```

#### Compilación de Producción (Triple Build)
```bash
npm run build         # Front-End principal (dist/)
npm run build:admin   # Consola de Administrador 5174 (dist-admin/)
npm run backend:build # Backend Merchant & Admin API (backend/dist/)
```

### 4. Ejecutar la Suite de Pruebas Automatizadas y Seguridad (DAST)
Ejecuta las **41 pruebas automatizadas** de backend (`backend.spec.ts`, certificación `TC-01` a `TC-11`, E2E MVP, Admin/HITL/RegTech y cumplimiento Sesión 4 `s4_compliance.test.ts`), además de los **8 checks DAST HTTP** (`DAST-01` a `DAST-08`) — **49 pruebas automatizadas en total**:
```bash
npm run test:backend
npm run test:security
```

---

## 7.1. Pipeline DevSecOps y Seguridad (Equipo 3 · SUDEBAN Res. 641.10 / Res. 001-21 · PCI-DSS v4.0)

El repositorio integra un pipeline CI/CD DevSecOps completo en [`.github/workflows/devsecops.yml`](.github/workflows/devsecops.yml) con 5 controles automatizados:
1. **Secret Scanning:** Gitleaks CLI sobre todo el historial Git (`.gitleaks.toml`).
2. **Build & Tests:** Compilación TypeScript/Vite en Node.js 22 (`node:sqlite`), 41 pruebas backend (`TC-01` a `TC-11`, RBAC Admin, RegTech, InstaWeb y E2E) y suite Python IA.
3. **SAST:** Semgrep CLI (`p/owasp-top-ten`, `p/typescript`, `p/python`, `p/secrets`).
4. **SCA:** Trivy FS + `npm audit` + `pip-audit`.
5. **DAST:** Suite automatizada `npm run test:security` (`DAST-01` a `DAST-08`) + OWASP ZAP Baseline Scan contra el servidor vivo en `0.0.0.0:8000`.

Consulta la documentación detallada, controles de hardening y registro de hallazgos en [`docs/SECURITY_DEVSECOPS.md`](docs/SECURITY_DEVSECOPS.md).

### 5. Ejecutar el Benchmark de Rendimiento y KPIs
Ejecuta el benchmark transaccional de 200 operaciones y genera el archivo `kpi_results.json`:
```bash
npm run benchmark
```

---

## 8. Estructura del Repositorio

```
VelozTix/
├── backend/
│   ├── scripts/
│   │   └── kpi_benchmark.ts        # Generador de carga de 200 TXS y tablero de métricas
│   ├── src/
│   │   ├── config/env.ts           # Variables de entorno y llaves maestras
│   │   ├── db/                     # Conexión SQLite, esquemas y seed inicial
│   │   ├── middlewares/            # Idempotencia (< 15 ms), firma HMAC y auth
│   │   ├── routes/                 # Endpoints REST (orders, webhooks, merchant, sandbox)
│   │   ├── services/               # Órdenes, webhook, reconciliación, cripto e InstaWebAdapterService
│   │   ├── types/                  # Tipado estricto OpenAPI 3.0 e ISO 8583
│   │   ├── app.ts                  # Configuración de Express y captura de rawBody Buffer
│   │   ├── container.ts            # Contenedor de Inyección de Dependencias
│   │   └── server.ts               # Punto de entrada del servidor HTTP
│   └── tests/
│       ├── certification.test.ts   # Suite de certificación técnica TC-01 a TC-11
│       ├── backend.spec.ts         # Pruebas integrales de endpoints y seguridad
│       ├── e2e_mvp.test.ts         # Ciclo E2E completo y controles AppSec
│       ├── admin.test.ts           # Portal Admin, HITL y RegTech (/api/v1/admin/*)
│       ├── s4_compliance.test.ts   # Cumplimiento Sesión 4 (RBAC, CORS :5174, RegTech, InstaWeb, E2E)
│       └── security.dast.test.ts   # Suite dinámica HTTP DAST-01 a DAST-08
├── src/                            # Aplicación Front-End React + TypeScript
│   ├── components/                 # Componentes UI en modo oscuro (Navbar, Modal, QR)
│   ├── hooks/                      # useBehavioralTelemetry (recolección silenciosa)
│   ├── services/
│   │   └── apiClient.ts            # Cliente híbrido con fallback transparente en memoria
│   ├── types/                      # Modelos comerciales y tipos de telemetría
│   ├── utils/                      # Criptografía ligera de interfaz (enmascaramiento)
│   └── views/                      # Catálogo, Checkout, Pago Móvil QR y Portal Organizador
├── scripts/
│   └── dev-all.js                  # Script orquestador multiplataforma para dev:all
├── openapi.yaml                    # Especificación OpenAPI 3.0 de VelozTix
├── kpi_results.json                # Resultados del último benchmark transaccional
└── package.json                    # Scripts de orquestación del proyecto
```

---
**VelozTix** — Proyecto Académico UCAB 2026. Todos los derechos reservados.
