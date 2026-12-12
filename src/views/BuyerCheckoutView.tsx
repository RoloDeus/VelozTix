import React, { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Lock,
  MapPin,
  QrCode,
  Sparkles,
} from 'lucide-react';
import type {
  SuspiciousFieldsState,
  TelemetryFieldName,
} from '../hooks/useBehavioralTelemetry';
import {
  BCV_RATE_BS,
  BcvExchangeRateInfo,
  BuyerCheckoutForm,
  calculateVelozTixPricing,
  EventItem,
} from '../types/veloztix';
import { EventPosterArt } from '../components/EventPosterArt';
import {
  isValidCedula,
  isValidEmail,
  isValidPhoneDigits,
  sanitizeDigitsOnly,
  sanitizeEmailInput,
  validatePersonNameStrict,
} from '../utils/security';

interface BuyerCheckoutViewProps {
  event: EventItem;
  quantity: number;
  form: BuyerCheckoutForm;
  onChangeForm: (next: BuyerCheckoutForm) => void;
  onFieldFocus: (field?: TelemetryFieldName) => void;
  onFieldKeyDown: (key: string, field?: TelemetryFieldName) => void;
  onFieldPaste: (field?: TelemetryFieldName) => void;
  onFieldChange?: (field: TelemetryFieldName, valueLength: number) => void;
  onFieldBlur?: (field: TelemetryFieldName, valueLength: number) => void;
  suspiciousFields?: Partial<SuspiciousFieldsState>;
  onBack: () => void;
  onGenerateOrder: () => void;
  isSubmitting: boolean;
  errorMessage: string | null;
  bcvRate?: BcvExchangeRateInfo;
}

