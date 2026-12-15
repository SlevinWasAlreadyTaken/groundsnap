import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GroundSnapOAuthProvider } from "../src/auth/provider.js";
import { OwnerPassword, SessionSigner } from "../src/auth/secrets.js";
import { InMemoryAuthStore } from "../src/adapters/storage/memory-auth-store.js";
import { InMemoryAuditLog, InMemoryEventRepository } from "../src/adapters/storage/memory.js";
import { InMemoryPluginStore } from "../src/adapters/storage/plugin-store.js";
import { CalendarService } from "../src/core/calendar-service.js";
import type { Clock } from "../src/core/ports.js";
import { SyncService } from "../src/core/sync-service.js";
import { WidgetRegistry } from "../src/core/widgets.js";
import { createApp, makeConsentRenderer } from "../src/interfaces/http/app.js";
import { parseGoogleEvents } from "../src/plugins/google-calendar/index.js";
import { buildFeeds, BUILTIN_PLUGINS } from "../src/plugins/host.js";
import { fixtureSource } from "./helpers.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const PASSWORD = "correct horse battery staple";
const CLIENT_ID = "google-client-id.apps.example";
const CLIENT_SECRET = "google-client-secret-xyz";
const SECRET = "google-channel-token-0123456789abcdef";
const PUBLIC = "https://groundsnap.example";
const CAL = "https://www.googleapis.com/calendar/v3/calendars/primary";

describe("Google Calendar parsing", () => {
  it("maps events, expands nothing itself, and drops cancelled and working-location entries", () => {
    process.env.TZ = "UTC";
    const events = parseGoogleEvents([JSON.parse(fixture("google-events-page1.json")), JSON.parse(fixture("google-events-page2.json"))], "google");
    expect(events.map((e) => e.title)).toEqual(["Team sync", "Holiday", "(no title)"]);
    expect(events[0]).toMatchObject({ uid: "shared-meeting@example.com", location: "Room 2", allDay: false });
    expect(events[0]!.start.toISOString()).toBe("2026-12-15T09:00:00.000Z");
    expect(events[1]).toMatchObject({ allDay: true });
    expect(events[1]!.start.toISOString()).toBe("2026-12-16T00:00:00.000Z");
    expect(events[1]!.end.toISOString()).toBe("2026-12-17T00:00:00.000Z");
    // No iCal UID: falls back to Google's own id.
    expect(events[2]!.uid).toBe("untitled");
  });
});

