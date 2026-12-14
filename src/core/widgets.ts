/**
 * Universal widget interface v0 (spec: "Universal widget interface").
 * A descriptor says WHAT to show; each surface (Claude widget, web, e-ink...) decides HOW.
 */
import type { CalendarService } from "./calendar-service.js";
import type { SourceDescriptor } from "./model.js";
import type { Clock } from "./ports.js";

export type BlockType = "metric" | "list" | "timeline" | "chart" | "status";
export type WidgetSize = "small" | "medium" | "large";

export interface WidgetBlock {
  type: BlockType;
  field: string;
  priority: number;
  /** Hidden on lock screens, shared displays and e-ink. */
  sensitive?: boolean;
  max?: Partial<Record<WidgetSize, number>>;
}

export interface WidgetAction {
  name: string;
  kind: "read" | "write";
}

export interface WidgetDescriptor {
  id: string;
  title: string;
  blocks: WidgetBlock[];
  actions: WidgetAction[];
  refresh_minutes: number;
}

/** One typed snapshot, identical for every surface. */
export interface WidgetSnapshot {
  widget_id: string;
  generated_at: string;
  next_refresh_at: string;
  data: Record<string, unknown>;
}

export interface WidgetProvider {
  readonly descriptor: WidgetDescriptor;
  snapshot(): Promise<WidgetSnapshot>;
}

export class AgendaTodayWidget implements WidgetProvider {
  readonly descriptor: WidgetDescriptor = {
    id: "agenda-today",
    title: "Today",
    blocks: [
      { type: "status", field: "next_event", priority: 1, sensitive: true },
      { type: "list", field: "events", priority: 2, max: { small: 1, medium: 3, large: 8 } },
    ],
    actions: [{ name: "refresh", kind: "read" }],
    refresh_minutes: 15,
  };

  constructor(
    private readonly calendar: CalendarService,
    private readonly sources: SourceDescriptor[],
    private readonly clock: Clock,
  ) {}

  async snapshot(): Promise<WidgetSnapshot> {
    const now = this.clock.now();
    // "Today" in the server's local time zone (set TZ in the container).
    const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const to = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1);
    const [events, next] = await Promise.all([
      this.calendar.listEvents({ from, to }),
      this.calendar.nextEvent(),
    ]);
    const colors = Object.fromEntries(this.sources.map((s) => [s.id, s.color ?? null]));
    const view = (e: (typeof events)[number]) => ({
      title: e.title,
      start: e.start.toISOString(),
      end: e.end.toISOString(),
      all_day: e.allDay,
      location: e.location ?? null,
      sources: e.sources,
      color: colors[e.sources[0] ?? ""] ?? null,
    });
    return {
      widget_id: this.descriptor.id,
      generated_at: now.toISOString(),
      next_refresh_at: new Date(now.getTime() + this.descriptor.refresh_minutes * 60_000).toISOString(),
      data: {
        next_event: next ? { state: next.state, ...view(next.event) } : null,
        events: events.map(view),
      },
    };
  }
}

export class WidgetRegistry {
  private readonly byId = new Map<string, WidgetProvider>();
  constructor(providers: WidgetProvider[]) {
    for (const p of providers) this.byId.set(p.descriptor.id, p);
  }
  list(): WidgetDescriptor[] {
    return [...this.byId.values()].map((p) => p.descriptor);
  }
  get(id: string): WidgetProvider | undefined {
    return this.byId.get(id);
  }
}
