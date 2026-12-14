import type { CalendarEvent, MergedEvent } from "./model.js";

/**
 * The same meeting invited to several calendars shares its UID and start.
 * Events without a usable UID fall back to title + start + end.
 */
function mergeKey(e: CalendarEvent): string {
  const id = e.uid.trim() || `${e.title.trim().toLowerCase()}|${e.end.toISOString()}`;
  return `${id}|${e.start.toISOString()}`;
}

export function mergeEvents(events: CalendarEvent[]): MergedEvent[] {
  const byKey = new Map<string, MergedEvent>();
  for (const e of events) {
    const key = mergeKey(e);
    const existing = byKey.get(key);
    if (existing) {
      if (!existing.sources.includes(e.sourceId)) existing.sources.push(e.sourceId);
      continue;
    }
    const { sourceId, ...rest } = e;
    byKey.set(key, { ...rest, sources: [sourceId] });
  }
  return [...byKey.values()].sort(
    (a, b) => a.start.getTime() - b.start.getTime() || a.title.localeCompare(b.title),
  );
}
