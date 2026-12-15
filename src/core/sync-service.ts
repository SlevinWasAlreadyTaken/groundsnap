import type { SourceId, TimeWindow } from "./model.js";
import type { CalendarSource, Clock, EventRepository } from "./ports.js";

export interface SyncResult {
  sourceId: SourceId;
  ok: boolean;
  count?: number;
  error?: string;
}

export interface SyncWindowOptions {
  pastDays: number;
  futureDays: number;
}

export interface SourceSyncState {
  lastSuccessAt: Date | null;
  lastAttemptAt: Date | null;
  lastError: string | null;
}

/**
 * Pulls every source into the repository. One failing source never blocks the others.
 * A source can also be synced on its own, e.g. when its service pushes "something changed".
 */
export class SyncService {
  private readonly byId: Map<SourceId, CalendarSource>;
  private readonly inFlight = new Map<SourceId, Promise<SyncResult>>();
  private readonly states = new Map<SourceId, SourceSyncState>();

  constructor(
    private readonly sources: CalendarSource[],
    private readonly events: EventRepository,
    private readonly clock: Clock,
    private readonly windowOptions: SyncWindowOptions = { pastDays: 1, futureDays: 60 },
  ) {
    this.byId = new Map(sources.map((s) => [s.descriptor.id, s]));
  }

  window(): TimeWindow {
    const now = this.clock.now().getTime();
    return {
      from: new Date(now - this.windowOptions.pastDays * 86_400_000),
      to: new Date(now + this.windowOptions.futureDays * 86_400_000),
    };
  }

  async syncAll(): Promise<SyncResult[]> {
    return Promise.all(this.sources.map((s) => this.syncSource(s.descriptor.id)));
  }

  /** Syncs one source. Calls that arrive while it is already syncing share that run. */
  syncSource(sourceId: SourceId): Promise<SyncResult> {
    const running = this.inFlight.get(sourceId);
    if (running) return running;
    const run = this.run(sourceId).finally(() => this.inFlight.delete(sourceId));
    this.inFlight.set(sourceId, run);
    return run;
  }

  has(sourceId: SourceId): boolean {
    return this.byId.has(sourceId);
  }

  /** Last sync per source, for the admin page. */
  state(sourceId: SourceId): SourceSyncState | undefined {
    return this.states.get(sourceId);
  }

  private async run(sourceId: SourceId): Promise<SyncResult> {
    const source = this.byId.get(sourceId);
    if (!source) return { sourceId, ok: false, error: `Unknown source: ${sourceId}` };
    const window = this.window();
    const at = this.clock.now();
    const prev = this.states.get(sourceId);
    try {
      const events = await source.fetchEvents(window);
      await this.events.replaceSourceEvents(sourceId, window, events);
      this.states.set(sourceId, { lastSuccessAt: at, lastAttemptAt: at, lastError: null });
      return { sourceId, ok: true, count: events.length };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      this.states.set(sourceId, { lastSuccessAt: prev?.lastSuccessAt ?? null, lastAttemptAt: at, lastError: error });
      return { sourceId, ok: false, error };
    }
  }
}
