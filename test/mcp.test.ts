import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { InMemoryAuditLog, InMemoryEventRepository } from "../src/adapters/storage/memory.js";
import { CalendarService } from "../src/core/calendar-service.js";
import { SyncService } from "../src/core/sync-service.js";
import { AgendaTodayWidget, WidgetRegistry } from "../src/core/widgets.js";
import { buildMcpServer } from "../src/interfaces/mcp/server.js";
import { fixedClock, fixtureSource } from "./helpers.js";

describe("MCP tools", () => {
  it("exposes read-only tools, returns data and audits every call", async () => {
    process.env.TZ = "UTC";
    const clock = fixedClock("2026-12-15T08:00:00Z");
    const repo = new InMemoryEventRepository();
    const sources = [fixtureSource("proton", "proton.ics"), fixtureSource("gmail", "gmail.ics")];
    await new SyncService(sources, repo, clock).syncAll();
    const calendar = new CalendarService(repo, clock);
    const widgets = new WidgetRegistry([new AgendaTodayWidget(calendar, sources.map((s) => s.descriptor), clock)]);
    const audit = new InMemoryAuditLog();

    const server = buildMcpServer({ calendar, widgets, audit, clock }, { clientId: "test", scopes: ["calendar:read", "widgets:read"] });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["get_widget_data", "list_events", "next_event"]);
    expect(tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);

    const next = await client.callTool({ name: "next_event", arguments: {} });
    const text = (next.content as { type: string; text: string }[])[0]!.text;
    expect(JSON.parse(text)).toMatchObject({ state: "next", title: "Team sync" });

    const widget = await client.callTool({ name: "get_widget_data", arguments: { id: "agenda-today" } });
    const snapshot = JSON.parse((widget.content as { text: string }[])[0]!.text);
    expect(snapshot.data.events.map((e: { title: string }) => e.title)).toEqual(["Team sync"]);

    expect(audit.entries.map((e) => e.action)).toEqual(["next_event", "get_widget_data"]);
  });
});
