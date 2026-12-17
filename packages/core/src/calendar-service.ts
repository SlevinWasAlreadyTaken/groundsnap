import { mergeEvents } from "./merge.js";
import type { MergedEvent, TimeWindow } from "./model.js";
import type { Clock, EventRepository } from "./ports.js";

export interface NextEvent {
  /** "now" while the event is running, "next" before it starts. */
  state: "now" | "next";
  event: MergedEvent;
}

/** Read side of the calendar hub: what MCP tools and widgets ask for. */
export class CalendarService {
  constructor(
    private readonly events: EventRepository,
    private readonly clock: Clock,
  ) {}

  async listEvents(window: TimeWindow): Promise<MergedEvent[]> {
    return mergeEvents(await this.events.findOverlapping(window));
  }

  /** The running timed event if any, else the next one within `horizonDays`. All-day events are skipped. */
  async nextEvent(horizonDays = 14): Promise<NextEvent | null> {
    const now = this.clock.now();
    const to = new Date(now.getTime() + horizonDays * 86_400_000);
    const timed = (await this.listEvents({ from: now, to })).filter((e) => !e.allDay);
    const running = timed.find((e) => e.start <= now && e.end > now);
    if (running) return { state: "now", event: running };
    const upcoming = timed.find((e) => e.start > now);
    return upcoming ? { state: "next", event: upcoming } : null;
  }
}
