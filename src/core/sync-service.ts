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

/** Pulls every source into the repository. One failing source never blocks the others. */
export class SyncService {
  constructor(
    private readonly sources: CalendarSource[],
    private readonly events: EventRepository,
    private readonly clock: Clock,
    private readonly windowOptions: SyncWindowOptions = { pastDays: 1, futureDays: 60 },
  ) {}

  window(): TimeWindow {
    const now = this.clock.now().getTime();
    return {
      from: new Date(now - this.windowOptions.pastDays * 86_400_000),
      to: new Date(now + this.windowOptions.futureDays * 86_400_000),
    };
  }

  async syncAll(): Promise<SyncResult[]> {
    const window = this.window();
    return Promise.all(
      this.sources.map(async (source): Promise<SyncResult> => {
        const sourceId = source.descriptor.id;
        try {
          const events = await source.fetchEvents(window);
          await this.events.replaceSourceEvents(sourceId, window, events);
          return { sourceId, ok: true, count: events.length };
        } catch (err) {
          return { sourceId, ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      }),
    );
  }
}
