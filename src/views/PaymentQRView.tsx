import React, { useEffect, useRef, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Clock,
  Copy,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  BCV_RATE_BS,
  BcvExchangeRateInfo,
  INVENTORY_HOLD_TTL_SECONDS,
  ORDER_TTL_SECONDS,
  TicketOrder,
} from '../types/veloztix';

/**
 * Paso 2 — Pago Móvil con QR Dinámico (TTL estandarizado: 300s / 05:00 min)
 * [SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]
 * Simulador propio que emula el contrato REST/JSON de InstaWeb (Validador de Pago M)
 * sin utilizar endpoints privados de la API real de InstaPago.
 */

interface PaymentQRViewProps {
  order: TicketOrder;
  onConfirmPayment: () => void;
  onExpireOrder: () => void;
  onRetryNewOrder: () => void;
  onCancelToCatalog: () => void;
  isProcessing: boolean;
  bcvRate?: BcvExchangeRateInfo;
}

export const PaymentQRView: React.FC<PaymentQRViewProps> = ({
  order,
  onConfirmPayment,
  onExpireOrder,
  onRetryNewOrder,
  onCancelToCatalog,
  isProcessing,
  bcvRate,
}) => {
  const activeRateBs = bcvRate?.rate_bs ?? BCV_RATE_BS;
  const [remainingSec, setRemainingSec] = useState<number>(() => {
    const diff = Math.floor(
      (new Date(order.pagoMovil.expiresAtIso).getTime() - Date.now()) / 1000
    );
    return Math.min(ORDER_TTL_SECONDS, Math.max(0, diff));
  });

  const [isExpired, setIsExpired] = useState<boolean>(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [copiedAll, setCopiedAll] = useState<boolean>(false);
  const hasTriggeredExpireRef = useRef<boolean>(false);

  const triggerExpirationFlow = () => {
    if (hasTriggeredExpireRef.current) return;
    hasTriggeredExpireRef.current = true;
    setRemainingSec(0);
    setIsExpired(true);
    onExpireOrder();
  };

  useEffect(() => {
    hasTriggeredExpireRef.current = false;
    setIsExpired(false);

    const interval = window.setInterval(() => {
      if (hasTriggeredExpireRef.current) {
        window.clearInterval(interval);
        return;
      }

      const diff = Math.floor(
        (new Date(order.pagoMovil.expiresAtIso).getTime() - Date.now()) / 1000
      );
      const clamped = Math.min(ORDER_TTL_SECONDS, Math.max(0, diff));
      setRemainingSec(clamped);

      if (clamped === 0) {
        window.clearInterval(interval);
        triggerExpirationFlow();
      }
    }, 1000);

    return () => window.clearInterval(interval);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order.id, order.pagoMovil.expiresAtIso]);

  const mins = String(Math.floor(remainingSec / 60)).padStart(2, '0');
  const secs = String(remainingSec % 60).padStart(2, '0');
  const isUrgent = !isExpired && remainingSec <= 60;

  const copyTextToClipboard = (text: string) => {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
  };

  const handleCopySingle = (fieldKey: string, value: string) => {
    copyTextToClipboard(value);
    setCopiedField(fieldKey);
    window.setTimeout(() => setCopiedField(null), 2000);
  };

  // Mejora UX 3a: Copiado rápido en un clic de todos los datos clave de Pago Móvil
  const handleCopyAllPagoMovil = () => {
    const quickSummary = [
      `Banco: ${order.pagoMovil.bankName}`,
      `Teléfono: ${order.pagoMovil.phone}`,
      `RIF: ${order.pagoMovil.rif}`,
      `Monto exacto (Bs.): ${order.totalBs.toFixed(2)}`,
    ].join('\n');

    copyTextToClipboard(quickSummary);
    setCopiedAll(true);
    window.setTimeout(() => setCopiedAll(false), 2200);
  };

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      {/* Indicador de Paso */}
      <div className="flex flex-wrap items-center justify-center gap-2 text-xs font-semibold">
        <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-emerald-300">
          ✓ Datos listos
        </span>
        <span className="text-zinc-600">→</span>
        <span
          className={`rounded-full px-3 py-1 text-white ${
            isExpired ? 'bg-rose-600' : 'bg-violet-600'
          }`}
        >
          {isExpired ? 'Paso 2: Reserva expirada' : 'Paso 2: Realiza tu Pago Móvil'}
        </span>
        <span className="text-zinc-600">→</span>
        <span className="rounded-full border border-zinc-800 bg-zinc-900 px-3 py-1 text-zinc-500">
          Paso 3: Tu Entrada
        </span>
      </div>

      {/* Tarjeta Central Comercial de Pago con QR Dinámico */}
      <div className="overflow-hidden rounded-3xl border border-zinc-800 bg-zinc-900/95 shadow-2xl">
        {/* Reloj Regresivo Estandarizado a 05:00 (300 segundos) */}
        <div
          className={`flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5 text-sm font-medium ${
            isExpired
              ? 'border-rose-500/30 bg-rose-950/45 text-rose-200'
              : isUrgent
                ? 'border-amber-500/30 bg-amber-950/40 text-amber-200'
                : 'border-zinc-800 bg-violet-950/35 text-violet-200'
          }`}
        >
          <div className="flex items-center gap-2">
            <Clock
              className={`h-4 w-4 ${
                isExpired
                  ? 'text-rose-400'
                  : isUrgent
                    ? 'text-amber-400'
                    : 'text-emerald-400'
              }`}
            />
            {isExpired ? (
              <span>
                Tiempo agotado:{' '}
                <strong className="font-mono text-base font-extrabold text-rose-300">
                  00:00
                </strong>{' '}
                · Reserva liberada (REVERSED)
              </span>
            ) : (
              <span>
                Tu entrada está reservada por{' '}
                <strong className="font-mono text-base font-extrabold text-white">
                  {mins}:{secs}
                </strong>{' '}
                min
              </span>
            )}
          </div>

          {/* Etiqueta discreta obligatoria de Sandbox Académico InstaPago / InstaWeb */}
          <span className="inline-flex items-center gap-1 rounded-full border border-violet-500/30 bg-zinc-950/80 px-2.5 py-1 text-[10px] font-bold tracking-wide text-violet-200">
            <ShieldCheck className="h-3 w-3 text-emerald-400" />
            [SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]
          </span>
        </div>

        <div className="p-6 sm:p-8">
          {/* =============================================================== */}
          {/* MEJORA UX 3b: REINTENTO ÁGIL AL EXPIRAR EL TTL DE 5 MINUTOS     */}
          {/* =============================================================== */}
          {isExpired ? (
            <div className="space-y-6 text-center">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl border border-rose-500/30 bg-rose-500/10 text-rose-400">
                <AlertTriangle className="h-8 w-8" />
              </div>

              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-amber-300">
                  Orden #{order.id} · Estado: REVERSED (Soft-Lock activo)
                </p>
                <h1 className="mt-1.5 text-2xl font-extrabold text-white">
                  Tu orden de pago expiró, pero tu cupo sigue apartado
                </h1>
                <p className="mx-auto mt-2 max-w-md text-sm leading-relaxed text-zinc-400">
                  Tu orden de pago (05:00) expiró, pero tus{' '}
                  <strong className="text-zinc-200">
                    {order.quantity}{' '}
                    {order.quantity === 1 ? 'entrada sigue apartada' : 'entradas siguen apartadas'}
                  </strong>{' '}
                  para ti hasta por 20 minutos. Genera una nueva orden ahora para completar tu pago.
                </p>
              </div>

              <div className="rounded-2xl border border-zinc-800 bg-zinc-950/80 p-4 text-left text-xs text-zinc-300">
                <div className="flex items-center justify-between">
                  <span className="text-zinc-400">Evento conservado:</span>
                  <span className="font-semibold text-white">
                    {order.eventTitle}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center justify-between">
                  <span className="text-zinc-400">Cantidad apartada (Soft-Lock 20 min):</span>
                  <span className="font-semibold text-emerald-400">
                    {order.quantity}{' '}
                    {order.quantity === 1 ? 'entrada' : 'entradas'}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center justify-between">
                  <span className="text-zinc-400">Ventana de retención de cupo:</span>
                  <span className="font-mono font-semibold text-amber-300">
                    {order.pagoMovil.inventoryHoldExpiresAtIso
                      ? `Hasta ${new Date(
                          order.pagoMovil.inventoryHoldExpiresAtIso
                        ).toLocaleTimeString('es-VE', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })} (~${Math.max(
                          1,
                          Math.ceil(
                            (order.pagoMovil.inventoryHoldTtlSeconds ??
                              INVENTORY_HOLD_TTL_SECONDS) / 60
                          )
                        )} min)`
                      : 'Hasta 20 minutos totales'}
                  </span>
                </div>
              </div>

              <div className="space-y-3 pt-1">
                <button
                  type="button"
                  onClick={onRetryNewOrder}
                  className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-violet-600 to-emerald-500 px-6 py-4 text-base font-bold text-white shadow-lg shadow-violet-600/25 transition hover:brightness-110"
                >
                  <RotateCcw className="h-5 w-5" />
                  <span>Generar nueva orden ahora</span>
                </button>

                <button
                  type="button"
                  onClick={onCancelToCatalog}
                  className="flex w-full items-center justify-center gap-2 rounded-2xl border border-zinc-700 bg-zinc-900 px-6 py-3.5 text-sm font-semibold text-zinc-300 transition hover:border-zinc-500 hover:text-white"
                >
                  <ArrowLeft className="h-4 w-4" />
                  <span>Volver a la cartelera de eventos</span>
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Resumen Superior */}
              <div className="text-center">
                {order.softLockResumed && (
                  <div className="mb-4 inline-flex items-center gap-2 rounded-2xl border border-emerald-500/40 bg-emerald-950/50 px-4 py-2 text-xs font-semibold text-emerald-200">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" />
                    <span>
                      Cupo retenido recuperado (Soft-Lock 20 min): continuamos tu orden con tus{' '}
                      {order.quantity} {order.quantity === 1 ? 'entrada apartada' : 'entradas apartadas'} sin duplicar el descuento.
                    </span>
                  </div>
                )}
                <p className="text-xs font-semibold uppercase tracking-wider text-zinc-400">
                  Orden #{order.id} · {order.quantity}{' '}
                  {order.quantity === 1 ? 'Entrada' : 'Entradas'}
                </p>
                <h1 className="mt-1 text-xl font-extrabold text-white sm:text-2xl">
                  {order.eventTitle}
                </h1>
                <div className="mt-4 inline-flex flex-col items-center rounded-2xl border border-emerald-500/25 bg-zinc-950 px-6 py-3">
                  <span className="text-xs text-zinc-400">
                    Monto exacto a pagar (Pago Móvil · InstaPago)
                  </span>
                  <span className="mt-0.5 text-3xl font-extrabold text-emerald-400">
                    Bs.{' '}
                    {order.totalBs.toLocaleString('es-VE', {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </span>
                  <span className="text-xs text-zinc-400">
                    Equivalente a ${order.totalUsd.toFixed(2)} USD · Tasa oficial BCV:
                    Bs.{' '}
                    {activeRateBs.toLocaleString('es-VE', {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}{' '}
                    / USD
                  </span>
                  <span className="mt-1 text-[11px] text-zinc-500">
                    Entradas: ${order.subtotalTicketsUsd.toFixed(2)} + Tarifa de
                    servicio VelozTix: 4.5% + $0.20 por entrada ($
                    {order.totalCommissionUsd.toFixed(2)})
                  </span>
                </div>
              </div>

              {/* Código QR Dinámico Grande en el Centro */}
              <div className="mt-6 flex flex-col items-center">
                <div className="rounded-3xl bg-white p-5 shadow-xl ring-4 ring-violet-500/20">
                  <QRCodeSVG
                    value={order.pagoMovil.qrPayload}
                    size={220}
                    level="M"
                    includeMargin={false}
                  />
                </div>
                <p className="mt-3 text-center text-xs text-zinc-400">
                  Escanea el código QR desde tu banco o copia los datos de Pago
                  Móvil procesados vía{' '}
                  <strong className="text-zinc-200">InstaPago</strong> en un solo
                  clic:
                </p>
              </div>

              {/* MEJORA UX 3a: Botón de Copiado Rápido en 1 Clic + Tarjetas Copiables */}
              <div className="mt-5 space-y-3">
                <button
                  type="button"
                  onClick={handleCopyAllPagoMovil}
                  className={`flex w-full items-center justify-center gap-2 rounded-2xl border px-4 py-3 text-sm font-bold transition ${
                    copiedAll
                      ? 'border-emerald-500/60 bg-emerald-500/20 text-emerald-300'
                      : 'border-violet-500/40 bg-violet-500/15 text-violet-100 hover:bg-violet-500/25'
                  }`}
                >
                  {copiedAll ? (
                    <>
                      <Check className="h-4 w-4 text-emerald-400" />
                      <span>¡Copiado! Datos de Pago Móvil listos para pegar</span>
                    </>
                  ) : (
                    <>
                      <ClipboardCopy className="h-4 w-4 text-violet-300" />
                      <span>Copiar datos de Pago Móvil (Banco, Teléfono, RIF y Monto)</span>
                    </>
                  )}
                </button>

                <div className="grid grid-cols-1 gap-2.5 rounded-2xl border border-zinc-800 bg-zinc-950/90 p-4 text-sm sm:grid-cols-2">
                  {/* Banco Destino */}
                  <div className="flex items-center justify-between rounded-xl bg-zinc-900/80 px-3.5 py-2.5">
                    <div>
                      <span className="block text-[11px] text-zinc-400">
                        Banco destino
                      </span>
                      <span className="font-semibold text-white">
                        {order.pagoMovil.bankName}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopySingle('bank', order.pagoMovil.bankName)
                      }
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-zinc-400 hover:bg-zinc-800 hover:text-white"
                      title="Copiar banco"
                    >
                      {copiedField === 'bank' ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                          <span className="text-emerald-400">¡Copiado!</span>
                        </>
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </button>
                  </div>

                  {/* RIF Comercio */}
                  <div className="flex items-center justify-between rounded-xl bg-zinc-900/80 px-3.5 py-2.5">
                    <div>
                      <span className="block text-[11px] text-zinc-400">
                        RIF Comercio
                      </span>
                      <span className="font-semibold text-white">
                        {order.pagoMovil.rif}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleCopySingle('rif', order.pagoMovil.rif)}
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-zinc-400 hover:bg-zinc-800 hover:text-white"
                      title="Copiar RIF"
                    >
                      {copiedField === 'rif' ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                          <span className="text-emerald-400">¡Copiado!</span>
                        </>
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </button>
                  </div>

                  {/* Teléfono */}
                  <div className="flex items-center justify-between rounded-xl bg-zinc-900/80 px-3.5 py-2.5">
                    <div>
                      <span className="block text-[11px] text-zinc-400">
                        Teléfono
                      </span>
                      <span className="font-semibold text-white">
                        {order.pagoMovil.phone}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopySingle('phone', order.pagoMovil.phone)
                      }
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-zinc-400 hover:bg-zinc-800 hover:text-white"
                      title="Copiar teléfono"
                    >
                      {copiedField === 'phone' ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                          <span className="text-emerald-400">¡Copiado!</span>
                        </>
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </button>
                  </div>

                  {/* Monto Exacto Bs. */}
                  <div className="flex items-center justify-between rounded-xl bg-zinc-900/80 px-3.5 py-2.5">
                    <div>
                      <span className="block text-[11px] text-zinc-400">
                        Monto exacto (Bs.)
                      </span>
                      <span className="font-bold text-emerald-400">
                        {order.totalBs.toFixed(2)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        handleCopySingle('amount', order.totalBs.toFixed(2))
                      }
                      className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-semibold text-zinc-400 hover:bg-zinc-800 hover:text-white"
                      title="Copiar monto"
                    >
                      {copiedField === 'amount' ? (
                        <>
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                          <span className="text-emerald-400">¡Copiado!</span>
                        </>
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </button>
                  </div>
                </div>
              </div>

              {/* Botones de Acción (Disparador Sandbox Académico InstaPago / InstaWeb) */}
              <div className="mt-7 space-y-3">
                <div className="flex items-center justify-between px-1 text-[11px] text-zinc-500">
                  <span>Confirmación de cobro Pago Móvil · InstaWeb / InstaPago</span>
                  <span className="font-mono text-violet-300">
                    [SIMULADO - SANDBOX ACADÉMICO INSTAPAGO / INSTAWEB]
                  </span>
                </div>

                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={onConfirmPayment}
                  className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-emerald-500 to-violet-600 px-6 py-4 text-base font-bold text-white shadow-lg shadow-emerald-500/20 transition hover:brightness-110 disabled:opacity-60"
                >
                  <CheckCircle2 className="h-5 w-5" />
                  <span>Ya realicé el Pago Móvil (Confirmar vía InstaWeb)</span>
                </button>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={triggerExpirationFlow}
                    className="flex w-full items-center justify-center gap-2 rounded-2xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs font-semibold text-amber-200 transition hover:bg-amber-500/20 disabled:opacity-60"
                  >
                    <Clock className="h-4 w-4" />
                    <span>Simular expiración (TTL 05:00)</span>
                  </button>

                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={onCancelToCatalog}
                    className="flex w-full items-center justify-center gap-2 rounded-2xl border border-zinc-700 bg-zinc-900 px-4 py-3 text-xs font-semibold text-zinc-300 transition hover:border-rose-500/50 hover:bg-rose-500/10 hover:text-rose-200 disabled:opacity-60"
                  >
                    <XCircle className="h-4 w-4" />
                    <span>Cancelar orden y volver</span>
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
