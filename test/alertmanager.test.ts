import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { DatabaseSync } from "node:sqlite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GroundSnapOAuthProvider } from "../src/auth/provider.js";
import { OwnerPassword, SessionSigner } from "../src/auth/secrets.js";
import { InMemoryAuthStore } from "../src/adapters/storage/memory-auth-store.js";
import { InMemoryAuditLog, InMemoryEventRepository } from "../src/adapters/storage/memory.js";
import { InMemoryFeedRepository, SqliteFeedRepository } from "../src/adapters/storage/feeds.js";
import { InMemoryPluginStore } from "../src/adapters/storage/plugin-store.js";
import { CalendarService } from "../src/core/calendar-service.js";
import { FeedService } from "../src/core/feeds.js";
import type { Clock } from "../src/core/ports.js";
import { WidgetRegistry } from "../src/core/widgets.js";
import { createApp, makeConsentRenderer } from "../src/interfaces/http/app.js";
import { buildMcpServer } from "../src/interfaces/mcp/server.js";
import { parseAlertmanagerAlerts, parseAlertmanagerWebhook } from "../src/plugins/alertmanager/index.js";
import { buildFeeds, BUILTIN_PLUGINS, type FeedInstanceConfig } from "../src/plugins/host.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const json = (name: string) => JSON.parse(fixture(name)) as unknown;
const SECRET = "webhook-secret-for-tests-0123456789";
const AM = "http://alertmanager.test:9093";

let now = new Date("2026-12-15T08:00:00Z");
const clock: Clock = { now: () => now };

describe("Alertmanager parsing", () => {
  it("reads active alerts from the API and drops suppressed ones by default", () => {
    const items = parseAlertmanagerAlerts(json("alertmanager-alerts.json"));
    expect(items.map((i) => i.id)).toEqual(["a1", "b2"]);
    expect(items[0]).toMatchObject({
      kind: "alert",
      title: "Payments 5xx above 5%",
      subtitle: "critical · payments · pay-1:8080",
      url: "http://prometheus:9090/graph?g0.expr=rate",
      data: { alertname: "HighErrorRate", severity: "critical", state: "active", runbook_url: "https://runbooks.example/payments-5xx" },
    });
    expect(items[1]).toMatchObject({ title: "Disk on db-1 full in 6h", subtitle: "warning · node · db-1" });
    expect(parseAlertmanagerAlerts(json("alertmanager-alerts.json"), true).map((i) => i.id)).toEqual(["a1", "b2", "c3"]);
  });

  it("turns a webhook into changes: firing upserts, resolved removes", () => {
    expect(parseAlertmanagerWebhook(json("alertmanager-webhook-firing.json"))).toMatchObject({
      upsert: [{ id: "d4", title: "Search p99 above 2s" }],
      remove: [],
    });
    expect(parseAlertmanagerWebhook(json("alertmanager-webhook-resolved.json"))).toMatchObject({ upsert: [], remove: ["a1"] });
    expect(() => parseAlertmanagerWebhook({ version: "3", alerts: [] })).toThrow();
  });
});

describe("feed host rules for webhooks", () => {
  const deps = { clock, fetch: globalThis.fetch, publicUrl: new URL("http://localhost"), storeFor: () => new InMemoryPluginStore(), log: () => {} };
  const build = (cfg: FeedInstanceConfig) => () => buildFeeds([cfg], BUILTIN_PLUGINS, deps);

  it("refuses a push-only feed without a secret, a short secret, or a secret on a plugin with no webhook", () => {
    expect(build({ id: "ops", label: "Ops", plugin: "alertmanager", options: {} })).toThrow(/can only receive pushes/);
    expect(build({ id: "ops", label: "Ops", plugin: "alertmanager", options: {}, webhookSecret: "short" })).toThrow(/at least 24/);
    expect(build({ id: "yt", label: "YT", plugin: "youtube", options: { channels: ["UCaaaaaaaaaaaaaaaaaaaaaa"] }, webhookSecret: SECRET })).toThrow(
      /takes no webhook/,
    );
  });
});

