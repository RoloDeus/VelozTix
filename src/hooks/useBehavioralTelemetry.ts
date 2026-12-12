import { useCallback, useEffect, useRef, useState } from 'react';
import { BehavioralTelemetryVector } from '../types/veloztix';
import { generateDeviceFingerprint } from '../utils/privacyCrypto';

export type TelemetryFieldName = 'full_name' | 'cedula' | 'phone' | 'email';

export type SuspiciousFieldsState = Record<TelemetryFieldName, boolean>;

function createEmptySuspiciousFields(): SuspiciousFieldsState {
  return {
    full_name: false,
    cedula: false,
    phone: false,
    email: false,
  };
}

interface FieldBehaviorTracker {
  firstFocusAt: number | null;
  firstInputAt: number | null;
  lastKeyAt: number | null;
  interKeyIntervals: number[];
  organicKeystrokes: number;
  pendingKeystrokesSinceChange: number;
  pasted: boolean;
  suddenBurst: boolean;
  lastValueLength: number;
  awaitingManualReentry: boolean;
  manualReentryKeystrokes: number;
}

function createFieldTracker(): FieldBehaviorTracker {
  return {
    firstFocusAt: null,
    firstInputAt: null,
    lastKeyAt: null,
    interKeyIntervals: [],
    organicKeystrokes: 0,
    pendingKeystrokesSinceChange: 0,
    pasted: false,
    suddenBurst: false,
    lastValueLength: 0,
    awaitingManualReentry: false,
    manualReentryKeystrokes: 0,
  };
}

function createEmptyFieldTrackers(): Record<TelemetryFieldName, FieldBehaviorTracker> {
  return {
    full_name: createFieldTracker(),
    cedula: createFieldTracker(),
    phone: createFieldTracker(),
    email: createFieldTracker(),
  };
}

const MIN_HUMAN_AVG_INTER_KEY_MS = 25;
const MIN_HUMAN_FILL_TIME_MS = 350;
const MIN_LENGTH_FOR_SPEED_CHECK = 6;
const BURST_CHAR_THRESHOLD = 4;
const MANUAL_RECOVERY_KEYSTROKES = 3;

function createSessionId(): string {
  const rand = Math.random().toString(36).substring(2, 10);
  return `ses_${Date.now().toString(36)}_${rand}`;
}

export interface UseBehavioralTelemetryReturn {
  recordFieldFocus: (field?: TelemetryFieldName) => void;
  recordFieldKeyDown: (key: string, field?: TelemetryFieldName) => void;
  recordFieldPaste: (field?: TelemetryFieldName) => void;
  recordFieldChange: (field: TelemetryFieldName, valueLength: number) => void;
  recordFieldBlur: (field: TelemetryFieldName, valueLength: number) => void;
  suspiciousFields: SuspiciousFieldsState;
  clearFieldSuspicion: (field: TelemetryFieldName) => void;
  captureSnapshot: () => BehavioralTelemetryVector;
  resetSessionTelemetry: () => void;
}

/**
 * Hook de telemetría conductual ejecutándose silenciosamente en segundo plano.
 * Instrumenta dwell_time, scroll_depth, keystroke_dynamics, tab_switch y puntero
 * sin mostrar elementos técnicos en la interfaz del comprador.
 */
