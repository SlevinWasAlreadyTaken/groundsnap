/**
 * A generic list widget over feed items. Most plugin widgets are this with a different query:
 * "latest videos", "episodes this week", "recently played".
 */
import { feedItemView, type FeedQuery, type FeedService, type StoredFeedItem } from "./feeds.js";
import type { Clock } from "./ports.js";
import type { WidgetDescriptor, WidgetProvider, WidgetSnapshot } from "./widgets.js";

export interface FeedListWidgetOptions {
  id: string;
  title: string;
  /** Feed instances this widget reads. */
  sourceIds: string[];
  /** Built at snapshot time, so time windows follow the clock. */
  query: (now: Date) => Omit<FeedQuery, "sourceIds">;
  refreshMinutes: number;
  /** Optional item shown on top, e.g. "now playing". */
  highlight?: (items: StoredFeedItem[]) => StoredFeedItem | undefined;
  max?: { small: number; medium: number; large: number };
}

export class FeedListWidget implements WidgetProvider {
  readonly descriptor: WidgetDescriptor;

  constructor(
    private readonly feeds: FeedService,
    private readonly clock: Clock,
    private readonly opts: FeedListWidgetOptions,
  ) {
    this.descriptor = {
      id: opts.id,
      title: opts.title,
      blocks: [
        ...(opts.highlight ? [{ type: "status" as const, field: "highlight", priority: 1 }] : []),
        { type: "list", field: "items", priority: 2, max: opts.max ?? { small: 1, medium: 3, large: 8 } },
      ],
      actions: [{ name: "refresh", kind: "read" }],
      refresh_minutes: opts.refreshMinutes,
    };
  }

  async snapshot(): Promise<WidgetSnapshot> {
    const now = this.clock.now();
    const items = await this.feeds.query({ ...this.opts.query(now), sourceIds: this.opts.sourceIds });
    const highlight = this.opts.highlight?.(items);
    const rest = highlight ? items.filter((i) => i !== highlight) : items;
    const freshness = await this.feeds.freshness();
    return {
      widget_id: this.descriptor.id,
      generated_at: now.toISOString(),
      next_refresh_at: new Date(now.getTime() + this.descriptor.refresh_minutes * 60_000).toISOString(),
      data: {
        ...(this.opts.highlight ? { highlight: highlight ? feedItemView(highlight) : null } : {}),
        items: rest.map((i) => feedItemView(i)),
        sources: Object.fromEntries(this.opts.sourceIds.map((id) => [id, freshness[id] ?? null])),
      },
    };
  }
}
