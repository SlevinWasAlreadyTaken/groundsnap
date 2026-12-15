/** FeedRepository adapters: SQLite for the server, in-memory for tests. */
import type { DatabaseSync } from "node:sqlite";
import type { FeedChanges, FeedItem, FeedQuery, FeedRepository, FeedSyncState, StoredFeedItem } from "../../core/feeds.js";

function matches(item: StoredFeedItem, q: FeedQuery): boolean {
  if (q.sourceIds && !q.sourceIds.includes(item.sourceId)) return false;
  if (q.kinds && !q.kinds.includes(item.kind)) return false;
  if (q.publishedSince && !(item.publishedAt && item.publishedAt >= q.publishedSince)) return false;
  if (q.startsBetween && !(item.startsAt && item.startsAt >= q.startsBetween.from && item.startsAt < q.startsBetween.to)) {
    return false;
  }
  return true;
}

/** Upcoming items by start time; otherwise newest first. */
function order(a: StoredFeedItem, b: StoredFeedItem, q: FeedQuery): number {
  if (q.startsBetween) return (a.startsAt?.getTime() ?? 0) - (b.startsAt?.getTime() ?? 0);
  const ta = a.publishedAt?.getTime() ?? a.startsAt?.getTime() ?? 0;
  const tb = b.publishedAt?.getTime() ?? b.startsAt?.getTime() ?? 0;
  return tb - ta;
}

export class InMemoryFeedRepository implements FeedRepository {
  private readonly items = new Map<string, StoredFeedItem[]>();
  private readonly states = new Map<string, FeedSyncState>();

  async replaceItems(sourceId: string, items: FeedItem[], at: Date) {
    this.items.set(sourceId, items.map((i) => ({ ...i, sourceId })));
    this.states.set(sourceId, { sourceId, lastSuccessAt: at, lastAttemptAt: at, lastError: null, itemCount: items.length });
  }
  async applyChanges(sourceId: string, changes: FeedChanges, at: Date) {
    const drop = new Set([...changes.remove, ...changes.upsert.map((i) => i.id)]);
    const kept = (this.items.get(sourceId) ?? []).filter((i) => !drop.has(i.id));
    const next = [...kept, ...changes.upsert.map((i) => ({ ...i, sourceId }))];
    this.items.set(sourceId, next);
    // A push is not a pull: keep lastAttemptAt so the scheduled resync still happens.
    const prev = this.states.get(sourceId);
    this.states.set(sourceId, {
      sourceId,
      lastSuccessAt: at,
      lastAttemptAt: prev?.lastAttemptAt ?? null,
      lastError: prev?.lastError ?? null,
      itemCount: next.length,
    });
  }
  async recordFailure(sourceId: string, error: string, at: Date) {
    const prev = this.states.get(sourceId);
    this.states.set(sourceId, {
      sourceId,
      lastSuccessAt: prev?.lastSuccessAt ?? null,
      lastAttemptAt: at,
      lastError: error,
      itemCount: prev?.itemCount ?? 0,
    });
  }
  async query(q: FeedQuery) {
    const all = [...this.items.values()].flat().filter((i) => matches(i, q));
    return all.sort((a, b) => order(a, b, q)).slice(0, q.limit ?? 50);
  }
  async syncState(sourceId: string) {
    return this.states.get(sourceId);
  }
}

interface ItemRow {
  source_id: string;
  item: string;
}

