import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  AlertTriangle,
  Camera,
  CameraOff,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileImage,
  KeyRound,
  Lock,
  QrCode,
  ScanLine,
  ShieldAlert,
  Upload,
  XCircle,
} from 'lucide-react';
import {
  scanMerchantTicketQr,
  TicketScanVerdict,
} from '../services/apiClient';

interface ScanHistoryEntry {
  id: string;
  scannedAtIso: string;
  source: 'archivo' | 'camara' | 'manual';
  verdict: TicketScanVerdict;
}

const GATE_PRESETS = [
  'Puerta Principal',
  'Acceso VIP',
  'Puerta Este',
  'Taquilla Norte',
];

function decodeQrFromCanvasRegion(
  sourceCanvas: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number
): string | null {
  const regionCanvas = document.createElement('canvas');
  regionCanvas.width = Math.max(1, Math.floor(sw));
  regionCanvas.height = Math.max(1, Math.floor(sh));
  const ctx = regionCanvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(
    sourceCanvas,
    sx,
    sy,
    sw,
    sh,
    0,
    0,
    regionCanvas.width,
    regionCanvas.height
  );
  const imageData = ctx.getImageData(
    0,
    0,
    regionCanvas.width,
    regionCanvas.height
  );
  const code = jsQR(imageData.data, imageData.width, imageData.height, {
    inversionAttempts: 'attemptBoth',
  });
  return code?.data?.trim() || null;
}

async function decodeQrFromImageFile(file: File): Promise<string | null> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('No pudimos leer el archivo de imagen.'));
      el.src = objectUrl;
    });

    const maxDim = 1600;
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.drawImage(img, 0, 0, width, height);

    // 1. Intento directo sobre la imagen completa
    const fullImageData = ctx.getImageData(0, 0, width, height);
    const directResult = jsQR(fullImageData.data, width, height, {
      inversionAttempts: 'attemptBoth',
    });
    if (directResult?.data?.trim()) {
      return directResult.data.trim();
    }

    // 2. Respaldo para tarjetas verticales VelozTix PNG (el QR se ubica en la mitad inferior centrada)
    if (height > width) {
      const cropped = decodeQrFromCanvasRegion(
        canvas,
        width * 0.15,
        height * 0.48,
        width * 0.7,
        height * 0.42
      );
      if (cropped) return cropped;
    }

    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

interface TicketQrScannerPanelProps {
  onTicketRedeemed?: () => void;
}

const IR_CAMERA_PATTERN = /\b(ir|infrared|windows\s*hello|depth|hello\s*face|biometric)\b/i;

function isInfraredCameraLabel(label: string): boolean {
  return IR_CAMERA_PATTERN.test(label);
}

function getTrackResolutionInfo(track?: MediaStreamTrack): {
  effectiveWidth: number;
  effectiveHeight: number;
  isLowResOrIr: boolean;
} {
  if (!track) {
    return { effectiveWidth: 0, effectiveHeight: 0, isLowResOrIr: false };
  }
  const settings = track.getSettings?.() ?? {};
  const caps =
    typeof track.getCapabilities === 'function'
      ? (track.getCapabilities() as {
          width?: { max?: number };
          height?: { max?: number };
        })
      : {};
  const curW = Number(settings.width || 0);
  const curH = Number(settings.height || 0);
  const maxW = Number(caps.width?.max || 0);
  const maxH = Number(caps.height?.max || 0);
  const effectiveWidth = Math.max(curW, maxW);
  const effectiveHeight = Math.max(curH, maxH);
  const isLowRes = effectiveWidth > 0 && effectiveWidth <= 640;
  const isSquareLow = curW > 0 && curW === curH && curW <= 640;

  return {
    effectiveWidth,
    effectiveHeight,
    isLowResOrIr:
      isInfraredCameraLabel(track.label || '') || isLowRes || isSquareLow,
  };
}

function pickPreferredRgbCameraId(devices: MediaDeviceInfo[]): string | undefined {
  const valid = devices.filter((d) => d.kind === 'videoinput' && d.deviceId);
  if (valid.length === 0) return undefined;
  const rgb = valid.find((d) => d.label && !isInfraredCameraLabel(d.label));
  return rgb?.deviceId ?? valid[0].deviceId;
}

