import type { CalendarEvent, SourceId, TimeWindow } from "../../core/model.js";
import type { AuditEntry, AuditLog, EventRepository } from "../../core/ports.js";

const overlaps = (e: CalendarEvent, w: TimeWindow) => e.start < w.to && e.end > w.from;

/** For tests and quick local runs. */
export class InMemoryEventRepository implements EventRepository {
  private events: CalendarEvent[] = [];

  async replaceSourceEvents(sourceId: SourceId, window: TimeWindow, events: CalendarEvent[]): Promise<void> {
    this.events = this.events.filter((e) => e.sourceId !== sourceId || !overlaps(e, window)).concat(events);
  }

  async findOverlapping(window: TimeWindow): Promise<CalendarEvent[]> {
    return this.events.filter((e) => overlaps(e, window));
  }
}

export class InMemoryAuditLog implements AuditLog {
  readonly entries: AuditEntry[] = [];
  async record(entry: AuditEntry): Promise<void> {
    this.entries.push(entry);
  }
  async recent(limit: number): Promise<AuditEntry[]> {
    return this.entries.slice(-limit).reverse();
  }
}
