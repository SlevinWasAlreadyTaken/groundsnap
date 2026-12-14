/** SQLite storage via Node's built-in node:sqlite (no native build step). Postgres can come later behind the same ports. */
import { DatabaseSync } from "node:sqlite";
import type { CalendarEvent, SourceId, TimeWindow } from "../../core/model.js";
import type { AuditEntry, AuditLog, EventRepository } from "../../core/ports.js";

export function openDatabase(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS events (
      source_id TEXT NOT NULL,
      uid       TEXT NOT NULL,
      title     TEXT NOT NULL,
      start_ms  INTEGER NOT NULL,
      end_ms    INTEGER NOT NULL,
      all_day   INTEGER NOT NULL,
      location  TEXT
    );
    CREATE INDEX IF NOT EXISTS events_range ON events (start_ms, end_ms);
    CREATE TABLE IF NOT EXISTS audit_log (
      id        INTEGER PRIMARY KEY AUTOINCREMENT,
      at_ms     INTEGER NOT NULL,
      client_id TEXT NOT NULL,
      action    TEXT NOT NULL,
      detail    TEXT
    );
  `);
  return db;
}

interface EventRow {
  source_id: string;
  uid: string;
  title: string;
  start_ms: number;
  end_ms: number;
  all_day: number;
  location: string | null;
}

export class SqliteEventRepository implements EventRepository {
  constructor(private readonly db: DatabaseSync) {}

  async replaceSourceEvents(sourceId: SourceId, window: TimeWindow, events: CalendarEvent[]): Promise<void> {
    const del = this.db.prepare("DELETE FROM events WHERE source_id = ? AND start_ms < ? AND end_ms > ?");
    const ins = this.db.prepare(
      "INSERT INTO events (source_id, uid, title, start_ms, end_ms, all_day, location) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    this.db.exec("BEGIN");
    try {
      del.run(sourceId, window.to.getTime(), window.from.getTime());
      for (const e of events) {
        ins.run(sourceId, e.uid, e.title, e.start.getTime(), e.end.getTime(), e.allDay ? 1 : 0, e.location ?? null);
      }
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  async findOverlapping(window: TimeWindow): Promise<CalendarEvent[]> {
    const rows = this.db
      .prepare("SELECT * FROM events WHERE start_ms < ? AND end_ms > ? ORDER BY start_ms")
      .all(window.to.getTime(), window.from.getTime()) as unknown as EventRow[];
    return rows.map((r) => ({
      sourceId: r.source_id,
      uid: r.uid,
      title: r.title,
      start: new Date(r.start_ms),
      end: new Date(r.end_ms),
      allDay: r.all_day === 1,
      ...(r.location ? { location: r.location } : {}),
    }));
  }
}

export class SqliteAuditLog implements AuditLog {
  constructor(private readonly db: DatabaseSync) {}

  async record(entry: AuditEntry): Promise<void> {
    this.db
      .prepare("INSERT INTO audit_log (at_ms, client_id, action, detail) VALUES (?, ?, ?, ?)")
      .run(entry.at.getTime(), entry.clientId, entry.action, entry.detail ? JSON.stringify(entry.detail) : null);
  }

  async recent(limit: number): Promise<AuditEntry[]> {
    const rows = this.db
      .prepare("SELECT at_ms, client_id, action, detail FROM audit_log ORDER BY id DESC LIMIT ?")
      .all(limit) as unknown as { at_ms: number; client_id: string; action: string; detail: string | null }[];
    return rows.map((r) => ({
      at: new Date(r.at_ms),
      clientId: r.client_id,
      action: r.action,
      ...(r.detail ? { detail: JSON.parse(r.detail) as Record<string, unknown> } : {}),
    }));
  }
}