export const TicketQrScannerPanel: React.FC<TicketQrScannerPanelProps> = ({
  onTicketRedeemed,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const isScanningFrameRef = useRef<boolean>(false);

  const [gateLabel, setGateLabel] = useState<string>('Puerta Principal');
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [isValidating, setIsValidating] = useState<boolean>(false);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<TicketScanVerdict | null>(null);
  const [history, setHistory] = useState<ScanHistoryEntry[]>([]);

  // Cámara web opcional (priorizando sensores RGB estándar)
  const [isCameraActive, setIsCameraActive] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraDevices, setCameraDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('');

  // Contingencia manual colapsable
  const [isManualOpen, setIsManualOpen] = useState<boolean>(false);
  const [manualToken, setManualToken] = useState<string>('');

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setIsCameraActive(false);
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  const executeServerValidation = useCallback(
    async (
      qrToken: string,
      source: 'archivo' | 'camara' | 'manual'
    ): Promise<void> => {
      setIsValidating(true);
      try {
        const result = await scanMerchantTicketQr(qrToken, gateLabel);
        setVerdict(result);
        if (result.outcome === 'ACCESS_GRANTED') {
          onTicketRedeemed?.();
        }
        setHistory((prev) => [
          {
            id: `${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
            scannedAtIso: new Date().toISOString(),
            source,
            verdict: result,
          },
          ...prev.slice(0, 7),
        ]);
      } finally {
        setIsValidating(false);
      }
    },
    [gateLabel, onTicketRedeemed]
  );

  const handleFileSelection = async (file: File | undefined | null) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setVerdict({
        outcome: 'INVALID_OR_REVOKED',
        http_status: 400,
        error_code: 'UNSUPPORTED_FILE',
        message: 'Formato no soportado. Sube una imagen PNG, JPG o WEBP de la entrada.',
      });
      return;
    }

    setSelectedFileName(file.name);
    setIsValidating(true);
    try {
      const decodedToken = await decodeQrFromImageFile(file);
      if (!decodedToken) {
        setVerdict({
          outcome: 'INVALID_OR_REVOKED',
          http_status: 400,
          error_code: 'QR_NOT_DETECTED',
          message:
            'No detectamos un código QR legible en la imagen seleccionada. Verifica que el archivo no esté recortado.',
        });
        return;
      }
      await executeServerValidation(decodedToken, 'archivo');
    } catch (err) {
      setVerdict({
        outcome: 'INVALID_OR_REVOKED',
        http_status: 400,
        error_code: 'IMAGE_DECODE_ERROR',
        message:
          err instanceof Error
            ? err.message
            : 'No pudimos procesar la imagen de entrada.',
      });
    } finally {
      setIsValidating(false);
    }
  };

  const startCameraStream = useCallback(
    async (explicitDeviceId?: string) => {
      setCameraError(null);
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError(
          'Este navegador o contexto no permite acceso a la cámara web. Usa la subida de imagen PNG o el ingreso manual.'
        );
        return;
      }

      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop();
        }
        streamRef.current = null;
      }

      try {
        const preDevices = navigator.mediaDevices.enumerateDevices
          ? await navigator.mediaDevices.enumerateDevices()
          : [];
        const preVideoDevices = preDevices.filter((d) => d.kind === 'videoinput');
        const initialDeviceId =
          explicitDeviceId || pickPreferredRgbCameraId(preVideoDevices);

        let stream = await navigator.mediaDevices.getUserMedia({
          video: initialDeviceId
            ? {
                deviceId: { exact: initialDeviceId },
                width: { ideal: 1280 },
                height: { ideal: 720 },
              }
            : {
                facingMode: { ideal: 'environment' },
                width: { ideal: 1280 },
                height: { ideal: 720 },
              },
          audio: false,
        });

        // Re-enumerar con permisos activos para detectar sensores IR por label o resolución baja (<= 640px)
        if (navigator.mediaDevices.enumerateDevices) {
          const postDevices = await navigator.mediaDevices.enumerateDevices();
          const videoInputs = postDevices.filter((d) => d.kind === 'videoinput');
          setCameraDevices(videoInputs);

          let activeTrack = stream.getVideoTracks()[0];
          let activeInfo = getTrackResolutionInfo(activeTrack);
          const activeDeviceId = activeTrack?.getSettings?.().deviceId || '';

          if (!explicitDeviceId && videoInputs.length >= 2 && activeInfo.isLowResOrIr) {
            const candidates = videoInputs.filter(
              (d) => d.deviceId && d.deviceId !== activeDeviceId && !isInfraredCameraLabel(d.label || '')
            );

            for (const candidate of candidates) {
              try {
                const candidateStream = await navigator.mediaDevices.getUserMedia({
                  video: {
                    deviceId: { exact: candidate.deviceId },
                    width: { ideal: 1280 },
                    height: { ideal: 720 },
                  },
                  audio: false,
                });
                const candidateTrack = candidateStream.getVideoTracks()[0];
                const candidateInfo = getTrackResolutionInfo(candidateTrack);

                if (
                  !candidateInfo.isLowResOrIr ||
                  candidateInfo.effectiveWidth > activeInfo.effectiveWidth
                ) {
                  for (const track of stream.getTracks()) {
                    track.stop();
                  }
                  stream = candidateStream;
                  activeTrack = candidateTrack;
                  activeInfo = candidateInfo;
                  if (!candidateInfo.isLowResOrIr) {
                    break;
                  }
                } else {
                  for (const track of candidateStream.getTracks()) {
                    track.stop();
                  }
                }
              } catch {
                // Continuar con el siguiente dispositivo si alguno está ocupado
              }
            }
          }

          const finalId =
            stream.getVideoTracks()[0]?.getSettings?.().deviceId ||
            initialDeviceId ||
            '';
          setSelectedCameraId(finalId);
        }

        streamRef.current = stream;
        setIsCameraActive(true);

        window.setTimeout(() => {
          const video = videoRef.current;
          if (!video) return;
          video.srcObject = stream;
          void video.play().catch(() => {});

          const scanLoop = () => {
            if (!streamRef.current || !videoRef.current) return;
            const v = videoRef.current;
            if (
              v.readyState === v.HAVE_ENOUGH_DATA &&
              !isScanningFrameRef.current
            ) {
              const canvas =
                cameraCanvasRef.current || document.createElement('canvas');
              cameraCanvasRef.current = canvas;
              canvas.width = v.videoWidth;
              canvas.height = v.videoHeight;
              const ctx = canvas.getContext('2d');
              if (ctx && v.videoWidth > 0 && v.videoHeight > 0) {
                ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
                const imgData = ctx.getImageData(
                  0,
                  0,
                  canvas.width,
                  canvas.height
                );
                const decoded = jsQR(imgData.data, imgData.width, imgData.height, {
                  inversionAttempts: 'attemptBoth',
                });
                if (decoded?.data?.trim()) {
                  isScanningFrameRef.current = true;
                  const token = decoded.data.trim();
                  stopCamera();
                  void executeServerValidation(token, 'camara').finally(() => {
                    isScanningFrameRef.current = false;
                  });
                  return;
                }
              }
            }
            rafRef.current = requestAnimationFrame(scanLoop);
          };

          if (rafRef.current !== null) {
            cancelAnimationFrame(rafRef.current);
          }
          rafRef.current = requestAnimationFrame(scanLoop);
        }, 60);
      } catch (err: any) {
        stopCamera();
        const errName = err?.name || '';
        if (errName === 'NotAllowedError' || errName === 'PermissionDeniedError') {
          setCameraError(
            'Permiso de cámara denegado. Autoriza el acceso o sube directamente el archivo PNG de la entrada.'
          );
        } else if (errName === 'NotFoundError' || errName === 'DevicesNotFoundError') {
          setCameraError(
            'No se detectó cámara disponible en este equipo. Usa la subida de imagen PNG.'
          );
        } else {
          setCameraError(
            'No pudimos inicializar la cámara web. Usa la subida de imagen PNG o el token manual.'
          );
        }
      }
    },
    [executeServerValidation, stopCamera]
  );

  const handleToggleCamera = async () => {
    if (isCameraActive) {
      stopCamera();
      return;
    }
    await startCameraStream(selectedCameraId || undefined);
  };

  const handleChangeCameraDevice = async (nextDeviceId: string) => {
    setSelectedCameraId(nextDeviceId);
    if (isCameraActive) {
      await startCameraStream(nextDeviceId);
    }
  };

  const handleManualSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualToken.trim()) return;
    await executeServerValidation(manualToken, 'manual');
  };

  return (
    <div className="space-y-6">
      {/* Encabezado y Selector de Puerta */}
      <div className="rounded-3xl border border-zinc-800 bg-zinc-900/85 p-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-xs font-bold text-emerald-300">
                <ScanLine className="h-3.5 w-3.5" />
                Control Anti-Replay en Tiempo Real
              </span>
              <span className="inline-flex items-center gap-1 rounded-full border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-[11px] font-semibold text-zinc-400">
                <Lock className="h-3 w-3 text-emerald-400" />
                Zero-PII en QR
              </span>
            </div>
            <h2 className="mt-2.5 text-xl font-extrabold text-white">
              Control de Acceso (Escáner QR en Puerta)
            </h2>
            <p className="mt-1 text-sm text-zinc-400">
              Decodifica el archivo PNG/JPG descargado del boleto o usa la cámara
              web para verificar la firma HMAC-SHA256 y redimir la entrada una
              sola vez.
            </p>
          </div>

          <div className="min-w-[220px]">
            <label
              htmlFor="gate-label-select"
              className="mb-1 block text-xs font-semibold text-zinc-400"
            >
              Punto de Acceso / Puerta
            </label>
            <select
              id="gate-label-select"
              value={gateLabel}
              onChange={(e) => setGateLabel(e.target.value)}
              className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3.5 py-2.5 text-sm font-semibold text-white focus:border-emerald-500 focus:outline-none"
            >
              {GATE_PRESETS.map((preset) => (
                <option key={preset} value={preset}>
                  {preset}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Grid Principal: Subida de PNG + Cámara / Contingencia + Dictamen */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-6">
          {/* Modo Principal: Dropzone / Archivo PNG/JPG */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const file = e.dataTransfer.files?.[0];
              void handleFileSelection(file);
            }}
            className={`rounded-3xl border-2 border-dashed p-6 text-center transition ${
              isDragging
                ? 'border-emerald-400 bg-emerald-500/10'
                : 'border-zinc-700 bg-zinc-900/80 hover:border-violet-500/60'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => {
                const file = e.target.files?.[0];
                void handleFileSelection(file);
                e.target.value = '';
              }}
              className="sr-only"
              aria-label="Subir imagen de entrada QR (PNG, JPG o WEBP)"
            />

            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-violet-500/15 text-violet-300 ring-1 ring-violet-500/30">
              <FileImage className="h-7 w-7" />
            </div>

            <h3 className="mt-3 text-base font-extrabold text-white">
              Subir imagen de entrada (PNG / JPG / WEBP)
            </h3>
            <p className="mt-1 text-xs text-zinc-400">
              Arrastra aquí el archivo{' '}
              <span className="font-mono text-zinc-200">
                Entrada-VelozTix-*.png
              </span>{' '}
              descargado o adjunto en el correo. Se decodifica localmente en tu
              navegador sin subir la imagen.
            </p>

            <button
              type="button"
              disabled={isValidating}
              onClick={() => fileInputRef.current?.click()}
              className="mt-4 inline-flex items-center gap-2 rounded-2xl bg-gradient-to-r from-violet-600 to-emerald-500 px-5 py-3 text-sm font-bold text-white shadow-lg shadow-violet-900/20 transition hover:brightness-110 disabled:opacity-60"
            >
              <Upload className="h-4 w-4" />
              <span>
                {isValidating
                  ? 'Validando en servidor...'
                  : 'Seleccionar imagen de boleto'}
              </span>
            </button>

            {selectedFileName && (
              <p className="mt-3 text-xs text-zinc-400">
                Último archivo:{' '}
                <span className="font-mono text-zinc-200">
                  {selectedFileName}
                </span>
              </p>
            )}
          </div>

          {/* Modo Secundario: Cámara Web Opcional */}
          <div className="rounded-3xl border border-zinc-800 bg-zinc-900/85 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h4 className="text-sm font-bold text-white">
                  Escáner con Cámara Web (Opcional)
                </h4>
                <p className="text-xs text-zinc-400">
                  Escanea directo desde la pantalla del celular del asistente.
                </p>
              </div>
              <button
                type="button"
                onClick={handleToggleCamera}
                className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold transition ${
                  isCameraActive
                    ? 'border border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25'
                    : 'border border-zinc-700 bg-zinc-950 text-zinc-200 hover:border-emerald-500/50 hover:text-white'
                }`}
              >
                {isCameraActive ? (
                  <>
                    <CameraOff className="h-4 w-4" />
                    <span>Detener cámara</span>
                  </>
                ) : (
                  <>
                    <Camera className="h-4 w-4" />
                    <span>Activar cámara web</span>
                  </>
                )}
              </button>
            </div>

            {cameraError && (
              <div
                role="alert"
                className="mt-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200"
              >
                {cameraError}
              </div>
            )}

            {isCameraActive && (
              <div className="mt-4 space-y-2">
                {cameraDevices.length >= 2 && (
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="webcam-device-select"
                      className="text-[11px] font-semibold text-zinc-400"
                    >
                      Cámara activa
                    </label>
                    <select
                      id="webcam-device-select"
                      value={selectedCameraId}
                      onChange={(e) => void handleChangeCameraDevice(e.target.value)}
                      className="max-w-[280px] rounded-lg border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-100 focus:border-emerald-500 focus:outline-none"
                    >
                      {cameraDevices.map((dev, idx) => (
                        <option key={dev.deviceId || idx} value={dev.deviceId}>
                          {`Cámara ${idx + 1}: ${dev.label || 'Webcam'}`}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div className="overflow-hidden rounded-2xl border border-emerald-500/40 bg-zinc-950">
                  <video
                    ref={videoRef}
                    muted
                    playsInline
                    style={{ opacity: 1, filter: 'none', mixBlendMode: 'normal' }}
                    className="aspect-video w-full object-cover opacity-100"
                  />
                  <p className="bg-zinc-950 px-3 py-2 text-center text-[11px] font-medium text-emerald-300">
                    Apunta el código QR frente a la cámara...
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Contingencia Manual Colapsable */}
          <div className="rounded-3xl border border-zinc-800 bg-zinc-900/85 p-4">
            <button
              type="button"
              onClick={() => setIsManualOpen((v) => !v)}
              className="flex w-full items-center justify-between text-left text-xs font-bold text-zinc-300 hover:text-white"
            >
              <span className="inline-flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-violet-400" />
                Contingencia: Pegar token QR manualmente
              </span>
              {isManualOpen ? (
                <ChevronUp className="h-4 w-4" />
              ) : (
                <ChevronDown className="h-4 w-4" />
              )}
            </button>

            {isManualOpen && (
              <form onSubmit={handleManualSubmit} className="mt-3 space-y-2.5">
                <textarea
                  rows={3}
                  value={manualToken}
                  onChange={(e) => setManualToken(e.target.value)}
                  placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
                  className="w-full rounded-xl border border-zinc-700 bg-zinc-950 px-3 py-2 font-mono text-xs text-zinc-100 focus:border-violet-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={isValidating || !manualToken.trim()}
                  className="inline-flex items-center gap-2 rounded-xl bg-white px-4 py-2 text-xs font-extrabold text-zinc-950 hover:bg-zinc-200 disabled:opacity-50"
                >
                  <QrCode className="h-3.5 w-3.5" />
                  <span>Validar token manualmente</span>
                </button>
              </form>
            )}
          </div>
        </div>

        {/* Columna Derecha: Dictamen Visual en Puerta + Historial */}
        <div className="space-y-4 lg:col-span-6">
          <div
            role="status"
            aria-live="polite"
            className="rounded-3xl border border-zinc-800 bg-zinc-900/85 p-6"
          >
            {!verdict ? (
              <div className="flex flex-col items-center justify-center py-12 text-center">
                <div className="flex h-16 w-16 items-center justify-center rounded-full border border-zinc-700 bg-zinc-950 text-zinc-400">
                  <QrCode className="h-8 w-8" />
                </div>
                <h3 className="mt-4 text-lg font-extrabold text-white">
                  Esperando lectura de boleto
                </h3>
                <p className="mt-1 max-w-sm text-xs text-zinc-400">
                  Sube el archivo PNG de la entrada o activa la cámara web para
                  validar autenticidad criptográfica y disponibilidad de acceso.
                </p>
              </div>
            ) : verdict.outcome === 'ACCESS_GRANTED' ? (
              <div className="rounded-2xl border border-emerald-500/40 bg-emerald-500/10 p-5">
                <div className="flex items-center gap-3">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-300">
                    <CheckCircle2 className="h-7 w-7" />
                  </div>
                  <div>
                    <span className="inline-block rounded-full bg-emerald-500 px-2.5 py-0.5 text-[11px] font-extrabold uppercase tracking-wider text-zinc-950">
                      ACCESO PERMITIDO
                    </span>
                    <h3 className="mt-1 text-lg font-extrabold text-white">
                      {verdict.event_name || 'Entrada Verificada'}
                    </h3>
                  </div>
                </div>

                <div className="mt-4 space-y-2 rounded-2xl border border-emerald-500/25 bg-zinc-950/80 p-4 text-xs">
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-400">Cantidad de pases:</span>
                    <span className="font-bold text-emerald-300">
                      {verdict.quantity ?? 1}{' '}
                      {(verdict.quantity ?? 1) === 1 ? 'Pase' : 'Pases'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-400">Titular (enmascarado):</span>
                    <span className="font-mono font-bold text-white">
                      Doc: {verdict.holder_dni_masked || 'V-**.***.***'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-400">Boleto / Orden:</span>
                    <span className="font-mono text-zinc-200">
                      {verdict.ticket_id} · #{verdict.order_id}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-400">Puerta / Hora UTC:</span>
                    <span className="font-mono text-zinc-300">
                      {verdict.redeemed_by_gate} · {verdict.used_at_utc}
                    </span>
                  </div>
                </div>
              </div>
            ) : verdict.outcome === 'ALREADY_USED' ? (
              <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-5">
                <div className="flex items-center gap-3">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-amber-500/20 text-amber-300">
                    <AlertTriangle className="h-7 w-7" />
                  </div>
                  <div>
                    <span className="inline-block rounded-full bg-amber-400 px-2.5 py-0.5 text-[11px] font-extrabold uppercase tracking-wider text-zinc-950">
                      ENTRADA YA UTILIZADA
                    </span>
                    <h3 className="mt-1 text-base font-extrabold text-white">
                      Reingreso bloqueado (Anti-Replay)
                    </h3>
                  </div>
                </div>

                <p className="mt-3 text-xs text-amber-100">{verdict.message}</p>

                <div className="mt-4 space-y-1.5 rounded-2xl border border-amber-500/30 bg-zinc-950/80 p-4 text-xs">
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-400">Primer uso (UTC):</span>
                    <span className="font-mono font-bold text-amber-300">
                      {verdict.used_at_utc || 'No disponible'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-zinc-400">Puerta registrada:</span>
                    <span className="font-semibold text-white">
                      {verdict.redeemed_by_gate || 'Puerta Principal'}
                    </span>
                  </div>
                  {verdict.ticket_id && (
                    <div className="flex justify-between gap-2">
                      <span className="text-zinc-400">Boleto:</span>
                      <span className="font-mono text-zinc-200">
                        {verdict.ticket_id}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-5">
                <div className="flex items-center gap-3">
                  <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-rose-500/20 text-rose-300">
                    {verdict.error_code === 'TICKET_REVOKED' ? (
                      <ShieldAlert className="h-7 w-7" />
                    ) : (
                      <XCircle className="h-7 w-7" />
                    )}
                  </div>
                  <div>
                    <span className="inline-block rounded-full bg-rose-500 px-2.5 py-0.5 text-[11px] font-extrabold uppercase tracking-wider text-white">
                      QR INVÁLIDO / BOLETO REVOCADO
                    </span>
                    <h3 className="mt-1 text-base font-extrabold text-white">
                      Acceso Denegado en Puerta
                    </h3>
                  </div>
                </div>

                <p className="mt-3 text-xs text-rose-100">{verdict.message}</p>

                {(verdict.error_code || verdict.ticket_id) && (
                  <div className="mt-3 rounded-xl border border-rose-500/30 bg-zinc-950/80 px-3.5 py-2.5 font-mono text-[11px] text-rose-200">
                    Código: {verdict.error_code || 'INVALID_TICKET_QR'}
                    {verdict.ticket_id ? ` · Boleto: ${verdict.ticket_id}` : ''}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Registro breve de lecturas de la sesión */}
          {history.length > 0 && (
            <div className="rounded-3xl border border-zinc-800 bg-zinc-900/85 p-5">
              <h4 className="text-xs font-bold uppercase tracking-wider text-zinc-400">
                Lecturas recientes de esta sesión
              </h4>
              <ul className="mt-3 space-y-2">
                {history.map((item) => (
                  <li
                    key={item.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-zinc-800 bg-zinc-950/80 px-3.5 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <span
                        className={`font-bold ${
                          item.verdict.outcome === 'ACCESS_GRANTED'
                            ? 'text-emerald-400'
                            : item.verdict.outcome === 'ALREADY_USED'
                              ? 'text-amber-300'
                              : 'text-rose-400'
                        }`}
                      >
                        {item.verdict.outcome === 'ACCESS_GRANTED'
                          ? 'ACCESO PERMITIDO'
                          : item.verdict.outcome === 'ALREADY_USED'
                            ? 'YA UTILIZADA'
                            : 'INVÁLIDO / REVOCADO'}
                      </span>
                      <span className="ml-2 font-mono text-[11px] text-zinc-400">
                        {item.verdict.ticket_id || item.verdict.error_code || 'QR'}
                      </span>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-zinc-500">
                      {item.source} · {item.scannedAtIso.slice(11, 19)} UTC
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
