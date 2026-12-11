import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { SCHEMA_SQL } from './schema.sql.js';

export type AppDatabase = DatabaseSync;

export function ensureVaultFullNameColumn(db: DatabaseSync): void {
  const columns = db
    .prepare('PRAGMA table_info(BUYERS_PII_VAULT)')
    .all() as Array<{ name?: string }>;
  if (columns.length === 0) {
    return;
  }
  const hasFullName = columns.some((col) => col.name === 'encrypted_full_name');
  if (!hasFullName) {
    db.exec('ALTER TABLE BUYERS_PII_VAULT ADD COLUMN encrypted_full_name TEXT;');
  }
}

export function ensureTicketRedemptionColumns(db: DatabaseSync): void {
  const columns = db
    .prepare('PRAGMA table_info(TICKETS)')
    .all() as Array<{ name?: string }>;
  if (columns.length === 0) {
    return;
  }
  if (!columns.some((col) => col.name === 'used_at_utc')) {
    db.exec('ALTER TABLE TICKETS ADD COLUMN used_at_utc TEXT;');
  }
  if (!columns.some((col) => col.name === 'redeemed_by_gate')) {
    db.exec('ALTER TABLE TICKETS ADD COLUMN redeemed_by_gate TEXT;');
  }
}

export function ensureAuditLedgerEventTypes(db: DatabaseSync): void {
  const row = db
    .prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'AUDIT_LEDGER'"
    )
    .get() as { sql?: string } | undefined;

  if (
    !row?.sql ||
    (row.sql.includes("'TICKET_EMAIL_DISPATCHED'") &&
      row.sql.includes("'TICKET_REDEEMED'") &&
      row.sql.includes("'TICKET_REPLAY_BLOCKED'") &&
      row.sql.includes("'TICKET_REVOKED_SCAN_ATTEMPT'"))
  ) {
    return;
  }

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec('BEGIN IMMEDIATE;');
  try {
    db.exec(`
      DROP TRIGGER IF EXISTS trg_audit_ledger_no_update;
      DROP TRIGGER IF EXISTS trg_audit_ledger_no_delete;

      CREATE TABLE AUDIT_LEDGER_NEW (
        audit_trace_id TEXT PRIMARY KEY,
        order_id TEXT REFERENCES ORDERS(order_id),
        session_id TEXT NOT NULL REFERENCES TELEMETRY_SESSIONS(session_id),
        customer_hash TEXT NOT NULL,
        event_type TEXT NOT NULL CHECK (event_type IN ('REJECT_BOT', 'AUTHORIZED', 'CAPTURED', 'REVERSED', 'RECONCILED', 'ANOMALY', 'TICKET_EMAIL_DISPATCHED', 'TICKET_REDEEMED', 'TICKET_REPLAY_BLOCKED', 'TICKET_REVOKED_SCAN_ATTEMPT')),
        mti_code TEXT NOT NULL,
        de11_stan TEXT NOT NULL,
        de37_rrn TEXT NOT NULL,
        de39_response_code TEXT NOT NULL,
        metadata_snapshot TEXT NOT NULL,
        created_at_utc TEXT NOT NULL
      );

      INSERT INTO AUDIT_LEDGER_NEW (
        audit_trace_id, order_id, session_id, customer_hash, event_type,
        mti_code, de11_stan, de37_rrn, de39_response_code, metadata_snapshot,
        created_at_utc
      )
      SELECT
        audit_trace_id, order_id, session_id, customer_hash, event_type,
        mti_code, de11_stan, de37_rrn, de39_response_code, metadata_snapshot,
        created_at_utc
      FROM AUDIT_LEDGER;

      DROP TABLE AUDIT_LEDGER;
      ALTER TABLE AUDIT_LEDGER_NEW RENAME TO AUDIT_LEDGER;

      CREATE TRIGGER IF NOT EXISTS trg_audit_ledger_no_update
      BEFORE UPDATE ON AUDIT_LEDGER
      BEGIN
        SELECT RAISE(ABORT, 'AUDIT_LEDGER is immutable: updates prohibited by SUDEBAN Res. 641.10 / Res. 001-21');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_audit_ledger_no_delete
      BEFORE DELETE ON AUDIT_LEDGER
      BEGIN
        SELECT RAISE(ABORT, 'AUDIT_LEDGER is immutable: deletes prohibited by SUDEBAN Res. 641.10 / Res. 001-21');
      END;

      CREATE INDEX IF NOT EXISTS idx_audit_order ON AUDIT_LEDGER(order_id);
    `);
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
}

export function createDatabaseConnection(dbPath: string = ':memory:'): DatabaseSync {
  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  if (dbPath !== ':memory:') {
    try {
      db.exec('PRAGMA journal_mode = WAL;');
    } catch {
      // WAL pragma might be ignored in some environments
    }
  }

  db.exec(SCHEMA_SQL);
  ensureVaultFullNameColumn(db);
  ensureTicketRedemptionColumns(db);
  ensureAuditLedgerEventTypes(db);
  return db;
}