export class SqliteFeedRepository implements FeedRepository {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS feed_items (
        source_id    TEXT NOT NULL,
        item_id      TEXT NOT NULL,
        kind         TEXT NOT NULL,
        published_ms INTEGER,
        starts_ms    INTEGER,
        item         TEXT NOT NULL,
        PRIMARY KEY (source_id, item_id)
      );
      CREATE INDEX IF NOT EXISTS feed_items_published ON feed_items (published_ms);
      CREATE INDEX IF NOT EXISTS feed_items_starts ON feed_items (starts_ms);
      CREATE TABLE IF NOT EXISTS feed_sync (
        source_id   TEXT PRIMARY KEY,
        success_ms  INTEGER,
        attempt_ms  INTEGER,
        error       TEXT,
        item_count  INTEGER NOT NULL DEFAULT 0
      );
    `);
  }

  async replaceItems(sourceId: string, items: FeedItem[], at: Date): Promise<void> {
    const ins = this.db.prepare(
      "INSERT OR REPLACE INTO feed_items (source_id, item_id, kind, published_ms, starts_ms, item) VALUES (?, ?, ?, ?, ?, ?)",
    );
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM feed_items WHERE source_id = ?").run(sourceId);
      for (const i of items) {
        ins.run(sourceId, i.id, i.kind, i.publishedAt?.getTime() ?? null, i.startsAt?.getTime() ?? null, JSON.stringify(i));
      }
      this.db
        .prepare(
          `INSERT INTO feed_sync (source_id, success_ms, attempt_ms, error, item_count) VALUES (?, ?, ?, NULL, ?)
           ON CONFLICT(source_id) DO UPDATE SET success_ms = excluded.success_ms, attempt_ms = excluded.attempt_ms,
             error = NULL, item_count = excluded.item_count`,
        )
        .run(sourceId, at.getTime(), at.getTime(), items.length);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  async applyChanges(sourceId: string, changes: FeedChanges, at: Date): Promise<void> {
    const ins = this.db.prepare(
      "INSERT OR REPLACE INTO feed_items (source_id, item_id, kind, published_ms, starts_ms, item) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const del = this.db.prepare("DELETE FROM feed_items WHERE source_id = ? AND item_id = ?");
    this.db.exec("BEGIN");
    try {
      for (const id of changes.remove) del.run(sourceId, id);
      for (const i of changes.upsert) {
        ins.run(sourceId, i.id, i.kind, i.publishedAt?.getTime() ?? null, i.startsAt?.getTime() ?? null, JSON.stringify(i));
      }
      const { n } = this.db.prepare("SELECT COUNT(*) AS n FROM feed_items WHERE source_id = ?").get(sourceId) as { n: number };
      this.db
        .prepare(
          // A push is not a pull: attempt_ms and error belong to the scheduled resync.
          `INSERT INTO feed_sync (source_id, success_ms, attempt_ms, error, item_count) VALUES (?, ?, NULL, NULL, ?)
           ON CONFLICT(source_id) DO UPDATE SET success_ms = excluded.success_ms, item_count = excluded.item_count`,
        )
        .run(sourceId, at.getTime(), n);
      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  async recordFailure(sourceId: string, error: string, at: Date): Promise<void> {
    this.db
      .prepare(
        `INSERT INTO feed_sync (source_id, success_ms, attempt_ms, error) VALUES (?, NULL, ?, ?)
         ON CONFLICT(source_id) DO UPDATE SET attempt_ms = excluded.attempt_ms, error = excluded.error`,
      )
      .run(sourceId, at.getTime(), error.slice(0, 500));
  }

  async query(q: FeedQuery): Promise<StoredFeedItem[]> {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (q.sourceIds) {
      if (q.sourceIds.length === 0) return [];
      where.push(`source_id IN (${q.sourceIds.map(() => "?").join(",")})`);
      args.push(...q.sourceIds);
    }
    if (q.kinds) {
      if (q.kinds.length === 0) return [];
      where.push(`kind IN (${q.kinds.map(() => "?").join(",")})`);
      args.push(...q.kinds);
    }
    if (q.publishedSince) {
      where.push("published_ms >= ?");
      args.push(q.publishedSince.getTime());
    }
    if (q.startsBetween) {
      where.push("starts_ms >= ? AND starts_ms < ?");
      args.push(q.startsBetween.from.getTime(), q.startsBetween.to.getTime());
    }
    const orderBy = q.startsBetween ? "starts_ms ASC" : "COALESCE(published_ms, starts_ms, 0) DESC";
    const sql = `SELECT source_id, item FROM feed_items ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ${orderBy} LIMIT ?`;
    const rows = this.db.prepare(sql).all(...args, q.limit ?? 50) as unknown as ItemRow[];
    return rows.map((r) => revive(r));
  }

  async syncState(sourceId: string): Promise<FeedSyncState | undefined> {
    const r = this.db.prepare("SELECT * FROM feed_sync WHERE source_id = ?").get(sourceId) as
      | { success_ms: number | null; attempt_ms: number | null; error: string | null; item_count: number }
      | undefined;
    return (
      r && {
        sourceId,
        lastSuccessAt: r.success_ms === null ? null : new Date(r.success_ms),
        lastAttemptAt: r.attempt_ms === null ? null : new Date(r.attempt_ms),
        lastError: r.error,
        itemCount: r.item_count,
      }
    );
  }
}

function revive(row: ItemRow): StoredFeedItem {
  const raw = JSON.parse(row.item) as FeedItem & { publishedAt?: string; startsAt?: string };
  return {
    ...raw,
    sourceId: row.source_id,
    ...(raw.publishedAt ? { publishedAt: new Date(raw.publishedAt) } : {}),
    ...(raw.startsAt ? { startsAt: new Date(raw.startsAt) } : {}),
  };
}
