/**
 * MCP tools: how Claude and other AI agents reach the data. All read-only.
 * A tool is only registered if the caller's token has its scope, so a client never even
 * sees what it may not use.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { CalendarService } from "../../core/calendar-service.js";
import type { MergedEvent } from "../../core/model.js";
import type { AuditLog, Clock } from "../../core/ports.js";
import type { WidgetRegistry } from "../../core/widgets.js";
import { hasScope, type Principal } from "../../auth/principal.js";

export interface McpDeps {
  calendar: CalendarService;
  widgets: WidgetRegistry;
  audit: AuditLog;
  clock: Clock;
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