export const BuyerCheckoutView: React.FC<BuyerCheckoutViewProps> = ({
  event,
  quantity,
  form,
  onChangeForm,
  onFieldFocus,
  onFieldKeyDown,
  onFieldPaste,
  onFieldChange,
  onFieldBlur,
  suspiciousFields,
  onBack,
  onGenerateOrder,
  isSubmitting,
  errorMessage,
  bcvRate,
}) => {
  const [localValidationError, setLocalValidationError] = useState<
    string | null
  >(null);
  const [hasInvalidNameChars, setHasInvalidNameChars] = useState<boolean>(false);
  const [showNameStructureError, setShowNameStructureError] =
    useState<boolean>(false);

  const activeRateBs = bcvRate?.rate_bs ?? BCV_RATE_BS;
  const pricing = calculateVelozTixPricing(event.priceUsd, quantity, activeRateBs);
  const subtotalUsd = pricing.subtotalUsd;
  const serviceFeeUsd = pricing.totalCommissionUsd;
  const totalUsd = pricing.totalUsd;
  const totalBs = pricing.totalBs;

  const nameValidation = validatePersonNameStrict(form.fullName);
  const isNameValid = nameValidation.valid;
  const isCedulaValid = isValidCedula(form.cedulaDigits);
  const isPhoneValid = isValidPhoneDigits(form.phoneDigits);
  const isEmailValid = isValidEmail(form.email);

  const isNameSuspicious = Boolean(suspiciousFields?.full_name);
  const isCedulaSuspicious = Boolean(suspiciousFields?.cedula);
  const isPhoneSuspicious = Boolean(suspiciousFields?.phone);
  const isEmailSuspicious = Boolean(suspiciousFields?.email);
  const hasAnySuspiciousField =
    isNameSuspicious ||
    isCedulaSuspicious ||
    isPhoneSuspicious ||
    isEmailSuspicious;

  const isFormValid =
    isNameValid && isCedulaValid && isPhoneValid && isEmailValid;

  const resolveTelemetryField = (
    target: EventTarget | null
  ): TelemetryFieldName | undefined => {
    if (!(target instanceof HTMLElement)) {
      return undefined;
    }
    if (target.id === 'buyer-name') return 'full_name';
    if (target.id === 'buyer-cedula') return 'cedula';
    if (target.id === 'buyer-phone') return 'phone';
    if (target.id === 'buyer-email') return 'email';
    return undefined;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (hasAnySuspiciousField) {
      return;
    }
    if (!isNameValid) {
      setShowNameStructureError(true);
      setLocalValidationError(
        nameValidation.errorMessage ||
          'Ingresa tu nombre y apellido usando solo letras (ej. María Fernanda Gómez).'
      );
      return;
    }
    if (!isCedulaValid) {
      setLocalValidationError(
        'La cédula debe contener únicamente números enteros (entre 6 y 9 dígitos).'
      );
      return;
    }
    if (!isPhoneValid) {
      setLocalValidationError(
        'El teléfono debe contener exactamente 7 dígitos numéricos.'
      );
      return;
    }
    if (!isEmailValid) {
      setLocalValidationError(
        'Ingresa un correo electrónico válido (ejemplo: nombre@correo.com).'
      );
      return;
    }

    setLocalValidationError(null);
    onGenerateOrder();
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      {/* Navegación superior */}
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/80 px-3.5 py-2 text-xs font-semibold text-zinc-300 transition hover:border-zinc-700 hover:text-white"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Volver al evento</span>
        </button>

        <div className="flex items-center gap-2 text-xs font-semibold">
          <span className="rounded-full bg-violet-600 px-3 py-1 text-white">
            Paso 1 de 3: Datos del Asistente
          </span>
          <span className="hidden text-zinc-500 sm:inline">→</span>
          <span className="hidden rounded-full border border-zinc-800 bg-zinc-900 px-3 py-1 text-zinc-400 sm:inline">
            Paso 2: Pago Móvil QR
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Columna Izquierda: Formulario Comercial Limpio con Validación Estricta */}
        <div className="lg:col-span-7">
          <div className="rounded-3xl border border-zinc-800 bg-zinc-900/90 p-6 shadow-xl sm:p-8">
            <div className="mb-6">
              <h1 className="text-xl font-extrabold text-white sm:text-2xl">
                ¿A nombre de quién emitimos las entradas?
              </h1>
              <p className="mt-1 text-sm text-zinc-400">
                Enviaremos tus pases QR digitales de acceso inmediatamente tras
                confirmar tu Pago Móvil.
              </p>
            </div>

            {(errorMessage || localValidationError) && (
              <div className="mb-5 rounded-2xl border border-rose-500/40 bg-rose-950/50 p-4 text-sm text-rose-200">
                {localValidationError || errorMessage}
              </div>
            )}

            <form
              onSubmit={handleSubmit}
              onFocusCapture={(e) => onFieldFocus(resolveTelemetryField(e.target))}
              onKeyDownCapture={(e) =>
                onFieldKeyDown(e.key, resolveTelemetryField(e.target))
              }
              onPasteCapture={(e) => onFieldPaste(resolveTelemetryField(e.target))}
              autoComplete="off"
              noValidate
              className="space-y-4"
            >
              {/* 1. Nombre y Apellido (Solo letras y espacios) */}
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label
                    htmlFor="buyer-name"
                    className="block text-xs font-semibold text-zinc-300"
                  >
                    Nombre y apellido
                  </label>
                  <span className="text-[11px] text-zinc-500">
                    Solo letras (nombre y apellido)
                  </span>
                </div>
                <input
                  id="buyer-name"
                  type="text"
                  inputMode="text"
                  required
                  maxLength={80}
                  autoComplete="off"
                  placeholder="Ej. María Fernanda Gómez"
                  value={form.fullName}
                  aria-invalid={isNameSuspicious ? 'true' : 'false'}
                  aria-describedby={
                    isNameSuspicious ? 'buyer-name-suspicious-alert' : undefined
                  }
                  onChange={(e) => {
                    setLocalValidationError(null);
                    setShowNameStructureError(false);
                    const nextValue = e.target.value.slice(0, 80);
                    const nextCheck = validatePersonNameStrict(nextValue);
                    setHasInvalidNameChars(
                      nextValue.length > 0 && nextCheck.hasDangerousPattern
                    );
                    onFieldChange?.('full_name', nextValue.length);
                    onChangeForm({
                      ...form,
                      fullName: nextValue,
                    });
                  }}
                  onBlur={(e) => {
                    const currentVal = e.currentTarget.value;
                    const blurCheck = validatePersonNameStrict(currentVal);
                    setHasInvalidNameChars(
                      currentVal.length > 0 && blurCheck.hasDangerousPattern
                    );
                    setShowNameStructureError(
                      currentVal.trim().length > 0 && !blurCheck.valid
                    );
                    onFieldBlur?.('full_name', currentVal.length);
                  }}
                  className={`w-full rounded-xl border bg-zinc-950 px-4 py-3 text-sm text-white placeholder-zinc-500 focus:outline-none ${
                    isNameSuspicious
                      ? 'border-amber-500/80 focus:border-amber-400'
                      : hasInvalidNameChars ||
                          (showNameStructureError && !isNameValid)
                        ? 'border-rose-500/70 focus:border-rose-400'
                        : 'border-zinc-800 focus:border-violet-500'
                  }`}
                />
                {isNameSuspicious && (
                  <div
                    id="buyer-name-suspicious-alert"
                    role="alert"
                    className="mt-2 flex items-start gap-2 rounded-xl border border-amber-500/50 bg-amber-950/50 px-3.5 py-2.5 text-xs font-medium text-amber-200"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <span>
                      Comportamiento sospechoso en la entrada del nombre, por favor ingréselo manualmente y vuelva a intentar.
                    </span>
                  </div>
                )}
                {!isNameSuspicious &&
                  (hasInvalidNameChars ||
                    (showNameStructureError &&
                      form.fullName.length > 0 &&
                      !isNameValid)) && (
                  <p
                    role="alert"
                    className="mt-1.5 text-[11px] font-medium text-rose-400"
                  >
                    {nameValidation.errorMessage ||
                      'Ingresa nombre y apellido usando únicamente letras (sin números ni caracteres especiales).'}
                  </p>
                )}
              </div>

              {/* 2. Cédula y 3. Teléfono (Solo números enteros) */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label
                      htmlFor="buyer-cedula"
                      className="block text-xs font-semibold text-zinc-300"
                    >
                      Cédula de identidad
                    </label>
                    <span className="text-[11px] text-zinc-500">
                      6 a 9 dígitos
                    </span>
                  </div>
                  <div className="flex gap-2">
                    <select
                      aria-label="Tipo de documento"
                      value={form.docPrefix}
                      onChange={(e) =>
                        onChangeForm({
                          ...form,
                          docPrefix: e.target.value as 'V' | 'E',
                        })
                      }
                      className="rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-3 text-sm font-semibold text-white focus:border-violet-500 focus:outline-none"
                    >
                      <option value="V">V</option>
                      <option value="E">E</option>
                    </select>
                    <input
                      id="buyer-cedula"
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]{6,9}"
                      required
                      maxLength={9}
                      autoComplete="off"
                      placeholder="28445892"
                      value={form.cedulaDigits}
                      aria-invalid={isCedulaSuspicious ? 'true' : 'false'}
                      aria-describedby={
                        isCedulaSuspicious
                          ? 'buyer-cedula-suspicious-alert'
                          : undefined
                      }
                      onChange={(e) => {
                        setLocalValidationError(null);
                        const nextDigits = sanitizeDigitsOnly(e.target.value, 9);
                        onFieldChange?.('cedula', nextDigits.length);
                        onChangeForm({
                          ...form,
                          cedulaDigits: nextDigits,
                        });
                      }}
                      onBlur={(e) => {
                        onFieldBlur?.('cedula', e.currentTarget.value.length);
                      }}
                      className={`w-full rounded-xl border bg-zinc-950 px-4 py-3 text-sm text-white placeholder-zinc-500 focus:outline-none ${
                        isCedulaSuspicious
                          ? 'border-amber-500/80 focus:border-amber-400'
                          : form.cedulaDigits.length > 0 && !isCedulaValid
                            ? 'border-amber-500/60 focus:border-amber-400'
                            : 'border-zinc-800 focus:border-violet-500'
                      }`}
                    />
                  </div>
                  {isCedulaSuspicious && (
                    <div
                      id="buyer-cedula-suspicious-alert"
                      role="alert"
                      className="mt-2 flex items-start gap-2 rounded-xl border border-amber-500/50 bg-amber-950/50 px-3.5 py-2.5 text-xs font-medium text-amber-200"
                    >
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                      <span>
                        Comportamiento sospechoso en la entrada de la cédula, por favor ingrésela manualmente y vuelva a intentar.
                      </span>
                    </div>
                  )}
                  {!isCedulaSuspicious &&
                    form.cedulaDigits.length > 0 &&
                    !isCedulaValid && (
                    <p className="mt-1 text-[11px] text-amber-400">
                      Solo números enteros (entre 6 y 9 dígitos).
                    </p>
                  )}
                </div>

                <div>
                  <div className="mb-1.5 flex items-center justify-between">
                    <label
                      htmlFor="buyer-phone"
                      className="block text-xs font-semibold text-zinc-300"
                    >
                      Teléfono celular
                    </label>
                    <span className="text-[11px] text-zinc-500">
                      7 dígitos
                    </span>
                  </div>
                  <div className="flex gap-2">
                    <select
                      aria-label="Operadora telefónica"
                      value={form.phonePrefix}
                      onChange={(e) =>
                        onChangeForm({
                          ...form,
                          phonePrefix: e.target
                            .value as BuyerCheckoutForm['phonePrefix'],
                        })
                      }
                      className="rounded-xl border border-zinc-800 bg-zinc-950 px-2.5 py-3 text-sm font-semibold text-white focus:border-violet-500 focus:outline-none"
                    >
                      <option value="0414">0414</option>
                      <option value="0424">0424</option>
                      <option value="0412">0412</option>
                      <option value="0416">0416</option>
                      <option value="0426">0426</option>
                    </select>
                    <input
                      id="buyer-phone"
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]{7}"
                      required
                      maxLength={7}
                      autoComplete="off"
                      placeholder="5524821"
                      value={form.phoneDigits}
                      aria-invalid={isPhoneSuspicious ? 'true' : 'false'}
                      aria-describedby={
                        isPhoneSuspicious
                          ? 'buyer-phone-suspicious-alert'
                          : undefined
                      }
                      onChange={(e) => {
                        setLocalValidationError(null);
                        const nextPhone = sanitizeDigitsOnly(e.target.value, 7);
                        onFieldChange?.('phone', nextPhone.length);
                        onChangeForm({
                          ...form,
                          phoneDigits: nextPhone,
                        });
                      }}
                      onBlur={(e) => {
                        onFieldBlur?.('phone', e.currentTarget.value.length);
                      }}
                      className={`w-full rounded-xl border bg-zinc-950 px-4 py-3 text-sm text-white placeholder-zinc-500 focus:outline-none ${
                        isPhoneSuspicious
                          ? 'border-amber-500/80 focus:border-amber-400'
                          : form.phoneDigits.length > 0 && !isPhoneValid
                            ? 'border-amber-500/60 focus:border-amber-400'
                            : 'border-zinc-800 focus:border-violet-500'
                      }`}
                    />
                  </div>
                  {isPhoneSuspicious && (
                    <div
                      id="buyer-phone-suspicious-alert"
                      role="alert"
                      className="mt-2 flex items-start gap-2 rounded-xl border border-amber-500/50 bg-amber-950/50 px-3.5 py-2.5 text-xs font-medium text-amber-200"
                    >
                      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                      <span>
                        Comportamiento sospechoso en la entrada del teléfono, por favor ingréselo manualmente y vuelva a intentar.
                      </span>
                    </div>
                  )}
                  {!isPhoneSuspicious &&
                    form.phoneDigits.length > 0 &&
                    !isPhoneValid && (
                    <p className="mt-1 text-[11px] text-amber-400">
                      Ingresa exactamente los 7 dígitos numéricos de tu celular.
                    </p>
                  )}
                </div>
              </div>

              {/* 4. Correo Electrónico (Formato específico usuario@dominio.tld) */}
              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label
                    htmlFor="buyer-email"
                    className="block text-xs font-semibold text-zinc-300"
                  >
                    Correo electrónico (donde recibirás tus entradas)
                  </label>
                  <span className="text-[11px] text-zinc-500">
                    usuario@dominio.com
                  </span>
                </div>
                <input
                  id="buyer-email"
                  type="email"
                  inputMode="email"
                  required
                  maxLength={100}
                  autoComplete="off"
                  placeholder="ejemplo@correo.com"
                  value={form.email}
                  aria-invalid={isEmailSuspicious ? 'true' : 'false'}
                  aria-describedby={
                    isEmailSuspicious
                      ? 'buyer-email-suspicious-alert'
                      : undefined
                  }
                  onChange={(e) => {
                    setLocalValidationError(null);
                    const nextEmail = sanitizeEmailInput(e.target.value, 100);
                    onFieldChange?.('email', nextEmail.length);
                    onChangeForm({
                      ...form,
                      email: nextEmail,
                    });
                  }}
                  onBlur={(e) => {
                    onFieldBlur?.('email', e.currentTarget.value.length);
                  }}
                  className={`w-full rounded-xl border bg-zinc-950 px-4 py-3 text-sm text-white placeholder-zinc-500 focus:outline-none ${
                    isEmailSuspicious
                      ? 'border-amber-500/80 focus:border-amber-400'
                      : form.email.length > 0 && !isEmailValid
                        ? 'border-amber-500/60 focus:border-amber-400'
                        : 'border-zinc-800 focus:border-violet-500'
                  }`}
                />
                {isEmailSuspicious && (
                  <div
                    id="buyer-email-suspicious-alert"
                    role="alert"
                    className="mt-2 flex items-start gap-2 rounded-xl border border-amber-500/50 bg-amber-950/50 px-3.5 py-2.5 text-xs font-medium text-amber-200"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                    <span>
                      Comportamiento sospechoso en la entrada del correo electrónico, por favor ingréselo manualmente y vuelva a intentar.
                    </span>
                  </div>
                )}
                {!isEmailSuspicious &&
                  form.email.length > 0 &&
                  !isEmailValid && (
                  <p className="mt-1 text-[11px] text-amber-400">
                    Formato requerido: usuario@dominio.com (sin espacios ni
                    caracteres inválidos).
                  </p>
                )}
              </div>

              {/* Aviso comercial de pago seguro con QR */}
              <div className="rounded-2xl border border-zinc-800/90 bg-zinc-950/70 p-4">
                <div className="flex items-start gap-3">
                  <QrCode className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
                  <div className="text-xs leading-relaxed text-zinc-300">
                    <span className="font-semibold text-white">
                      Pago Móvil con QR Dinámico:
                    </span>{' '}
                    En el siguiente paso verás el código QR y los datos bancarios
                    para transferir desde tu banco de preferencia. Nunca te
                    pediremos claves bancarias ni números de tarjeta.
                  </div>
                </div>
              </div>

              <button
                type="submit"
                disabled={!isFormValid || isSubmitting || hasAnySuspiciousField}
                className="flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-violet-600 to-emerald-500 px-6 py-4 text-base font-bold text-white shadow-lg shadow-violet-600/20 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isSubmitting ? (
                  <>
                    <Sparkles className="h-5 w-5 animate-spin" />
                    <span>Reservando tus entradas...</span>
                  </>
                ) : (
                  <>
                    <Lock className="h-4 w-4" />
                    <span>Continuar al Pago Móvil (Generar QR)</span>
                  </>
                )}
              </button>
            </form>
          </div>
        </div>

        {/* Columna Derecha: Resumen de Compra */}
        <div className="lg:col-span-5">
          <div className="sticky top-24 rounded-3xl border border-zinc-800 bg-zinc-900/90 p-6 shadow-xl">
            <h2 className="text-sm font-bold uppercase tracking-wider text-zinc-400">
              Resumen de tu compra
            </h2>

            <div className="mt-4 flex gap-3.5 border-b border-zinc-800 pb-4">
              <EventPosterArt
                theme={event.posterTheme}
                emoji={event.posterEmoji}
                category={event.category}
                shortDate={event.shortDateBadge}
                size="mini"
              />
              <div>
                <h3 className="text-base font-bold text-white">
                  {event.title}
                </h3>
                <p className="mt-1 flex items-center gap-1.5 text-xs text-zinc-400">
                  <Calendar className="h-3.5 w-3.5 text-violet-400" />
                  <span>{event.dateLabel}</span>
                </p>
                <p className="mt-0.5 flex items-center gap-1.5 text-xs text-zinc-400">
                  <MapPin className="h-3.5 w-3.5 text-emerald-400" />
                  <span className="line-clamp-1">{event.venue}</span>
                </p>
              </div>
            </div>

            <div className="mt-4 space-y-2.5 text-sm">
              <div className="flex justify-between text-zinc-300">
                <span>
                  {quantity}x Entrada General (${event.priceUsd.toFixed(2)} c/u)
                </span>
                <span className="font-semibold text-white">
                  ${subtotalUsd.toFixed(2)}
                </span>
              </div>
              <div className="flex justify-between text-zinc-400">
                <span>
                  Tarifa de servicio VelozTix: 4.5% + $0.20 por entrada
                </span>
                <span>${serviceFeeUsd.toFixed(2)}</span>
              </div>
              <div className="border-t border-zinc-800 pt-3">
                <div className="flex items-baseline justify-between">
                  <span className="text-sm font-bold text-white">
                    Total a pagar
                  </span>
                  <div className="text-right">
                    <span className="text-xl font-extrabold text-white">
                      ${totalUsd.toFixed(2)} USD
                    </span>
                    <span className="block text-sm font-bold text-emerald-400">
                      Bs.{' '}
                      {totalBs.toLocaleString('es-VE', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </span>
                    <span className="block text-[11px] text-zinc-500">
                      Tasa oficial BCV: Bs.{' '}
                      {activeRateBs.toLocaleString('es-VE', {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}{' '}
                      / USD
                    </span>
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-5 space-y-2 rounded-2xl bg-zinc-950/80 p-3.5 text-xs text-zinc-400">
              <div className="flex items-center gap-2 text-zinc-300">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                <span>Cupos bloqueados por 5 minutos al generar el QR</span>
              </div>
              <div className="flex items-center gap-2 text-zinc-300">
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                <span>Entrega inmediata de código QR de acceso</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
