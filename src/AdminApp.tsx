import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Building2,
  CalendarPlus,
  CheckCircle2,
  Cpu,
  Download,
  FileSpreadsheet,
  KeyRound,
  Lock,
  LogOut,
  RefreshCw,
  Save,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  UserCheck,
  XCircle,
} from 'lucide-react';

type AdminTab =
  | 'overview'
  | 'management'
  | 'audit'
  | 'ai'
  | 'hitl'
  | 'regtech';

interface OverviewData {
  total_events: number;
  total_merchants?: number;
  total_stock_capacity: number;
  orders_total: number;
  orders_by_status: Record<string, number>;
  bots_blocked_count: number;
  human_approved_count: number;
  total_gross_bs: number;
  total_commissions_bs: number;
  total_commissions_usd_est: number;
  bcv_rate_bs: number;
  commission_model: string;
}

interface AdminMerchantItem {
  merchant_id: string;
  name: string;
  rif_masked: string;
  bank_code: string;
  phone_masked: string;
  account_masked: string;
  commission_pct: number;
  fixed_fee_usd: number;
  created_at: string;
  events_count: number;
  orders_count: number;
  total_gross_bs: number;
  total_commissions_bs: number;
}

interface AdminEventItem {
  event_id: string;
  merchant_id: string;
  merchant_name: string;
  event_name: string;
  ticket_price_bs: number;
  ticket_price_usd_est: number;
  total_stock: number;
  available_stock: number;
  reserved_stock: number;
  sold_stock: number;
  status: 'ACTIVE' | 'SOLD_OUT' | 'CLOSED';
  event_date: string;
  commission_pct: number;
  fixed_fee_usd: number;
}

interface AuditItem {
  audit_trace_id: string;
  order_id: string | null;
  session_id: string;
  customer_hash: string;
  event_type: string;
  mti_code: string;
  de11_stan: string;
  de37_rrn: string;
  de39_response_code: string;
  metadata_snapshot: string;
  created_at_utc: string;
}

interface AuditLedgerResponse {
  items: AuditItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    total_pages: number;
  };
  compliance: string;
}

interface AiGovernanceData {
  fastapi_health: {
    status: 'ok' | 'degraded' | 'unreachable';
    model_loaded: boolean;
    endpoint: string;
  };
  circuit_breaker: {
    state: 'OPEN' | 'CLOSED';
    open_until_iso: string | null;
    open_count: number;
    fallback_count: number;
    remote_success_count: number;
    ai_service_url: string;
    timeout_ms: number;
  };
  latency: {
    p50_ms: number;
    p95_ms: number;
    sample_count: number;
  };
  profile_distribution: Record<string, number>;
  sla_target_ms: number;
}

interface HitlRejectionItem {
  session_id: string;
  customer_hash: string;
  event_id: string;
  risk_score: number;
  profile_tag: string;
  inference_latency_ms: number;
  evaluated_at: string;
  top_factors: string[];
  hitl_review: {
    session_id: string;
    audit_trace_id: string;
    decision: string;
    reviewer_id: string;
    notes: string;
    recorded_at_utc: string;
  } | null;
}

interface RegTechReportData {
  report_id: string;
  generated_at_utc: string;
  compliance_framework: string;
  integrity_sha256: string;
  summary: {
    audit_records_total: number;
    telemetry_sessions_total: number;
    bot_rejections_total: number;
    orders_total: number;
    revoked_tickets_total: number;
    refund_pending_total: number;
    high_accumulation_hashes: Array<{
      customer_hash: string;
      orders_count: number;
      tickets_count: number;
    }>;
  };
  early_warnings: Array<{
    code: string;
    severity: 'LOW' | 'MEDIUM' | 'HIGH';
    description: string;
    count: number;
  }>;
  audit_rows: AuditItem[];
}

