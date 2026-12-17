/**
 * Ports: the interfaces the core needs. Adapters (the server's storage, plugins) implement them;
 * the core never imports an adapter. Adding a source, a database or an auth
 * method means writing a new adapter, not touching the core.
 */
import type { CalendarEvent, SourceDescriptor, SourceId, TimeWindow } from "./model.js";

/** Somewhere events come from: Proton, Google, any iCal feed, later CalDAV... */
export interface CalendarSource {
  readonly descriptor: SourceDescriptor;
  fetchEvents(window: TimeWindow): Promise<CalendarEvent[]>;
}

/** Where synced events are kept. */
export interface EventRepository {
  /** Atomically replace everything a source has in the window with a fresh snapshot. */
  replaceSourceEvents(sourceId: SourceId, window: TimeWindow, events: CalendarEvent[]): Promise<void>;
  /** Events overlapping [from, to), any source. */
  findOverlapping(window: TimeWindow): Promise<CalendarEvent[]>;
}

export interface AuditEntry {
  at: Date;
  clientId: string;
  action: string;
  detail?: Record<string, unknown>;
}

/** Every read and write by a client lands here (principle: auditable). */
export interface AuditLog {
  record(entry: AuditEntry): Promise<void>;
  recent(limit: number): Promise<AuditEntry[]>;
}

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };
