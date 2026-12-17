/**
 * Feeds: the generic domain for everything that is not a calendar.
 *
 * A feed source (a YouTube channel list, an AniList watch list, Spotify, a mailbox of alerts...)
 * produces items. Items are synced into a repository on the source's own schedule, so a client
 * request never reaches the outside service: it reads the last snapshot, with its age.
 *
 * Plugins (plugins/<id>) provide feed sources and widgets; the core only knows these interfaces.
 */
import type { Clock } from "./ports.js";

/** Which kind of data a feed holds. It decides which OAuth scope can read it ("media:read", ...). */
export type FeedDomain = "media" | "mail" | "ops";

export interface FeedDescriptor {
  /** Instance id from the config, e.g. "youtube". */
  id: string;
  label: string;
  /** Plugin that provides it, e.g. "youtube". */
  plugin: string;
  domain: FeedDomain;
  color?: string;
  /** How often to pull. */
  refreshMinutes: number;
}

/**
 * One item. Common fields cover most widgets; anything specific goes in `data`.
 * kind examples: "video", "episode", "track", "now_playing", "listing", "ticket".
 */
export interface FeedItem {
  /** Stable id within the source, used to keep items unique. */
  id: string;
  kind: string;
  title: string;
  subtitle?: string;
  url?: string;
  imageUrl?: string;
  /** When it was published or happened (a video's upload time, a track's play time). */
  publishedAt?: Date;
  /** When it will happen (an episode's air time, a train's departure). */
  startsAt?: Date;
  /** Hide on lock screens and shared displays (e.g. a listing's address). */
  sensitive?: boolean;
  data?: Record<string, unknown>;
}

/**
 * A feed gets data in one or both ways:
 * - pull: `fetchItems` returns the full current set, on the feed's schedule (a snapshot);
 * - push: the outside tool sends events (a webhook), turned into FeedChanges and given to
 *   FeedService.ingest. A push-only feed has no fetchItems.
 * When a feed does both, each pull is a full resync that corrects any missed event.
 */
export interface FeedSource {
  readonly descriptor: FeedDescriptor;
  fetchItems?(): Promise<FeedItem[]>;
}

/** Incremental update from a push: items to add or replace, and item ids to drop. */
export interface FeedChanges {
  upsert: FeedItem[];
  remove: string[];
}

export interface StoredFeedItem extends FeedItem {
  sourceId: string;
}

export interface FeedQuery {
  sourceIds?: string[];
  kinds?: string[];
  /** Items published at or after this time. */
  publishedSince?: Date;
  /** Items starting within [from, to). */
  startsBetween?: { from: Date; to: Date };
  limit?: number;
}

export interface FeedSyncState {
  sourceId: string;
  lastSuccessAt: Date | null;
  lastAttemptAt: Date | null;
  lastError: string | null;
  itemCount: number;
}

export interface FeedRepository {
  /** Replace a source's items with a fresh snapshot, atomically. */
  replaceItems(sourceId: string, items: FeedItem[], at: Date): Promise<void>;
  /** Apply a push: upsert and remove items, atomically. */
  applyChanges(sourceId: string, changes: FeedChanges, at: Date): Promise<void>;
  recordFailure(sourceId: string, error: string, at: Date): Promise<void>;
  query(q: FeedQuery): Promise<StoredFeedItem[]>;
  syncState(sourceId: string): Promise<FeedSyncState | undefined>;
}

export interface FeedSyncResult {
  sourceId: string;
  ok: boolean;
  skipped?: boolean;
  count?: number;
  error?: string;
}

/** Pulls feeds that are due, and answers queries. One failing feed never blocks the others. */
export class FeedService {
  private readonly byId: Map<string, FeedSource>;

  constructor(
    private readonly sources: FeedSource[],
    private readonly repo: FeedRepository,
    private readonly clock: Clock,
  ) {
    this.byId = new Map(sources.map((s) => [s.descriptor.id, s]));
  }

  descriptors(): FeedDescriptor[] {
    return this.sources.map((s) => s.descriptor);
  }