describe("Google Calendar end to end: connect, pull, push, renew", () => {
  let now = new Date("2026-12-15T08:00:00Z");
  const clock: Clock = { now: () => now };
  let server: Server;
  let base: string;
  let sync: SyncService;
  let calendar: CalendarService;
  const store = new InMemoryPluginStore();
  const calls: { method: string; url: string; body?: string }[] = [];
  let extraEvent: object | undefined;
  let channelCount = 0;

  /** Stands in for accounts.google.com, oauth2.googleapis.com and the Calendar API. */
  const fakeGoogle = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ method, url, ...(init?.body ? { body: String(init.body) } : {}) });
    if (url === "https://oauth2.googleapis.com/token") {
      const body = new URLSearchParams(String(init?.body));
      if (body.get("client_id") !== CLIENT_ID || body.get("client_secret") !== CLIENT_SECRET) return Response.json({ error: "invalid_client" }, { status: 401 });
      if (body.get("grant_type") === "authorization_code" && body.get("code") === "good-code") {
        expect(body.get("redirect_uri")).toBe(`${PUBLIC}/plugins/google/callback`);
        return Response.json({ access_token: "ya-1", refresh_token: "1//refresh", expires_in: 3599 });
      }
      if (body.get("grant_type") === "refresh_token" && body.get("refresh_token") === "1//refresh") {
        return Response.json({ access_token: "ya-2", expires_in: 3599 });
      }
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    if (!new Headers(init?.headers).get("authorization")?.startsWith("Bearer ya-")) return new Response("", { status: 401 });
    if (method === "GET" && url.startsWith(`${CAL}/events?`)) {
      const q = new URL(url).searchParams;
      expect(q.get("singleEvents")).toBe("true");
      if (q.get("pageToken") === "page2") {
        const page = JSON.parse(fixture("google-events-page2.json"));
        if (extraEvent) page.items.push(extraEvent);
        return Response.json(page);
      }
      return new Response(fixture("google-events-page1.json"));
    }
    if (method === "POST" && url === `${CAL}/events/watch`) {
      const body = JSON.parse(String(init?.body));
      expect(body).toMatchObject({ type: "web_hook", address: `${PUBLIC}/hooks/google`, token: SECRET });
      channelCount++;
      return Response.json({ kind: "api#channel", id: body.id, resourceId: `res-${channelCount}`, expiration: String(now.getTime() + 7 * 86_400_000) });
    }
    if (method === "POST" && url === "https://www.googleapis.com/calendar/v3/channels/stop") return new Response(null, { status: 204 });
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;

  beforeAll(async () => {
    process.env.TZ = "UTC";
    server = createServer();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
    const built = buildFeeds(
      [],
      BUILTIN_PLUGINS,
      // The server is reached through a tunnel at an https address; tests call it directly.
      { clock, fetch: fakeGoogle, publicUrl: new URL(PUBLIC), storeFor: () => store, log: () => {} },
      [{ id: "google", label: "Google", plugin: "google-calendar", options: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET }, webhookSecret: SECRET }],
    );
    const repo = new InMemoryEventRepository();
    sync = new SyncService([fixtureSource("proton", "proton.ics"), ...built.calendars], repo, clock);
    calendar = new CalendarService(repo, clock);
    const sessions = new SessionSigner();
    const authStore = new InMemoryAuthStore();
    const app = createApp({
      calendar,
      sync,
      calendarSources: [
        { id: "proton", label: "Proton", kind: "ics" },
        { id: "google", label: "Google", kind: "google-calendar" },
      ],
      plugins: built.mounts,
      webhooks: built.webhooks,
      widgets: new WidgetRegistry([]),
      audit: new InMemoryAuditLog(),
      clock,
      provider: new GroundSnapOAuthProvider(authStore, clock, { resource: `${base}/mcp`, renderConsent: makeConsentRenderer(sessions, clock.now) }),
      authStore,
      owner: new OwnerPassword(PASSWORD),
      sessions,
      publicUrl: new URL(base),
      rateLimit: false,
    });
    server.on("request", app);
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const ownerCookie = async () =>
    (
      await fetch(`${base}/admin/login`, { method: "POST", body: new URLSearchParams({ password: PASSWORD }), headers: { origin: base }, redirect: "manual" })
    ).headers
      .get("set-cookie")!
      .split(";")[0]!;
  const notify = (headers: Record<string, string>) => fetch(`${base}/hooks/google`, { method: "POST", headers });
  const titles = async () =>
    (await calendar.listEvents({ from: new Date("2026-12-15T00:00:00Z"), to: new Date("2026-12-18T00:00:00Z") })).map((e) => `${e.title} [${[...e.sources].sort().join("+")}]`);

  it("reports it is not connected, and offers Connect on the admin page", async () => {
    const results = await sync.syncAll();
    expect(results.find((r) => r.sourceId === "google")).toMatchObject({ ok: false, error: expect.stringContaining("not connected") });
    const page = await (await fetch(`${base}/admin`, { headers: { cookie: await ownerCookie() } })).text();
    expect(page).toContain('href="/plugins/google/connect"');
    expect(page).toContain("click Connect to sign in with Google");
  });

  it("connects with Google, asking for offline, read-only access", async () => {
    const start = await fetch(`${base}/plugins/google/connect`, { headers: { cookie: await ownerCookie() }, redirect: "manual" });
    const authorize = new URL(start.headers.get("location")!);
    expect(authorize.origin + authorize.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(authorize.searchParams)).toMatchObject({
      client_id: CLIENT_ID,
      scope: "https://www.googleapis.com/auth/calendar.events.readonly",
      access_type: "offline",
      prompt: "consent",
      redirect_uri: `${PUBLIC}/plugins/google/callback`,
    });
    const back = await fetch(`${base}/plugins/google/callback?code=good-code&state=${authorize.searchParams.get("state")}`);
    expect(await back.text()).toContain("Google is connected");
    expect(await store.get("refresh_token")).toBe("1//refresh");
  });

  it("pulls the calendar, merges the shared meeting with Proton, and opens a push channel", async () => {
    const results = await sync.syncAll();
    expect(results.find((r) => r.sourceId === "google")).toEqual({ sourceId: "google", ok: true, count: 3 });
    expect(await titles()).toContain("Team sync [google+proton]");
    expect(await titles()).toContain("Holiday [google]");
    expect(await store.get("watch_resource")).toBe("res-1");
    const page = await (await fetch(`${base}/admin`, { headers: { cookie: await ownerCookie() } })).text();
    expect(page).toContain("Push on until 2026-12-22 08:00 UTC.");
  });

  it("refuses a notification without the channel token", async () => {
    const watchId = (await store.get("watch_id"))!;
    expect((await notify({ "x-goog-channel-id": watchId, "x-goog-resource-state": "exists" })).status).toBe(401);
    expect((await notify({ "x-goog-channel-id": watchId, "x-goog-channel-token": "wrong", "x-goog-resource-state": "exists" })).status).toBe(401);
  });

  it("re-syncs the calendar when Google says it changed", async () => {
    const watchId = (await store.get("watch_id"))!;
    const headers = { "x-goog-channel-id": watchId, "x-goog-channel-token": SECRET, "x-goog-resource-id": "res-1" };
    // The hello when a channel opens changes nothing.
    const hello = await notify({ ...headers, "x-goog-resource-state": "sync" });
    expect(await hello.json()).toEqual({ ok: true, upserted: 0, removed: 0 });

    extraEvent = { id: "new1", iCalUID: "dentist@google.com", status: "confirmed", summary: "Dentist", start: { dateTime: "2026-12-16T15:00:00Z" }, end: { dateTime: "2026-12-16T15:30:00Z" } };
    const changed = await notify({ ...headers, "x-goog-resource-state": "exists" });
    expect(changed.status).toBe(202);
    expect(await changed.json()).toEqual({ ok: true, resynced: true, count: 4 });
    expect(await titles()).toContain("Dentist [google]");

    // A call from an old channel (replaced at renewal) is ignored.
    const before = calls.length;
    const stale = await notify({ ...headers, "x-goog-channel-id": "old-channel", "x-goog-resource-state": "exists" });
    expect(await stale.json()).toEqual({ ok: true, upserted: 0, removed: 0 });
    expect(calls.length).toBe(before);
  });

  it("renews the channel a day before it expires, and closes the old one", async () => {
    const oldId = await store.get("watch_id");
    now = new Date("2026-12-21T09:00:00Z"); // under 24 h left
    await sync.syncSource("google");
    expect(await store.get("watch_resource")).toBe("res-2");
    expect(await store.get("watch_id")).not.toBe(oldId);
    const stop = calls.filter((c) => c.url.endsWith("/channels/stop"));
    expect(stop).toHaveLength(1);
    expect(JSON.parse(stop[0]!.body!)).toEqual({ id: oldId, resourceId: "res-1" });
    // Not renewed again while it is fresh.
    await sync.syncSource("google");
    expect(channelCount).toBe(2);
  });
});