const API_BASE =
  (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_API_BASE_URL || '';

function buildAdminUrl(path: string): string {
  const base = API_BASE.replace(/\/+$/, '');
  return `${base}${path}`;
}

export default function AdminApp() {
  // Token almacenado estrictamente en memoria React (nunca en localStorage/sessionStorage)
  const [adminToken, setAdminToken] = useState<string>('');
  const [tokenInput, setTokenInput] = useState<string>('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [isAuthenticating, setIsAuthenticating] = useState<boolean>(false);

  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [opError, setOpError] = useState<string | null>(null);

  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [auditData, setAuditData] = useState<AuditLedgerResponse | null>(null);
  const [auditPage, setAuditPage] = useState<number>(1);
  const [auditFilter, setAuditFilter] = useState<string>('');
  const [auditSort, setAuditSort] = useState<'desc' | 'asc'>('desc');
  const [aiGov, setAiGov] = useState<AiGovernanceData | null>(null);
  const [hitlItems, setHitlItems] = useState<HitlRejectionItem[]>([]);
  const [hitlNotes, setHitlNotes] = useState<Record<string, string>>({});
  const [hitlSubmittingId, setHitlSubmittingId] = useState<string | null>(null);
  const [regTechReport, setRegTechReport] = useState<RegTechReportData | null>(null);
  const [downloadMsg, setDownloadMsg] = useState<string | null>(null);

  const [merchants, setMerchants] = useState<AdminMerchantItem[]>([]);
  const [events, setEvents] = useState<AdminEventItem[]>([]);
  const [mgmtSuccess, setMgmtSuccess] = useState<string | null>(null);
  const [commissionDrafts, setCommissionDrafts] = useState<
    Record<string, { pctDisplay: string; fixedUsd: string }>
  >({});
  const [eventDrafts, setEventDrafts] = useState<
    Record<
      string,
      { ticketPriceBs: string; totalStock: string; status: 'ACTIVE' | 'SOLD_OUT' | 'CLOSED' }
    >
  >({});
  const [savingMerchantId, setSavingMerchantId] = useState<string | null>(null);
  const [savingEventId, setSavingEventId] = useState<string | null>(null);
  const [creatingMerchant, setCreatingMerchant] = useState<boolean>(false);
  const [creatingEvent, setCreatingEvent] = useState<boolean>(false);
  const [newMerchantForm, setNewMerchantForm] = useState({
    name: '',
    rif_masked: '',
    bank_code: '0102',
    phone_masked: '',
    commission_pct_display: '4.5',
    fixed_fee_usd: '0.20',
  });
  const [newEventForm, setNewEventForm] = useState({
    merchant_id: '',
    event_name: '',
    ticket_price_bs: '450',
    total_stock: '200',
    event_date: '2026-12-20',
  });

  const adminFetch = useCallback(
    async (path: string, tokenOverride?: string, init?: RequestInit) => {
      const token = tokenOverride ?? adminToken;
      const res = await fetch(buildAdminUrl(path), {
        ...init,
        headers: {
          'Content-Type': 'application/json',
          'X-Admin-Token': token,
          ...(init?.headers || {}),
        },
      });
      if (res.status === 401) {
        throw new Error('UNAUTHORIZED');
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(body.message || `Error HTTP ${res.status}`);
      }
      return res;
    },
    [adminToken]
  );

  const loadTabData = useCallback(
    async (tab: AdminTab, tokenOverride?: string) => {
      const token = tokenOverride ?? adminToken;
      if (!token) return;
      setIsLoading(true);
      setOpError(null);
      try {
        if (tab === 'overview') {
          const res = await adminFetch('/api/v1/admin/overview', token);
          setOverview((await res.json()) as OverviewData);
        } else if (tab === 'management') {
          const [merchRes, evRes] = await Promise.all([
            adminFetch('/api/v1/admin/merchants', token),
            adminFetch('/api/v1/admin/events', token),
          ]);
          const merchJson = (await merchRes.json()) as { items: AdminMerchantItem[] };
          const evJson = (await evRes.json()) as { items: AdminEventItem[] };
          const loadedMerchants = merchJson.items || [];
          const loadedEvents = evJson.items || [];

          setMerchants(loadedMerchants);
          setEvents(loadedEvents);

          const nextCommDrafts: Record<string, { pctDisplay: string; fixedUsd: string }> = {};
          for (const m of loadedMerchants) {
            nextCommDrafts[m.merchant_id] = {
              pctDisplay: (m.commission_pct * 100).toFixed(2),
              fixedUsd: m.fixed_fee_usd.toFixed(2),
            };
          }
          setCommissionDrafts(nextCommDrafts);

          const nextEventDrafts: Record<
            string,
            { ticketPriceBs: string; totalStock: string; status: 'ACTIVE' | 'SOLD_OUT' | 'CLOSED' }
          > = {};
          for (const ev of loadedEvents) {
            nextEventDrafts[ev.event_id] = {
              ticketPriceBs: String(ev.ticket_price_bs),
              totalStock: String(ev.total_stock),
              status: ev.status,
            };
          }
          setEventDrafts(nextEventDrafts);

          if (loadedMerchants.length > 0) {
            setNewEventForm((prev) =>
              prev.merchant_id ? prev : { ...prev, merchant_id: loadedMerchants[0].merchant_id }
            );
          }
        } else if (tab === 'audit') {
          const params = new URLSearchParams({
            page: String(auditPage),
            limit: '15',
            sort: auditSort,
          });
          if (auditFilter) params.set('event_type', auditFilter);
          const res = await adminFetch(
            `/api/v1/admin/audit-ledger?${params.toString()}`,
            token
          );
          setAuditData((await res.json()) as AuditLedgerResponse);
        } else if (tab === 'ai') {
          const res = await adminFetch('/api/v1/admin/ai-governance', token);
          setAiGov((await res.json()) as AiGovernanceData);
        } else if (tab === 'hitl') {
          const res = await adminFetch('/api/v1/admin/hitl/rejections', token);
          const json = (await res.json()) as { items: HitlRejectionItem[] };
          setHitlItems(json.items || []);
        } else if (tab === 'regtech') {
          const res = await adminFetch(
            '/api/v1/admin/regtech/report?format=json',
            token
          );
          setRegTechReport((await res.json()) as RegTechReportData);
        }
      } catch (err) {
        if (err instanceof Error && err.message === 'UNAUTHORIZED') {
          setAdminToken('');
          setAuthError('Sesión expirada o X-Admin-Token inválido.');
        } else {
          setOpError(
            err instanceof Error ? err.message : 'Error consultando consola admin.'
          );
        }
      } finally {
        setIsLoading(false);
      }
    },
    [adminFetch, adminToken, auditFilter, auditPage, auditSort]
  );

  useEffect(() => {
    if (adminToken) {
      void loadTabData(activeTab);
    }
  }, [adminToken, activeTab, loadTabData]);

  const handleOperatorLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    const candidate = tokenInput.trim();
    if (!candidate) {
      setAuthError('Ingresa el X-Admin-Token generado por el backend.');
      return;
    }
    setIsAuthenticating(true);
    setAuthError(null);
    try {
      const res = await adminFetch('/api/v1/admin/overview', candidate);
      const data = (await res.json()) as OverviewData;
      setOverview(data);
      setAdminToken(candidate);
      setTokenInput('');
      setActiveTab('overview');
    } catch (err) {
      setAuthError(
        err instanceof Error && err.message === 'UNAUTHORIZED'
          ? 'Token rechazado por el servidor (HTTP 401 ADMIN_UNAUTHORIZED).'
          : 'No se pudo conectar con http://localhost:8000.'
      );
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleLogout = () => {
    setAdminToken('');
    setOverview(null);
    setMerchants([]);
    setEvents([]);
    setMgmtSuccess(null);
    setCommissionDrafts({});
    setEventDrafts({});
    setAuditData(null);
    setAiGov(null);
    setHitlItems([]);
    setRegTechReport(null);
    setAuthError(null);
  };

  const handleSaveCommission = async (merchantId: string) => {
    const draft = commissionDrafts[merchantId];
    if (!draft) return;
    setSavingMerchantId(merchantId);
    setOpError(null);
    setMgmtSuccess(null);
    try {
      const pctDecimal = Number(draft.pctDisplay) / 100;
      const fixedUsd = Number(draft.fixedUsd);
      await adminFetch(
        `/api/v1/admin/merchants/${encodeURIComponent(merchantId)}/commission`,
        undefined,
        {
          method: 'PATCH',
          body: JSON.stringify({
            commission_pct: pctDecimal,
            fixed_fee_usd: fixedUsd,
          }),
        }
      );
      setMgmtSuccess(`Comisión actualizada para ${merchantId}.`);
      await loadTabData('management');
    } catch (err) {
      setOpError(
        err instanceof Error ? err.message : 'No se pudo actualizar la comisión.'
      );
    } finally {
      setSavingMerchantId(null);
    }
  };

  const handleCreateMerchant = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingMerchant(true);
    setOpError(null);
    setMgmtSuccess(null);
    try {
      const res = await adminFetch('/api/v1/admin/merchants', undefined, {
        method: 'POST',
        body: JSON.stringify({
          name: newMerchantForm.name,
          rif_masked: newMerchantForm.rif_masked,
          bank_code: newMerchantForm.bank_code,
          phone_masked: newMerchantForm.phone_masked,
          commission_pct: Number(newMerchantForm.commission_pct_display) / 100,
          fixed_fee_usd: Number(newMerchantForm.fixed_fee_usd),
        }),
      });
      const json = (await res.json()) as { merchant: { merchant_id: string; name: string } };
      setMgmtSuccess(
        `Organizador registrado: ${json.merchant.name} (${json.merchant.merchant_id}).`
      );
      setNewMerchantForm({
        name: '',
        rif_masked: '',
        bank_code: '0102',
        phone_masked: '',
        commission_pct_display: '4.5',
        fixed_fee_usd: '0.20',
      });
      await loadTabData('management');
    } catch (err) {
      setOpError(
        err instanceof Error ? err.message : 'No se pudo registrar el organizador.'
      );
    } finally {
      setCreatingMerchant(false);
    }
  };

  const handleSaveEvent = async (eventId: string) => {
    const draft = eventDrafts[eventId];
    if (!draft) return;
    setSavingEventId(eventId);
    setOpError(null);
    setMgmtSuccess(null);
    try {
      await adminFetch(`/api/v1/admin/events/${encodeURIComponent(eventId)}`, undefined, {
        method: 'PATCH',
        body: JSON.stringify({
          ticket_price_bs: Number(draft.ticketPriceBs),
          total_stock: Number(draft.totalStock),
          status: draft.status,
        }),
      });
      setMgmtSuccess(`Evento ${eventId} actualizado y sincronizado en caché.`);
      await loadTabData('management');
    } catch (err) {
      setOpError(err instanceof Error ? err.message : 'No se pudo actualizar el evento.');
    } finally {
      setSavingEventId(null);
    }
  };

  const handleCreateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreatingEvent(true);
    setOpError(null);
    setMgmtSuccess(null);
    try {
      const res = await adminFetch('/api/v1/admin/events', undefined, {
        method: 'POST',
        body: JSON.stringify({
          merchant_id: newEventForm.merchant_id,
          event_name: newEventForm.event_name,
          ticket_price_bs: Number(newEventForm.ticket_price_bs),
          total_stock: Number(newEventForm.total_stock),
          event_date: newEventForm.event_date,
        }),
      });
      const json = (await res.json()) as { event: { event_id: string; event_name: string } };
      setMgmtSuccess(`Evento global creado: ${json.event.event_name} (${json.event.event_id}).`);
      setNewEventForm((prev) => ({
        ...prev,
        event_name: '',
      }));
      await loadTabData('management');
    } catch (err) {
      setOpError(err instanceof Error ? err.message : 'No se pudo crear el evento.');
    } finally {
      setCreatingEvent(false);
    }
  };

  const handleHitlDecision = async (
    sessionId: string,
    decision: 'CONFIRMED_BOT' | 'FALSE_POSITIVE_OVERRIDE'
  ) => {
    setHitlSubmittingId(sessionId);
    setOpError(null);
    try {
      await adminFetch('/api/v1/admin/hitl/review', undefined, {
        method: 'POST',
        body: JSON.stringify({
          session_id: sessionId,
          decision,
          reviewer_id: 'regtech_operator_01',
          notes: hitlNotes[sessionId] || '',
        }),
      });
      await loadTabData('hitl');
    } catch (err) {
      setOpError(
        err instanceof Error ? err.message : 'No se pudo registrar el dictamen HITL.'
      );
    } finally {
      setHitlSubmittingId(null);
    }
  };

  const handleDownloadRegTech = async (format: 'json' | 'csv') => {
    setDownloadMsg(null);
    setOpError(null);
    try {
      const res = await adminFetch(`/api/v1/admin/regtech/report?format=${format}`);
      const shaHeader = res.headers.get('X-Report-SHA256') || '';
      const text = await res.text();
      const blob = new Blob([text], {
        type:
          format === 'csv'
            ? 'text/csv;charset=utf-8'
            : 'application/json;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `veloztix-regtech-report.${format}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setDownloadMsg(
        `Descargado ${format.toUpperCase()} · SHA-256: ${shaHeader.slice(0, 20)}...`
      );
    } catch (err) {
      setOpError(
        err instanceof Error ? err.message : 'Error descargando reporte RegTech.'
      );
    }
  };

  if (!adminToken) {
    return (
      <div className="min-h-screen bg-[#070a10] text-slate-100 flex items-center justify-center px-4">
        <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-[#0d1320] p-8 shadow-2xl">
          <div className="mb-6 flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-cyan-500/40 bg-cyan-500/10 text-cyan-300">
              <ShieldCheck className="h-6 w-6" />
            </div>
            <div>
              <p className="text-xs font-semibold text-cyan-400">
                VelozTix Back-Office · Puerto 5174
              </p>
              <h1
                className="text-xl font-bold tracking-tight text-white"
                style={{ fontFamily: "'Space Grotesk', sans-serif" }}
              >
                Consola RegTech y Gobernanza IA
              </h1>
            </div>
          </div>

          <p className="mb-6 text-sm leading-relaxed text-slate-400">
            Plano de gestión aislado (Zero PII). Ingresa el token de operador{' '}
            <code className="rounded bg-slate-900 px-1.5 py-0.5 text-xs text-cyan-300">
              X-Admin-Token
            </code>{' '}
            para consultar el ledger inmutable SUDEBAN y revisar bloqueos HITL.
          </p>

          {authError && (
            <div
              role="alert"
              className="mb-5 rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-sm text-rose-200"
            >
              {authError}
            </div>
          )}

          <form onSubmit={handleOperatorLogin} className="space-y-4">
            <div>
              <label
                htmlFor="admin-token-input"
                className="mb-1.5 block text-xs font-semibold text-slate-300"
              >
                Token de operador (solo memoria de sesión)
              </label>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute left-3.5 top-3.5 h-4 w-4 text-slate-500" />
                <input
                  id="admin-token-input"
                  type="password"
                  autoComplete="off"
                  placeholder="Pega el ADMIN_INTERNAL_TOKEN de consola"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  className="w-full rounded-xl border border-slate-700 bg-[#070a10] py-3 pl-10 pr-4 text-sm text-white placeholder-slate-500 focus:border-cyan-400 focus:outline-none"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={isAuthenticating}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-cyan-500 px-4 py-3 text-sm font-semibold text-slate-950 transition hover:bg-cyan-400 disabled:opacity-60"
            >
              <Lock className="h-4 w-4" />
              <span>
                {isAuthenticating
                  ? 'Verificando credencial...'
                  : 'Autenticar en Consola Admin'}
              </span>
            </button>
          </form>

          <p className="mt-5 text-xs text-slate-500">
            Política fail-closed: el token nunca se persiste en{' '}
            <code>localStorage</code> ni <code>sessionStorage</code>.
          </p>
        </div>
      </div>
    );
  }

  const navItems: Array<{
    id: AdminTab;
    label: string;
    icon: React.ReactNode;
  }> = [
    { id: 'overview', label: 'Resumen global', icon: <Activity className="h-4 w-4" /> },
    {
      id: 'management',
      label: 'Eventos y Comisiones',
      icon: <SlidersHorizontal className="h-4 w-4" />,
    },
    { id: 'audit', label: 'Visor AUDIT_LEDGER', icon: <ScrollText className="h-4 w-4" /> },
    { id: 'ai', label: 'Salud IA y Circuit Breaker', icon: <Cpu className="h-4 w-4" /> },
    { id: 'hitl', label: 'Revisión HITL', icon: <UserCheck className="h-4 w-4" /> },
    { id: 'regtech', label: 'Reportes RegTech', icon: <FileSpreadsheet className="h-4 w-4" /> },
  ];

  return (
    <div className="min-h-screen bg-[#070a10] text-slate-100">
      <header className="sticky top-0 z-20 border-b border-slate-800/90 bg-[#0b101b]/95 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-cyan-500/40 bg-cyan-500/10 text-cyan-300">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span
                  className="text-base font-bold tracking-tight text-white"
                  style={{ fontFamily: "'Space Grotesk', sans-serif" }}
                >
                  VelozTix Back-Office
                </span>
                <span className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-xs font-medium text-emerald-300">
                  Zero PII · SUDEBAN 641.10 / 001-21
                </span>
              </div>
            </div>
          </div>

          <nav className="flex flex-wrap items-center gap-1.5">
            {navItems.map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                    active
                      ? 'bg-cyan-500 text-slate-950'
                      : 'border border-slate-800 bg-[#0d1320] text-slate-300 hover:border-slate-700 hover:text-white'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadTabData(activeTab)}
              disabled={isLoading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0d1320] px-3 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-500/50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>Actualizar</span>
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-950/30 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-950/60"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>Salir</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {opError && (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-sm text-rose-200"
          >
            {opError}
          </div>
        )}

        {/* 1. Resumen Global */}
        {activeTab === 'overview' && overview && (
          <section className="space-y-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-2xl border border-slate-800 bg-[#0d1320] p-5">
                <p className="text-xs font-medium text-slate-400">Eventos y aforo total</p>
                <p className="mt-2 text-2xl font-bold tabular-nums text-white">
                  {overview.total_events} eventos
                </p>
                <p className="mt-1 text-xs tabular-nums text-slate-400">
                  Capacidad: {overview.total_stock_capacity} entradas
                </p>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-[#0d1320] p-5">
                <p className="text-xs font-medium text-slate-400">Órdenes registradas</p>
                <p className="mt-2 text-2xl font-bold tabular-nums text-white">
                  {overview.orders_total}
                </p>
                <p className="mt-1 text-xs tabular-nums text-emerald-300">
                  Liquidadas/Conciliadas:{' '}
                  {(overview.orders_by_status.SETTLED || 0) +
                    (overview.orders_by_status.CAPTURED || 0) +
                    (overview.orders_by_status.RECONCILED || 0)}
                </p>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-[#0d1320] p-5">
                <p className="text-xs font-medium text-slate-400">Bots bloqueados (IA)</p>
                <p className="mt-2 text-2xl font-bold tabular-nums text-amber-300">
                  {overview.bots_blocked_count}
                </p>
                <p className="mt-1 text-xs tabular-nums text-slate-400">
                  Sesiones humanas aprobadas: {overview.human_approved_count}
                </p>
              </div>

              <div className="rounded-2xl border border-cyan-500/30 bg-[#0d1320] p-5">
                <p className="text-xs font-medium text-cyan-300">
                  Comisiones recaudadas ({overview.commission_model})
                </p>
                <p className="mt-2 text-2xl font-bold tabular-nums text-white">
                  Bs. {overview.total_commissions_bs.toFixed(2)}
                </p>
                <p className="mt-1 text-xs tabular-nums text-slate-400">
                  ~ ${overview.total_commissions_usd_est.toFixed(2)} USD (BCV Bs.{' '}
                  {overview.bcv_rate_bs.toFixed(2)})
                </p>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-[#0d1320] p-6">
              <h2 className="text-sm font-semibold text-white">
                Distribución de órdenes por estado transaccional
              </h2>
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
                {Object.entries(overview.orders_by_status).map(([status, count]) => (
                  <div
                    key={status}
                    className="rounded-xl border border-slate-800 bg-[#070a10] p-3"
                  >
                    <p className="text-xs font-medium text-slate-400">{status}</p>
                    <p className="mt-1 text-xl font-bold tabular-nums text-white">
                      {count}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}

        {/* 1B. Gestión Global de Eventos, Organizadores y Comisiones */}
        {activeTab === 'management' && (
          <section className="space-y-6">
            {mgmtSuccess && (
              <div
                role="status"
                className="rounded-xl border border-emerald-500/40 bg-emerald-950/35 px-4 py-3 text-xs font-medium text-emerald-200"
              >
                {mgmtSuccess}
              </div>
            )}

            {/* Organizadores y Comisiones */}
            <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#0d1320] p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Building2 className="h-4 w-4 text-cyan-400" />
                  <h2 className="text-sm font-semibold text-white">
                    Organizadores y Configuración de Comisiones ({merchants.length})
                  </h2>
                </div>
                <span className="text-xs text-slate-400">
                  Zero PII · Tarifas aplicadas en OrderService
                </span>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-800 bg-[#070a10]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 bg-[#0a0f1a] text-slate-400">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Organizador / ID</th>
                      <th className="px-4 py-3 font-semibold">RIF / Banco</th>
                      <th className="px-4 py-3 font-semibold">Eventos / Órdenes</th>
                      <th className="px-4 py-3 font-semibold">Comisión (%)</th>
                      <th className="px-4 py-3 font-semibold">Tarifa Fija (USD)</th>
                      <th className="px-4 py-3 font-semibold">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {merchants.map((m) => {
                      const draft = commissionDrafts[m.merchant_id] ?? {
                        pctDisplay: (m.commission_pct * 100).toFixed(2),
                        fixedUsd: m.fixed_fee_usd.toFixed(2),
                      };
                      return (
                        <tr key={m.merchant_id} className="hover:bg-slate-900/40">
                          <td className="px-4 py-3">
                            <p className="font-semibold text-white">{m.name}</p>
                            <p className="font-mono text-[11px] text-cyan-300">
                              {m.merchant_id}
                            </p>
                          </td>
                          <td className="px-4 py-3 tabular-nums text-slate-300">
                            {m.rif_masked} · Bco {m.bank_code}
                          </td>
                          <td className="px-4 py-3 tabular-nums text-slate-300">
                            {m.events_count} ev · {m.orders_count} órd
                          </td>
                          <td className="px-4 py-3">
                            <input
                              type="number"
                              step="0.1"
                              min="0"
                              max="30"
                              aria-label={`Porcentaje comisión ${m.merchant_id}`}
                              value={draft.pctDisplay}
                              onChange={(e) =>
                                setCommissionDrafts((prev) => ({
                                  ...prev,
                                  [m.merchant_id]: { ...draft, pctDisplay: e.target.value },
                                }))
                              }
                              className="w-24 rounded-lg border border-slate-700 bg-[#0d1320] px-2.5 py-1.5 text-xs tabular-nums text-white focus:border-cyan-400 focus:outline-none"
                            />
                          </td>
                          <td className="px-4 py-3">
                            <input
                              type="number"
                              step="0.05"
                              min="0"
                              max="25"
                              aria-label={`Tarifa fija USD ${m.merchant_id}`}
                              value={draft.fixedUsd}
                              onChange={(e) =>
                                setCommissionDrafts((prev) => ({
                                  ...prev,
                                  [m.merchant_id]: { ...draft, fixedUsd: e.target.value },
                                }))
                              }
                              className="w-24 rounded-lg border border-slate-700 bg-[#0d1320] px-2.5 py-1.5 text-xs tabular-nums text-white focus:border-cyan-400 focus:outline-none"
                            />
                          </td>
                          <td className="px-4 py-3">
                            <button
                              type="button"
                              disabled={savingMerchantId === m.merchant_id}
                              onClick={() => void handleSaveCommission(m.merchant_id)}
                              className="inline-flex items-center gap-1 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
                            >
                              <Save className="h-3.5 w-3.5" />
                              <span>Guardar</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <form
                onSubmit={handleCreateMerchant}
                className="grid grid-cols-1 gap-3 rounded-xl border border-slate-800 bg-[#070a10] p-4 sm:grid-cols-6"
              >
                <input
                  type="text"
                  required
                  placeholder="Nombre organizador"
                  value={newMerchantForm.name}
                  onChange={(e) =>
                    setNewMerchantForm((p) => ({ ...p, name: e.target.value }))
                  }
                  className="rounded-lg border border-slate-700 bg-[#0d1320] px-3 py-2 text-xs text-white placeholder-slate-500 sm:col-span-2"
                />
                <input
                  type="text"
                  required
                  placeholder="RIF (ej. J-509988776)"
                  value={newMerchantForm.rif_masked}
                  onChange={(e) =>
                    setNewMerchantForm((p) => ({ ...p, rif_masked: e.target.value }))
                  }
                  className="rounded-lg border border-slate-700 bg-[#0d1320] px-3 py-2 text-xs text-white placeholder-slate-500"
                />
                <input
                  type="text"
                  required
                  maxLength={4}
                  placeholder="Banco (0102)"
                  value={newMerchantForm.bank_code}
                  onChange={(e) =>
                    setNewMerchantForm((p) => ({ ...p, bank_code: e.target.value }))
                  }
                  className="rounded-lg border border-slate-700 bg-[#0d1320] px-3 py-2 text-xs text-white placeholder-slate-500"
                />
                <input
                  type="text"
                  required
                  placeholder="Teléf. (0414-***1234)"
                  value={newMerchantForm.phone_masked}
                  onChange={(e) =>
                    setNewMerchantForm((p) => ({ ...p, phone_masked: e.target.value }))
                  }
                  className="rounded-lg border border-slate-700 bg-[#0d1320] px-3 py-2 text-xs text-white placeholder-slate-500"
                />
                <button
                  type="submit"
                  disabled={creatingMerchant}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  <Building2 className="h-3.5 w-3.5" />
                  <span>{creatingMerchant ? 'Creando...' : 'Alta organizador'}</span>
                </button>
              </form>
            </div>

            {/* Gestión Global de Eventos */}
            <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#0d1320] p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <CalendarPlus className="h-4 w-4 text-emerald-400" />
                  <h2 className="text-sm font-semibold text-white">
                    Catálogo Global de Eventos y Aforo ({events.length})
                  </h2>
                </div>
                <span className="text-xs text-slate-400">
                  Sincronizado en tiempo real con Redis TTL 300s
                </span>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-800 bg-[#070a10]">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-800 bg-[#0a0f1a] text-slate-400">
                    <tr>
                      <th className="px-4 py-3 font-semibold">Evento / Organizador</th>
                      <th className="px-4 py-3 font-semibold">Fecha</th>
                      <th className="px-4 py-3 font-semibold">Disp / Vend</th>
                      <th className="px-4 py-3 font-semibold">Precio (Bs.)</th>
                      <th className="px-4 py-3 font-semibold">Aforo Total</th>
                      <th className="px-4 py-3 font-semibold">Estado</th>
                      <th className="px-4 py-3 font-semibold">Acción</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {events.map((ev) => {
                      const draft = eventDrafts[ev.event_id] ?? {
                        ticketPriceBs: String(ev.ticket_price_bs),
                        totalStock: String(ev.total_stock),
                        status: ev.status,
                      };
                      return (
                        <tr key={ev.event_id} className="hover:bg-slate-900/40">
                          <td className="px-4 py-3">
                            <p className="font-semibold text-white">{ev.event_name}</p>
                            <p className="font-mono text-[11px] text-slate-400">
                              {ev.event_id} · {ev.merchant_name}
                            </p>
                          </td>
                          <td className="px-4 py-3 tabular-nums text-slate-300">
                            {ev.event_date}
                          </td>
                          <td className="px-4 py-3 tabular-nums text-slate-300">
                            {ev.available_stock} disp / {ev.sold_stock} vend
                          </td>
                          <td className="px-4 py-3">
                            <input
                              type="number"
                              step="0.01"
                              min="1"
                              aria-label={`Precio Bs ${ev.event_id}`}
                              value={draft.ticketPriceBs}
                              onChange={(e) =>
                                setEventDrafts((prev) => ({
                                  ...prev,
                                  [ev.event_id]: { ...draft, ticketPriceBs: e.target.value },
                                }))
                              }
                              className="w-24 rounded-lg border border-slate-700 bg-[#0d1320] px-2.5 py-1.5 text-xs tabular-nums text-white focus:border-cyan-400 focus:outline-none"
                            />
                          </td>
                          <td className="px-4 py-3">
                            <input
                              type="number"
                              step="1"
                              min="1"
                              aria-label={`Aforo total ${ev.event_id}`}
                              value={draft.totalStock}
                              onChange={(e) =>
                                setEventDrafts((prev) => ({
                                  ...prev,
                                  [ev.event_id]: { ...draft, totalStock: e.target.value },
                                }))
                              }
                              className="w-24 rounded-lg border border-slate-700 bg-[#0d1320] px-2.5 py-1.5 text-xs tabular-nums text-white focus:border-cyan-400 focus:outline-none"
                            />
                          </td>
                          <td className="px-4 py-3">
                            <select
                              aria-label={`Estado ${ev.event_id}`}
                              value={draft.status}
                              onChange={(e) =>
                                setEventDrafts((prev) => ({
                                  ...prev,
                                  [ev.event_id]: {
                                    ...draft,
                                    status: e.target.value as 'ACTIVE' | 'SOLD_OUT' | 'CLOSED',
                                  },
                                }))
                              }
                              className="rounded-lg border border-slate-700 bg-[#0d1320] px-2.5 py-1.5 text-xs text-white focus:border-cyan-400 focus:outline-none"
                            >
                              <option value="ACTIVE">ACTIVE</option>
                              <option value="SOLD_OUT">SOLD_OUT</option>
                              <option value="CLOSED">CLOSED</option>
                            </select>
                          </td>
                          <td className="px-4 py-3">
                            <button
                              type="button"
                              disabled={savingEventId === ev.event_id}
                              onClick={() => void handleSaveEvent(ev.event_id)}
                              className="inline-flex items-center gap-1 rounded-lg bg-cyan-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-50"
                            >
                              <Save className="h-3.5 w-3.5" />
                              <span>Guardar</span>
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <form
                onSubmit={handleCreateEvent}
                className="grid grid-cols-1 gap-3 rounded-xl border border-slate-800 bg-[#070a10] p-4 sm:grid-cols-6"
              >
                <select
                  aria-label="Organizador del nuevo evento"
                  required
                  value={newEventForm.merchant_id}
                  onChange={(e) =>
                    setNewEventForm((p) => ({ ...p, merchant_id: e.target.value }))
                  }
                  className="rounded-lg border border-slate-700 bg-[#0d1320] px-3 py-2 text-xs text-white"
                >
                  {merchants.map((m) => (
                    <option key={m.merchant_id} value={m.merchant_id}>
                      {m.name}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  required
                  placeholder="Nombre del evento"
                  value={newEventForm.event_name}
                  onChange={(e) =>
                    setNewEventForm((p) => ({ ...p, event_name: e.target.value }))
                  }
                  className="rounded-lg border border-slate-700 bg-[#0d1320] px-3 py-2 text-xs text-white placeholder-slate-500 sm:col-span-2"
                />
                <input
                  type="number"
                  required
                  step="0.01"
                  min="1"
                  placeholder="Precio Bs."
                  value={newEventForm.ticket_price_bs}
                  onChange={(e) =>
                    setNewEventForm((p) => ({ ...p, ticket_price_bs: e.target.value }))
                  }
                  className="rounded-lg border border-slate-700 bg-[#0d1320] px-3 py-2 text-xs text-white"
                />
                <input
                  type="number"
                  required
                  min="1"
                  placeholder="Aforo"
                  value={newEventForm.total_stock}
                  onChange={(e) =>
                    setNewEventForm((p) => ({ ...p, total_stock: e.target.value }))
                  }
                  className="rounded-lg border border-slate-700 bg-[#0d1320] px-3 py-2 text-xs text-white"
                />
                <button
                  type="submit"
                  disabled={creatingEvent || !newEventForm.merchant_id}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-3 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  <CalendarPlus className="h-3.5 w-3.5" />
                  <span>{creatingEvent ? 'Creando...' : 'Crear evento'}</span>
                </button>
              </form>
            </div>
          </section>
        )}

        {/* 2. Visor Inmutable AUDIT_LEDGER */}
        {activeTab === 'audit' && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-[#0d1320] p-4">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  Visor inmutable AUDIT_LEDGER (solo lectura)
                </h2>
                <p className="text-xs text-slate-400">
                  {auditData?.compliance || 'SUDEBAN Res. 641.10 / Res. 001-21'} ·{' '}
                  {auditData?.pagination.total ?? 0} trazas
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setAuditPage(1);
                    setAuditSort((prev) => (prev === 'desc' ? 'asc' : 'desc'));
                  }}
                  className="rounded-lg border border-slate-700 bg-[#070a10] px-3 py-1.5 text-xs font-medium text-cyan-300 transition hover:border-cyan-500/60"
                >
                  {auditSort === 'desc'
                    ? 'Fecha: Más recientes ↓'
                    : 'Fecha: Más antiguos ↑'}
                </button>
                <label htmlFor="audit-filter" className="text-xs text-slate-400">
                  Filtrar evento:
                </label>
                <select
                  id="audit-filter"
                  value={auditFilter}
                  onChange={(e) => {
                    setAuditPage(1);
                    setAuditFilter(e.target.value);
                  }}
                  className="rounded-lg border border-slate-700 bg-[#070a10] px-3 py-1.5 text-xs text-white focus:border-cyan-400 focus:outline-none"
                >
                  <option value="">Todos</option>
                  <option value="AUTHORIZED">AUTHORIZED</option>
                  <option value="CAPTURED">CAPTURED</option>
                  <option value="RECONCILED">RECONCILED</option>
                  <option value="REVERSED">REVERSED</option>
                  <option value="REJECT_BOT">REJECT_BOT</option>
                  <option value="ANOMALY">ANOMALY</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto rounded-2xl border border-slate-800 bg-[#0d1320]">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-800 bg-[#0a0f1a] text-slate-400">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Trace ID</th>
                    <th className="px-4 py-3 font-semibold">Evento</th>
                    <th className="px-4 py-3 font-semibold">MTI / DE39</th>
                    <th className="px-4 py-3 font-semibold">STAN / RRN</th>
                    <th className="px-4 py-3 font-semibold">Customer Hash</th>
                    <th className="px-4 py-3 font-semibold">Fecha UTC</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {(auditData?.items || []).map((row) => (
                    <tr key={row.audit_trace_id} className="hover:bg-slate-900/40">
                      <td className="px-4 py-3 font-mono text-cyan-300">
                        {row.audit_trace_id}
                      </td>
                      <td className="px-4 py-3 font-semibold text-white">
                        {row.event_type}
                      </td>
                      <td className="px-4 py-3 tabular-nums text-slate-300">
                        {row.mti_code} / {row.de39_response_code}
                      </td>
                      <td className="px-4 py-3 tabular-nums text-slate-300">
                        {row.de11_stan} · {row.de37_rrn}
                      </td>
                      <td className="px-4 py-3 font-mono text-slate-400">
                        {row.customer_hash.slice(0, 18)}...
                      </td>
                      <td className="px-4 py-3 tabular-nums text-slate-400">
                        {row.created_at_utc}
                      </td>
                    </tr>
                  ))}
                  {auditData && auditData.items.length === 0 && (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                        No hay registros en AUDIT_LEDGER para el filtro actual.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {auditData && auditData.pagination.total_pages > 1 && (
              <div className="flex items-center justify-end gap-2 text-xs">
                <button
                  type="button"
                  disabled={auditPage <= 1}
                  onClick={() => setAuditPage((p) => Math.max(1, p - 1))}
                  className="rounded-lg border border-slate-700 bg-[#0d1320] px-3 py-1.5 text-slate-200 disabled:opacity-40"
                >
                  Anterior
                </button>
                <span className="tabular-nums text-slate-400">
                  Página {auditData.pagination.page} de {auditData.pagination.total_pages}
                </span>
                <button
                  type="button"
                  disabled={auditPage >= auditData.pagination.total_pages}
                  onClick={() => setAuditPage((p) => p + 1)}
                  className="rounded-lg border border-slate-700 bg-[#0d1320] px-3 py-1.5 text-slate-200 disabled:opacity-40"
                >
                  Siguiente
                </button>
              </div>
            )}
          </section>
        )}

        {/* 3. Salud IA & Gobernanza */}
        {activeTab === 'ai' && aiGov && (
          <section className="space-y-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="rounded-2xl border border-slate-800 bg-[#0d1320] p-5">
                <p className="text-xs font-medium text-slate-400">
                  Microservicio FastAPI (:8001/health)
                </p>
                <div className="mt-2 flex items-center gap-2">
                  {aiGov.fastapi_health.status === 'ok' ? (
                    <CheckCircle2 className="h-5 w-5 text-emerald-400" />
                  ) : (
                    <AlertTriangle className="h-5 w-5 text-amber-400" />
                  )}
                  <span className="text-lg font-bold text-white">
                    {aiGov.fastapi_health.status.toUpperCase()}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  Modelo cargado: {aiGov.fastapi_health.model_loaded ? 'Sí' : 'No (Fallback TS)'}
                </p>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-[#0d1320] p-5">
                <p className="text-xs font-medium text-slate-400">
                  Circuit Breaker (timeout {aiGov.circuit_breaker.timeout_ms} ms)
                </p>
                <p
                  className={`mt-2 text-lg font-bold ${
                    aiGov.circuit_breaker.state === 'CLOSED'
                      ? 'text-emerald-300'
                      : 'text-amber-300'
                  }`}
                >
                  {aiGov.circuit_breaker.state}
                </p>
                <p className="mt-1 text-xs tabular-nums text-slate-400">
                  Aperturas: {aiGov.circuit_breaker.open_count} · Fallbacks:{' '}
                  {aiGov.circuit_breaker.fallback_count} · Remotos:{' '}
                  {aiGov.circuit_breaker.remote_success_count}
                </p>
              </div>

              <div className="rounded-2xl border border-slate-800 bg-[#0d1320] p-5">
                <p className="text-xs font-medium text-slate-400">
                  Latencia de inferencia (SLA &lt; {aiGov.sla_target_ms} ms)
                </p>
                <p className="mt-2 text-lg font-bold tabular-nums text-white">
                  p50: {aiGov.latency.p50_ms} ms · p95: {aiGov.latency.p95_ms} ms
                </p>
                <p className="mt-1 text-xs tabular-nums text-slate-400">
                  Muestras evaluadas: {aiGov.latency.sample_count}
                </p>
              </div>
            </div>

            <div className="rounded-2xl border border-slate-800 bg-[#0d1320] p-6">
              <h2 className="text-sm font-semibold text-white">
                Distribución comercial de perfiles (Zero PII)
              </h2>
              <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
                {Object.entries(aiGov.profile_distribution).map(([profile, count]) => (
                  <div
                    key={profile}
                    className="rounded-xl border border-slate-800 bg-[#070a10] p-4"
                  >
                    <p className="text-xs font-medium text-slate-400">{profile}</p>
                    <p className="mt-1 text-2xl font-bold tabular-nums text-cyan-300">
                      {count}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </section>
        )}

        {/* 4. Panel Human-in-the-Loop (HITL) */}
        {activeTab === 'hitl' && (
          <section className="space-y-4">
            <div className="rounded-2xl border border-slate-800 bg-[#0d1320] p-4">
              <h2 className="text-sm font-semibold text-white">
                Revisión Human-in-the-Loop de bloqueos REJECT_BOT
              </h2>
              <p className="text-xs text-slate-400">
                Explicabilidad conductual por customer_hash (0% PII). Cada dictamen genera una
                traza inmutable en AUDIT_LEDGER.
              </p>
            </div>

            {hitlItems.length === 0 ? (
              <div className="rounded-2xl border border-slate-800 bg-[#0d1320] p-8 text-center text-sm text-slate-400">
                No existen sesiones rechazadas (REJECT_BOT) pendientes o registradas.
              </div>
            ) : (
              <div className="space-y-3">
                {hitlItems.map((item) => (
                  <div
                    key={item.session_id}
                    className="rounded-2xl border border-slate-800 bg-[#0d1320] p-5"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs text-cyan-300">
                            {item.session_id}
                          </span>
                          <span className="rounded-md bg-rose-500/15 px-2 py-0.5 text-xs font-semibold tabular-nums text-rose-300">
                            risk_score: {item.risk_score.toFixed(2)}
                          </span>
                          <span className="text-xs text-slate-400">
                            {item.customer_hash.slice(0, 22)}...
                          </span>
                        </div>
                        <ul className="list-disc pl-5 text-xs text-slate-300">
                          {item.top_factors.map((factor) => (
                            <li key={factor}>{factor}</li>
                          ))}
                        </ul>
                      </div>

                      {item.hitl_review ? (
                        <div className="rounded-xl border border-emerald-500/30 bg-emerald-950/30 px-3.5 py-2 text-xs text-emerald-200">
                          <p className="font-semibold">
                            Dictamen: {item.hitl_review.decision}
                          </p>
                          <p className="text-emerald-300/80">
                            Trace: {item.hitl_review.audit_trace_id}
                          </p>
                        </div>
                      ) : (
                        <div className="flex flex-col gap-2 sm:items-end">
                          <input
                            type="text"
                            maxLength={200}
                            placeholder="Nota de revisión (opcional)"
                            value={hitlNotes[item.session_id] || ''}
                            onChange={(e) =>
                              setHitlNotes((prev) => ({
                                ...prev,
                                [item.session_id]: e.target.value,
                              }))
                            }
                            className="w-full rounded-lg border border-slate-700 bg-[#070a10] px-3 py-1.5 text-xs text-white placeholder-slate-500 sm:w-64"
                          />
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={hitlSubmittingId === item.session_id}
                              onClick={() =>
                                void handleHitlDecision(item.session_id, 'CONFIRMED_BOT')
                              }
                              className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-500 disabled:opacity-50"
                            >
                              <XCircle className="h-3.5 w-3.5" />
                              <span>Confirmar bot</span>
                            </button>
                            <button
                              type="button"
                              disabled={hitlSubmittingId === item.session_id}
                              onClick={() =>
                                void handleHitlDecision(
                                  item.session_id,
                                  'FALSE_POSITIVE_OVERRIDE'
                                )
                              }
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              <span>Falso positivo (Override)</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* 5. Módulo RegTech Automatizado */}
        {activeTab === 'regtech' && regTechReport && (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-[#0d1320] p-5">
              <div>
                <h2 className="text-sm font-semibold text-white">
                  Reporte regulatorio automatizado ({regTechReport.report_id})
                </h2>
                <p className="mt-1 text-xs text-slate-400">
                  {regTechReport.compliance_framework} · Generado:{' '}
                  {regTechReport.generated_at_utc}
                </p>
                <p className="mt-1 font-mono text-xs text-cyan-300">
                  SHA-256: {regTechReport.integrity_sha256}
                </p>
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void handleDownloadRegTech('json')}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-cyan-500/40 bg-cyan-500/15 px-4 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25"
                >
                  <Download className="h-4 w-4" />
                  <span>Descargar JSON</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleDownloadRegTech('csv')}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
                >
                  <FileSpreadsheet className="h-4 w-4" />
                  <span>Descargar CSV sanitizado</span>
                </button>
              </div>
            </div>

            {downloadMsg && (
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/30 px-4 py-2.5 text-xs text-emerald-200">
                {downloadMsg}
              </div>
            )}

            <div className="rounded-2xl border border-slate-800 bg-[#0d1320] p-5">
              <h3 className="text-sm font-semibold text-white">
                Alertas tempranas automáticas
              </h3>
              {regTechReport.early_warnings.length === 0 ? (
                <p className="mt-2 text-xs text-emerald-300">
                  Sin alertas tempranas activas en este corte.
                </p>
              ) : (
                <div className="mt-3 space-y-2">
                  {regTechReport.early_warnings.map((w) => (
                    <div
                      key={w.code}
                      className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-950/25 px-4 py-3 text-xs text-amber-100"
                    >
                      <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                      <div>
                        <p className="font-semibold">
                          [{w.severity}] {w.code} (conteo: {w.count})
                        </p>
                        <p className="text-amber-200/80">{w.description}</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
