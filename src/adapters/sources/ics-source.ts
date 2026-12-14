/**
 * Any calendar published as an iCal (.ics) feed: Proton share links, Google
 * "secret address in iCal format", Nextcloud, Outlook... The URL often embeds
 * a key, so it only ever lives in server-side config.
 */
import ical, { type VEvent } from "node-ical";
import type { CalendarEvent, SourceDescriptor, TimeWindow } from "../../core/model.js";
import type { CalendarSource } from "../../core/ports.js";

export type FetchText = (url: string) => Promise<string>;

export const httpFetchText: FetchText = async (url) => {
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching calendar feed`);
  return res.text();
};

function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "val" in value) return String((value as { val: unknown }).val);
  return "";
}

export class IcsCalendarSource implements CalendarSource {
  constructor(
    readonly descriptor: SourceDescriptor,
    private readonly url: string,
    private readonly fetchText: FetchText = httpFetchText,
  ) {}

  async fetchEvents(window: TimeWindow): Promise<CalendarEvent[]> {
    const parsed = await ical.async.parseICS(await this.fetchText(this.url));
    const out: CalendarEvent[] = [];
    for (const component of Object.values(parsed)) {
      if (!component || component.type !== "VEVENT") continue;
      const ev = component as VEvent;
      if (ev.status === "CANCELLED") continue;
      const instances = ical.expandRecurringEvent(ev, { from: window.from, to: window.to });
      for (const inst of instances) {
        const start = new Date(inst.start);
        const end = new Date(inst.end ?? inst.start);
        if (end <= window.from && start < window.from) continue;
        if (start >= window.to) continue;
        out.push({
          sourceId: this.descriptor.id,
          uid: ev.uid ?? "",
          title: text(inst.summary) || "(no title)",
          start,
          end,
          allDay: inst.isFullDay,
          ...(ev.location ? { location: text(ev.location) } : {}),
        });
      }
    }
    return out;
  }
}
