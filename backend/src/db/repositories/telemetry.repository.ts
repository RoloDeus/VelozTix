import { DatabaseSync } from 'node:sqlite';
import {
  AiTelemetryEventRecord,
  TelemetrySession,
} from '../../types/domain.js';
import { mapRow } from '../helpers.js';

export class TelemetryRepository {
  constructor(private db: DatabaseSync) {}

  findById(sessionId: string): TelemetrySession | null {
    const stmt = this.db.prepare(
      'SELECT * FROM TELEMETRY_SESSIONS WHERE session_id = ?'
    );
    return mapRow<TelemetrySession>(stmt.get(sessionId));
  }

  findAll(): TelemetrySession[] {
    const stmt = this.db.prepare(
      'SELECT * FROM TELEMETRY_SESSIONS ORDER BY evaluated_at DESC'
    );
    return stmt.all() as unknown as TelemetrySession[];
  }

  insert(session: TelemetrySession): void {
    const stmt = this.db.prepare(`
      INSERT INTO TELEMETRY_SESSIONS (
        session_id, customer_hash, event_id, dwell_time, scroll_depth,
        checkout_fill_time_ms, avg_flight_time_ms, cursor_linearity_index,
        copy_paste_flag, tab_switch_count, device_fingerprint, risk_score,
        verdict, profile_tag, inference_latency_ms, evaluated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      session.session_id,
      session.customer_hash,
      session.event_id,
      session.dwell_time,
      session.scroll_depth,
      session.checkout_fill_time_ms,
      session.avg_flight_time_ms,
      session.cursor_linearity_index,
      session.copy_paste_flag,
      session.tab_switch_count,
      session.device_fingerprint,
      session.risk_score,
      session.verdict,
      session.profile_tag,
      session.inference_latency_ms,
      session.evaluated_at
    );
  }

  /**
   * Persiste la salida comercial anonimizada del motor de IA en AI_TELEMETRY_EVENTS (Zero PII).
   */
  insertAiEvent(event: AiTelemetryEventRecord): void {
    const stmt = this.db.prepare(`
      INSERT INTO AI_TELEMETRY_EVENTS (
        eval_id, session_id, customer_hash, event_id, requested_quantity,
        risk_score, verdict, profile_tag, inference_latency_ms, evaluated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    stmt.run(
      event.eval_id,
      event.session_id,
      event.customer_hash,
      event.event_id,
      event.requested_quantity,
      event.risk_score,
      event.verdict,
      event.profile_tag,
      event.inference_latency_ms,
      event.evaluated_at
    );
  }

  findAllAiEvents(): AiTelemetryEventRecord[] {
    const stmt = this.db.prepare(
      'SELECT * FROM AI_TELEMETRY_EVENTS ORDER BY evaluated_at DESC'
    );
    const rows = stmt.all();
    return rows.map((r) => mapRow<AiTelemetryEventRecord>(r)!);
  }
}