  descriptor(id: string): FeedDescriptor | undefined {
    return this.byId.get(id)?.descriptor;
  }

  /** Sync every feed whose refresh interval has passed (or all of them with force). */
  async syncDue(force = false): Promise<FeedSyncResult[]> {
    const now = this.clock.now();
    return Promise.all(
      this.sources.map(async (source): Promise<FeedSyncResult> => {
        const { id, refreshMinutes } = source.descriptor;
        if (!source.fetchItems) return { sourceId: id, ok: true, skipped: true };
        if (!force) {
          const state = await this.repo.syncState(id);
          const last = state?.lastAttemptAt?.getTime() ?? 0;
          if (now.getTime() - last < refreshMinutes * 60_000) return { sourceId: id, ok: true, skipped: true };
        }
        try {
          const items = dedupe(await source.fetchItems());
          await this.repo.replaceItems(id, items, now);
          return { sourceId: id, ok: true, count: items.length };
        } catch (err) {
          const error = describeError(err);
          await this.repo.recordFailure(id, error, now);
          return { sourceId: id, ok: false, error };
        }
      }),
    );
  }

  /** Pulls one feed now, whatever its schedule (a push said "something changed"). */
  async syncOne(sourceId: string): Promise<FeedSyncResult> {
    const source = this.byId.get(sourceId);
    if (!source?.fetchItems) return { sourceId, ok: false, error: `Feed ${sourceId} cannot be pulled` };
    const now = this.clock.now();
    try {
      const items = dedupe(await source.fetchItems());
      await this.repo.replaceItems(sourceId, items, now);
      return { sourceId, ok: true, count: items.length };
    } catch (err) {
      const error = describeError(err);
      await this.repo.recordFailure(sourceId, error, now);
      return { sourceId, ok: false, error };
    }
  }

  /** Applies events pushed by an outside tool (through a webhook) to one feed. */
  async ingest(sourceId: string, changes: FeedChanges): Promise<{ upserted: number; removed: number }> {
    if (!this.byId.has(sourceId)) throw new Error(`Unknown feed: ${sourceId}`);
    const upsert = dedupe(changes.upsert);
    const remove = [...new Set(changes.remove)];
    await this.repo.applyChanges(sourceId, { upsert, remove }, this.clock.now());
    return { upserted: upsert.length, removed: remove.length };
  }

  query(q: FeedQuery): Promise<StoredFeedItem[]> {
    return this.repo.query(q);
  }

  /** Last good sync per feed, so clients can show how fresh the data is. */
  async freshness(): Promise<Record<string, { last_success_at: string | null; last_error: string | null }>> {
    const out: Record<string, { last_success_at: string | null; last_error: string | null }> = {};
    for (const s of this.sources) {
      const st = await this.repo.syncState(s.descriptor.id);
      out[s.descriptor.id] = { last_success_at: st?.lastSuccessAt?.toISOString() ?? null, last_error: st?.lastError ?? null };
    }
    return out;
  }
}

/** "fetch failed" alone says little: add the underlying cause (DNS, refused connection, timeout). */
function describeError(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = err.cause instanceof Error ? err.cause.message : undefined;
  return cause && !err.message.includes(cause) ? `${err.message}: ${cause}` : err.message;
}

function dedupe(items: FeedItem[]): FeedItem[] {
  const seen = new Map<string, FeedItem>();
  for (const item of items) seen.set(item.id, item);
  return [...seen.values()];
}

/** JSON shape shared by MCP tools and widgets. */
export function feedItemView(item: StoredFeedItem, opts: { hideSensitive?: boolean } = {}) {
  const hidden = opts.hideSensitive && item.sensitive;
  return {
    source: item.sourceId,
    kind: item.kind,
    title: item.title,
    subtitle: hidden ? null : (item.subtitle ?? null),
    url: hidden ? null : (item.url ?? null),
    image_url: item.imageUrl ?? null,
    published_at: item.publishedAt?.toISOString() ?? null,
    starts_at: item.startsAt?.toISOString() ?? null,
    sensitive: item.sensitive ?? false,
    data: hidden ? {} : (item.data ?? {}),
  };
}
