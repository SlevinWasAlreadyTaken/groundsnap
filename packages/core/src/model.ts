/** Domain types. No I/O, no library types: everything else depends on this, not the reverse. */

export type SourceId = string;

export interface SourceDescriptor {
  id: SourceId;
  label: string;
  /** Colour hint for widgets, e.g. "#6d4aff". */
  color?: string;
}

/** One event as one source sees it. Recurring events arrive already expanded into instances. */
export interface CalendarEvent {
  sourceId: SourceId;
  /** iCal UID, shared by copies of the same event across calendars. */
  uid: string;
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  location?: string;
}

/** An event after merging: the same meeting seen in several calendars appears once. */
export interface MergedEvent extends Omit<CalendarEvent, "sourceId"> {
  sources: SourceId[];
}

export interface TimeWindow {
  from: Date;
  to: Date;
}
