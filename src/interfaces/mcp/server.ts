/**
 * MCP tools: how Claude and other AI agents reach the data. All read-only.
 * A tool is only registered if the caller's token has its scope, so a client never even
 * sees what it may not use.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { CalendarService } from "../../core/calendar-service.js";
import { feedItemView, type FeedDomain, type FeedService } from "../../core/feeds.js";
import type { MergedEvent } from "../../core/model.js";
import type { AuditLog, Clock } from "../../core/ports.js";
import type { WidgetRegistry } from "../../core/widgets.js";
import { hasScope, type Principal } from "../../auth/principal.js";

export interface McpDeps {
  calendar: CalendarService;
  widgets: WidgetRegistry;
  audit: AuditLog;
  clock: Clock;
  /** Non-calendar feeds from plugins. Optional so calendar-only setups and tests need nothing. */
  feeds?: FeedService;
}

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;

const toJson = (e: MergedEvent) => ({
  title: e.title,
  start: e.start.toISOString(),
  end: e.end.toISOString(),
  all_day: e.allDay,
  location: e.location ?? null,
  sources: e.sources,
});

const result = (value: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }],
});

export function buildMcpServer(deps: McpDeps, principal: Principal): McpServer {
  const server = new McpServer({ name: "groundsnap", version: "0.1.0" });
  const audit = (action: string, detail?: Record<string, unknown>) =>
    deps.audit.record({ at: deps.clock.now(), clientId: principal.label ?? principal.clientId, action, ...(detail ? { detail } : {}) });

  if (hasScope(principal, "calendar:read")) registerCalendarTools(server, deps, audit);
  if (hasScope(principal, "widgets:read")) registerWidgetTools(server, deps, audit);
  const domains: FeedDomain[] = [];
  if (hasScope(principal, "media:read")) domains.push("media");
  if (hasScope(principal, "mail:read")) domains.push("mail");
  if (hasScope(principal, "ops:read")) domains.push("ops");
  if (deps.feeds && domains.length > 0) registerFeedTools(server, deps.feeds, domains, audit);
  return server;
}

type Audit = (action: string, detail?: Record<string, unknown>) => Promise<void>;

function registerCalendarTools(server: McpServer, deps: McpDeps, audit: Audit): void {
  server.registerTool(
    "list_events",
    {
      title: "List calendar events",
      description: "Events from all connected calendars between two ISO 8601 date-times, merged and deduplicated.",
      inputSchema: { from: z.string().datetime({ offset: true }), to: z.string().datetime({ offset: true }) },
      annotations: readOnly,
    },
    async ({ from, to }) => {
      await audit("list_events", { from, to });
      const events = await deps.calendar.listEvents({ from: new Date(from), to: new Date(to) });
      return result(events.map(toJson));
    },
  );

  server.registerTool(
    "next_event",
    {
      title: "Next calendar event",
      description: 'The event happening now (state "now") or the next upcoming one (state "next"); null if none in 14 days.',
      annotations: readOnly,
    },
    async () => {
      await audit("next_event");
      const next = await deps.calendar.nextEvent();
      return result(next ? { state: next.state, ...toJson(next.event) } : null);
    },
  );

}

function registerWidgetTools(server: McpServer, deps: McpDeps, audit: Audit): void {
  server.registerTool(
    "get_widget_data",
    {
      title: "Get widget data",
      description: `Current snapshot of a widget. Available ids: ${deps.widgets.list().map((w) => w.id).join(", ")}.`,
      inputSchema: { id: z.string() },
      annotations: readOnly,
    },
    async ({ id }) => {
      await audit("get_widget_data", { id });
      const widget = deps.widgets.get(id);
      if (!widget) return { ...result({ error: `Unknown widget: ${id}` }), isError: true };
      return result(await widget.snapshot());
    },
  );
}

function registerFeedTools(server: McpServer, feeds: FeedService, domains: FeedDomain[], audit: Audit): void {
  const visible = () => feeds.descriptors().filter((d) => domains.includes(d.domain));

  server.registerTool(
    "list_feeds",
    {
      title: "List feeds",
      description: "Connected non-calendar feeds (videos, anime episodes, music, mail alerts, monitoring alerts) with when each last synced.",
      annotations: readOnly,
    },
    async () => {
      await audit("list_feeds");
      const fresh = await feeds.freshness();
      return result(
        visible().map((d) => ({
          id: d.id,
          label: d.label,
          plugin: d.plugin,
          domain: d.domain,
          last_success_at: fresh[d.id]?.last_success_at ?? null,
          last_error: fresh[d.id]?.last_error ?? null,
        })),
      );
    },
  );

  server.registerTool(
    "get_feed_items",
    {
      title: "Get feed items",
      description:
        "Items from feeds, newest first; or, with starts_from/starts_to, upcoming items by start time (e.g. anime episodes airing this week). " +
        'Kinds include "video", "episode", "track", "now_playing", "alert". Use list_feeds for feed ids.',
      inputSchema: {
        feed_ids: z.array(z.string()).optional().describe("Feed ids to read; all readable feeds if omitted"),
        kinds: z.array(z.string()).optional(),
        published_since: z.string().datetime({ offset: true }).optional(),
        starts_from: z.string().datetime({ offset: true }).optional(),
        starts_to: z.string().datetime({ offset: true }).optional(),
        limit: z.number().int().min(1).max(100).default(20),
      },
      annotations: readOnly,
    },
    async ({ feed_ids, kinds, published_since, starts_from, starts_to, limit }) => {
      await audit("get_feed_items", { feed_ids: feed_ids ?? null, kinds: kinds ?? null });
      const allowed = visible().map((d) => d.id);
      const sourceIds = feed_ids ? feed_ids.filter((id) => allowed.includes(id)) : allowed;
      if (sourceIds.length === 0) return result([]);
      if ((starts_from === undefined) !== (starts_to === undefined)) {
        return { ...result({ error: "Give both starts_from and starts_to, or neither" }), isError: true };
      }
      const items = await feeds.query({
        sourceIds,
        limit,
        ...(kinds ? { kinds } : {}),
        ...(published_since ? { publishedSince: new Date(published_since) } : {}),
        ...(starts_from && starts_to ? { startsBetween: { from: new Date(starts_from), to: new Date(starts_to) } } : {}),
      });
      return result(items.map((i) => feedItemView(i)));
    },
  );
}