describe("Alertmanager end to end: push, pull, widget, MCP", () => {
  let server: Server;
  let base: string;
  let feeds: FeedService;
  let widgets: WidgetRegistry;
  let audit: InMemoryAuditLog;
  let pulls = 0;

  const fakeAlertmanager = (async (input: string | URL | Request, init?: RequestInit) => {
    expect(String(input)).toBe(`${AM}/api/v2/alerts`);
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer am-proxy-token");
    pulls++;
    return new Response(fixture("alertmanager-alerts.json"));
  }) as typeof fetch;

  beforeAll(async () => {
    server = createServer();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
    const built = buildFeeds(
      [{ id: "ops", label: "Production", plugin: "alertmanager", options: { url: AM, token: "am-proxy-token" }, webhookSecret: SECRET }],
      BUILTIN_PLUGINS,
      { clock, fetch: fakeAlertmanager, publicUrl: new URL(base), storeFor: () => new InMemoryPluginStore(), log: () => {} },
    );
    feeds = new FeedService(built.sources, new InMemoryFeedRepository(), clock);
    widgets = new WidgetRegistry(built.widgets(feeds));
    audit = new InMemoryAuditLog();
    const sessions = new SessionSigner();
    const authStore = new InMemoryAuthStore();
    const app = createApp({
      calendar: new CalendarService(new InMemoryEventRepository(), clock),
      feeds,
      webhooks: built.webhooks,
      widgets,
      audit,
      clock,
      provider: new GroundSnapOAuthProvider(authStore, clock, { resource: `${base}/mcp`, renderConsent: makeConsentRenderer(sessions, clock.now) }),
      authStore,
      owner: new OwnerPassword("correct horse battery staple"),
      sessions,
      publicUrl: new URL(base),
      rateLimit: false,
    });
    server.on("request", app);
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const push = (body: string, token: string = SECRET, feed = "ops") =>
    fetch(`${base}/hooks/${feed}`, {
      method: "POST",
      body,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
  const titles = async () => {
    const snap = await widgets.get("alerts-now")!.snapshot();
    return {
      highlight: (snap.data.highlight as { title: string } | null)?.title ?? null,
      items: (snap.data.items as { title: string }[]).map((i) => i.title),
    };
  };

  it("pulls the active alerts and highlights the most severe", async () => {
    expect(await feeds.syncDue()).toEqual([{ sourceId: "ops", ok: true, count: 2 }]);
    expect(await titles()).toEqual({ highlight: "Payments 5xx above 5%", items: ["Disk on db-1 full in 6h"] });
  });

  it("refuses pushes without the feed secret, and unknown feeds", async () => {
    expect((await push(fixture("alertmanager-webhook-firing.json"), "")).status).toBe(401); // no Authorization header
    expect((await push(fixture("alertmanager-webhook-firing.json"), "wrong-secret-wrong-secret-wrong")).status).toBe(401);
    expect((await push(fixture("alertmanager-webhook-firing.json"), SECRET, "nope")).status).toBe(404);
    expect(audit.entries.filter((e) => e.action === "webhook_rejected")).toHaveLength(2);
  });

  it("applies a firing push, then a resolved one", async () => {
    now = new Date("2026-12-15T08:01:00Z");
    const firing = await push(fixture("alertmanager-webhook-firing.json"));
    expect(firing.status).toBe(202);
    expect(await firing.json()).toEqual({ ok: true, upserted: 1, removed: 0 });
    expect((await titles()).items).toContain("Search p99 above 2s");

    const resolved = await push(fixture("alertmanager-webhook-resolved.json"));
    expect(await resolved.json()).toEqual({ ok: true, upserted: 0, removed: 1 });
    // The critical one is gone: the warning that started first is now on top.
    expect(await titles()).toEqual({ highlight: "Disk on db-1 full in 6h", items: ["Search p99 above 2s"] });
    expect(audit.entries.filter((e) => e.action === "webhook").map((e) => e.clientId)).toEqual(["webhook:ops", "webhook:ops"]);
  });

  it("answers 400 to a payload it cannot read, without echoing it", async () => {
    const res = await push('{"version":"4","alerts":"nope","secret":"internal"}');
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain("internal");
    expect((await push("not json")).status).toBe(400);
  });

  it("does not let pushes postpone the scheduled pull, which resyncs everything", async () => {
    // Five minutes after the first pull: due again, even though pushes arrived since.
    now = new Date("2026-12-15T08:05:00Z");
    const before = pulls;
    expect(await feeds.syncDue()).toEqual([{ sourceId: "ops", ok: true, count: 2 }]);
    expect(pulls).toBe(before + 1);
    // The pull is the source of truth: the pushed alert is not in Alertmanager's list, so it goes.
    expect((await titles()).items).not.toContain("Search p99 above 2s");
  });

  it("shows alerts to an ops:read token only", async () => {
    const tools = async (scopes: ("ops:read" | "media:read")[]) => {
      const mcp = buildMcpServer({ calendar: new CalendarService(new InMemoryEventRepository(), clock), feeds, widgets, audit, clock }, { clientId: "c", scopes });
      const [a, b] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "t", version: "0" });
      await Promise.all([mcp.connect(a), client.connect(b)]);
      const res = await client.callTool({ name: "get_feed_items", arguments: { kinds: ["alert"] } });
      return JSON.parse((res as { content: { text: string }[] }).content[0]!.text) as { title: string }[];
    };
    expect((await tools(["ops:read"])).map((i) => i.title)).toEqual(["Payments 5xx above 5%", "Disk on db-1 full in 6h"]);
    expect(await tools(["media:read"])).toEqual([]);
  });
});

describe("SqliteFeedRepository.applyChanges", () => {
  it("upserts and removes atomically, keeps the pull schedule", async () => {
    const repo = new SqliteFeedRepository(new DatabaseSync(":memory:"));
    const t0 = new Date("2026-12-15T08:00:00Z");
    const t1 = new Date("2026-12-15T08:01:00Z");
    await repo.replaceItems("ops", [{ id: "a", kind: "alert", title: "A" }, { id: "b", kind: "alert", title: "B" }], t0);
    await repo.applyChanges("ops", { upsert: [{ id: "b", kind: "alert", title: "B2" }, { id: "c", kind: "alert", title: "C" }], remove: ["a"] }, t1);
    expect((await repo.query({ sourceIds: ["ops"] })).map((i) => i.title).sort()).toEqual(["B2", "C"]);
    expect(await repo.syncState("ops")).toMatchObject({ lastSuccessAt: t1, lastAttemptAt: t0, itemCount: 2 });
    // A push to a feed never pulled before leaves it due for its first pull.
    await repo.applyChanges("fresh", { upsert: [{ id: "x", kind: "alert", title: "X" }], remove: [] }, t1);
    expect(await repo.syncState("fresh")).toMatchObject({ lastSuccessAt: t1, lastAttemptAt: null, itemCount: 1 });
  });
});