export function useBehavioralTelemetry(): UseBehavioralTelemetryReturn {
  const sessionIdRef = useRef<string>(createSessionId());
  const deviceFingerprintRef = useRef<string>('dfp_pending');

  const dwellTimeMsRef = useRef<number>(0);
  const scrollDepthPctRef = useRef<number>(0);
  const firstCheckoutFocusRef = useRef<number | null>(null);
  const lastKeyTimestampRef = useRef<number | null>(null);
  const interKeyIntervalsRef = useRef<number[]>([]);
  const copyPasteFlagRef = useRef<boolean>(false);
  const pasteEventsCountRef = useRef<number>(0);
  const keystrokesCountRef = useRef<number>(0);
  const backspaceCorrectionsRef = useRef<number>(0);
  const tabSwitchCountRef = useRef<number>(0);
  const pointerEventsCountRef = useRef<number>(0);
  const interactionSpeedRef = useRef<number>(0);

  const [suspiciousFields, setSuspiciousFields] = useState<SuspiciousFieldsState>(
    createEmptySuspiciousFields
  );
  const fieldTrackersRef = useRef<Record<TelemetryFieldName, FieldBehaviorTracker>>(
    createEmptyFieldTrackers()
  );

  const lastActiveTickRef = useRef<number>(performance.now());
  const lastTabSwitchTimeRef = useRef<number>(0);
  const lastPointerSampleRef = useRef<{ x: number; y: number; t: number } | null>(
    null
  );
  const pointerPathRef = useRef<Array<{ x: number; y: number }>>([]);

  useEffect(() => {
    generateDeviceFingerprint().then((fp) => {
      deviceFingerprintRef.current = fp;
    });
  }, []);

  // 1. Dwell time en segundo plano
  useEffect(() => {
    lastActiveTickRef.current = performance.now();
    const timer = window.setInterval(() => {
      const now = performance.now();
      const delta = Math.round(now - lastActiveTickRef.current);
      lastActiveTickRef.current = now;
      if (document.visibilityState === 'visible') {
        dwellTimeMsRef.current += Math.min(delta, 300);
      }
    }, 200);
    return () => window.clearInterval(timer);
  }, []);

  // 2. Scroll depth máximo (0% - 100%)
  useEffect(() => {
    const updateScroll = () => {
      const scrollTop =
        window.scrollY || document.documentElement.scrollTop || 0;
      const viewportHeight =
        window.innerHeight || document.documentElement.clientHeight || 1;
      const docHeight = Math.max(
        document.body.scrollHeight,
        document.documentElement.scrollHeight,
        1
      );

      if (docHeight <= viewportHeight + 24) {
        scrollDepthPctRef.current = Math.max(scrollDepthPctRef.current, 70);
        return;
      }

      const pct = Math.min(
        100,
        Math.max(0, Math.round((scrollTop / (docHeight - viewportHeight)) * 100))
      );
      scrollDepthPctRef.current = Math.max(scrollDepthPctRef.current, pct);
    };

    window.addEventListener('scroll', updateScroll, { passive: true });
    window.addEventListener('wheel', updateScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', updateScroll);
      window.removeEventListener('wheel', updateScroll);
    };
  }, []);

  // 3. Cambios de pestaña / foco
  useEffect(() => {
    const registerSwitch = () => {
      const now = Date.now();
      if (now - lastTabSwitchTimeRef.current > 650) {
        lastTabSwitchTimeRef.current = now;
        tabSwitchCountRef.current += 1;
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') registerSwitch();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('blur', registerSwitch);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('blur', registerSwitch);
    };
  }, []);

  // 4. Interacción de puntero / touch
  useEffect(() => {
    let lastMove = 0;
    const onPointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastMove < 80) return;
      lastMove = now;
      pointerEventsCountRef.current += 1;

      if (lastPointerSampleRef.current) {
        const dx = e.clientX - lastPointerSampleRef.current.x;
        const dy = e.clientY - lastPointerSampleRef.current.y;
        const dtSec = Math.max(0.02, (now - lastPointerSampleRef.current.t) / 1000);
        const speed = Math.round(Math.hypot(dx, dy) / dtSec);
        if (speed > 0 && speed < 6000) {
          interactionSpeedRef.current =
            interactionSpeedRef.current === 0
              ? speed
              : Math.round(interactionSpeedRef.current * 0.7 + speed * 0.3);
        }
      }
      lastPointerSampleRef.current = { x: e.clientX, y: e.clientY, t: now };
      pointerPathRef.current.push({ x: e.clientX, y: e.clientY });
      if (pointerPathRef.current.length > 120) {
        pointerPathRef.current.shift();
      }
    };

    const onPointerDown = () => {
      pointerEventsCountRef.current += 1;
    };

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, []);

  const clearFieldSuspicion = useCallback((field: TelemetryFieldName) => {
    fieldTrackersRef.current[field] = createFieldTracker();
    setSuspiciousFields((prev) => (prev[field] ? { ...prev, [field]: false } : prev));
  }, []);

  const flagFieldSuspicious = useCallback((field: TelemetryFieldName) => {
    const tracker = fieldTrackersRef.current[field];
    tracker.awaitingManualReentry = true;
    tracker.manualReentryKeystrokes = 0;
    setSuspiciousFields((prev) => (prev[field] ? prev : { ...prev, [field]: true }));
  }, []);

  const recordFieldFocus = useCallback((field?: TelemetryFieldName) => {
    const now = performance.now();
    if (firstCheckoutFocusRef.current === null) {
      firstCheckoutFocusRef.current = now;
    }
    if (field) {
      const tracker = fieldTrackersRef.current[field];
      if (tracker.firstFocusAt === null) {
        tracker.firstFocusAt = now;
      }
    }
  }, []);

  const recordFieldKeyDown = useCallback(
    (key: string, field?: TelemetryFieldName) => {
      const now = performance.now();
      if (firstCheckoutFocusRef.current === null) {
        firstCheckoutFocusRef.current = now;
      }

      if (key === 'Backspace' || key === 'Delete') {
        backspaceCorrectionsRef.current += 1;
      }

      if (key.length === 1 || key === 'Backspace') {
        keystrokesCountRef.current += 1;
        if (lastKeyTimestampRef.current !== null) {
          const diff = now - lastKeyTimestampRef.current;
          if (diff > 1 && diff < 3500) {
            interKeyIntervalsRef.current.push(diff);
          }
        }
        lastKeyTimestampRef.current = now;
      }

      if (field) {
        const tracker = fieldTrackersRef.current[field];
        if (tracker.firstFocusAt === null) {
          tracker.firstFocusAt = now;
        }
        if (key.length === 1) {
          if (tracker.firstInputAt === null) {
            tracker.firstInputAt = now;
          }
          tracker.organicKeystrokes += 1;
          tracker.pendingKeystrokesSinceChange += 1;

          let isOrganicInterval = true;
          if (tracker.lastKeyAt !== null) {
            const fieldDiff = now - tracker.lastKeyAt;
            if (fieldDiff > 1 && fieldDiff < 3500) {
              tracker.interKeyIntervals.push(fieldDiff);
            }
            if (fieldDiff < MIN_HUMAN_AVG_INTER_KEY_MS) {
              isOrganicInterval = false;
            }
          }
          tracker.lastKeyAt = now;

          if (tracker.awaitingManualReentry && isOrganicInterval) {
            tracker.manualReentryKeystrokes += 1;
          }
        }
      }
    },
    []
  );

  const recordFieldPaste = useCallback(
    (field?: TelemetryFieldName) => {
      if (firstCheckoutFocusRef.current === null) {
        firstCheckoutFocusRef.current = performance.now();
      }
      copyPasteFlagRef.current = true;
      pasteEventsCountRef.current += 1;

      if (field) {
        const tracker = fieldTrackersRef.current[field];
        tracker.pasted = true;
        flagFieldSuspicious(field);
      }
    },
    [flagFieldSuspicious]
  );

  const recordFieldChange = useCallback(
    (field: TelemetryFieldName, valueLength: number) => {
      const tracker = fieldTrackersRef.current[field];
      const delta = valueLength - tracker.lastValueLength;

      if (valueLength === 0 || (delta <= -3 && valueLength <= 2)) {
        const wasAwaiting = tracker.awaitingManualReentry;
        const fresh = createFieldTracker();
        fresh.awaitingManualReentry = wasAwaiting;
        if (valueLength > 0) {
          fresh.lastValueLength = valueLength;
          fresh.organicKeystrokes = 1;
          fresh.manualReentryKeystrokes = wasAwaiting ? 1 : 0;
          fresh.firstInputAt = performance.now();
          fresh.lastKeyAt = fresh.firstInputAt;
        }
        fieldTrackersRef.current[field] = fresh;
        return;
      }

      if (delta >= BURST_CHAR_THRESHOLD && delta > tracker.pendingKeystrokesSinceChange + 2) {
        tracker.suddenBurst = true;
      }

      tracker.pendingKeystrokesSinceChange = 0;
      tracker.lastValueLength = valueLength;

      if (
        tracker.awaitingManualReentry &&
        !tracker.pasted &&
        !tracker.suddenBurst &&
        tracker.manualReentryKeystrokes >= MANUAL_RECOVERY_KEYSTROKES &&
        valueLength >= MANUAL_RECOVERY_KEYSTROKES
      ) {
        tracker.awaitingManualReentry = false;
        setSuspiciousFields((prev) => (prev[field] ? { ...prev, [field]: false } : prev));
      }
    },
    []
  );

  const recordFieldBlur = useCallback(
    (field: TelemetryFieldName, valueLength: number) => {
      if (valueLength <= 0) return;

      const tracker = fieldTrackersRef.current[field];
      const now = performance.now();
      const intervals = tracker.interKeyIntervals;
      const avgInterKey =
        intervals.length > 0
          ? intervals.reduce((sum, item) => sum + item, 0) / intervals.length
          : null;
      const fillTimeMs =
        tracker.firstInputAt !== null ? now - tracker.firstInputAt : 0;

      const hasNoOrganicTyping =
        valueLength >= BURST_CHAR_THRESHOLD && tracker.organicKeystrokes <= 1;
      const hasInhumanCadence =
        intervals.length >= 3 &&
        avgInterKey !== null &&
        avgInterKey < MIN_HUMAN_AVG_INTER_KEY_MS;
      const hasInhumanFillTime =
        valueLength >= MIN_LENGTH_FOR_SPEED_CHECK &&
        tracker.organicKeystrokes > 0 &&
        fillTimeMs < MIN_HUMAN_FILL_TIME_MS;

      if (
        tracker.pasted ||
        tracker.suddenBurst ||
        hasNoOrganicTyping ||
        hasInhumanCadence ||
        hasInhumanFillTime
      ) {
        flagFieldSuspicious(field);
      }
    },
    [flagFieldSuspicious]
  );

  const captureSnapshot = useCallback((): BehavioralTelemetryVector => {
    const intervals = interKeyIntervalsRef.current;
    const avgInterKey =
      intervals.length > 0
        ? Math.round(intervals.reduce((a, b) => a + b, 0) / intervals.length)
        : 0;

    const checkoutFillTime =
      firstCheckoutFocusRef.current !== null
        ? Math.max(1, Math.round(performance.now() - firstCheckoutFocusRef.current))
        : 0;

    // Índice real de linealidad del cursor: distancia euclidiana inicio-fin / longitud total del recorrido
    const path = pointerPathRef.current;
    let cursorLinearityIndex = 0.82;
    if (path.length >= 2) {
      const first = path[0];
      const last = path[path.length - 1];
      const directDist = Math.hypot(last.x - first.x, last.y - first.y);
      let totalPath = 0;
      for (let i = 1; i < path.length; i += 1) {
        totalPath += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y);
      }
      if (totalPath >= 1) {
        cursorLinearityIndex = Number(
          Math.min(1, Math.max(0, directDist / totalPath)).toFixed(4)
        );
      }
    }

    return {
      session_id: sessionIdRef.current,
      dwell_time_ms: dwellTimeMsRef.current,
      scroll_depth_pct: scrollDepthPctRef.current,
      keystroke_dynamics: {
        avg_inter_key_ms: avgInterKey,
        checkout_fill_time_ms: checkoutFillTime,
        copy_paste_flag: copyPasteFlagRef.current,
        paste_events_count: pasteEventsCountRef.current,
        keystrokes_count: keystrokesCountRef.current,
        backspace_corrections: backspaceCorrectionsRef.current,
      },
      tab_switch_count: tabSwitchCountRef.current,
      pointer_events_count: pointerEventsCountRef.current,
      cursor_linearity_index: cursorLinearityIndex,
      interaction_speed: interactionSpeedRef.current,
      device_fingerprint: deviceFingerprintRef.current,
    };
  }, []);

  const resetSessionTelemetry = useCallback(() => {
    sessionIdRef.current = createSessionId();
    firstCheckoutFocusRef.current = null;
    lastKeyTimestampRef.current = null;
    interKeyIntervalsRef.current = [];
    copyPasteFlagRef.current = false;
    pasteEventsCountRef.current = 0;
    keystrokesCountRef.current = 0;
    backspaceCorrectionsRef.current = 0;
    pointerPathRef.current = [];
    fieldTrackersRef.current = createEmptyFieldTrackers();
    setSuspiciousFields(createEmptySuspiciousFields());
  }, []);

  return {
    recordFieldFocus,
    recordFieldKeyDown,
    recordFieldPaste,
    recordFieldChange,
    recordFieldBlur,
    suspiciousFields,
    clearFieldSuspicion,
    captureSnapshot,
    resetSessionTelemetry,
  };
}
