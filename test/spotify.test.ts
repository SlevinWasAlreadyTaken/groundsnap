import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GroundSnapOAuthProvider } from "../src/auth/provider.js";
import { OwnerPassword, SessionSigner } from "../src/auth/secrets.js";
import { InMemoryAuthStore } from "../src/adapters/storage/memory-auth-store.js";
import { InMemoryAuditLog, InMemoryEventRepository } from "../src/adapters/storage/memory.js";
import { InMemoryFeedRepository } from "../src/adapters/storage/feeds.js";
import { InMemoryPluginStore } from "../src/adapters/storage/plugin-store.js";
import { CalendarService } from "../src/core/calendar-service.js";
import { FeedService } from "../src/core/feeds.js";
import { WidgetRegistry } from "../src/core/widgets.js";
import { createApp, makeConsentRenderer } from "../src/interfaces/http/app.js";
import { buildFeeds, BUILTIN_PLUGINS } from "../src/plugins/host.js";
import { fixedClock } from "./helpers.js";

const PASSWORD = "correct horse battery staple";
const CLIENT_ID = "spotify-client-id-123";
const CLIENT_SECRET = "spotify-client-secret-456";
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");

let server: Server;
let base: string;
let feeds: FeedService;
let widgets: WidgetRegistry;
const store = new InMemoryPluginStore();
const spotifyCalls: { url: string; init?: RequestInit }[] = [];
let refreshCount = 0;

/** Stands in for accounts.spotify.com and api.spotify.com. */
const fakeSpotify = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  spotifyCalls.push({ url, ...(init ? { init } : {}) });
  if (url === "https://accounts.spotify.com/api/token") {
    const expected = `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString("base64")}`;
    if (new Headers(init?.headers).get("authorization") !== expected) return new Response("{}", { status: 401 });
    const body = new URLSearchParams(String(init?.body));
    if (body.get("grant_type") === "authorization_code" && body.get("code") === "good-code") {
      return Response.json({ access_token: "at-1", refresh_token: "rt-1", expires_in: 3600 });
    }
    if (body.get("grant_type") === "refresh_token" && body.get("refresh_token")?.startsWith("rt-")) {
      refreshCount++;
      return Response.json({ access_token: `at-r${refreshCount}`, refresh_token: `rt-${refreshCount + 1}`, expires_in: 3600 });
    }
    return Response.json({ error: "invalid_grant" }, { status: 400 });
  }
  if (url.startsWith("https://api.spotify.com/v1/")) {
    if (!new Headers(init?.headers).get("authorization")?.startsWith("Bearer at-")) return new Response("", { status: 401 });
    if (url.endsWith("/me/player/currently-playing")) return new Response(fixture("spotify-current.json"));
    if (url.includes("/me/player/recently-played")) return new Response(fixture("spotify-recent.json"));
  }
  return new Response("unexpected", { status: 500 });
}) as typeof fetch;

beforeAll(async () => {
  server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
  const clock = fixedClock("2026-12-15T08:00:00Z");
  const built = buildFeeds(
    [{ id: "music", label: "Spotify", plugin: "spotify", options: { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET } }],
    BUILTIN_PLUGINS,
    { clock, fetch: fakeSpotify, publicUrl: new URL(base), storeFor: () => store, log: () => {} },
  );
  feeds = new FeedService(built.sources, new InMemoryFeedRepository(), clock);
  widgets = new WidgetRegistry(built.widgets(feeds));
  const sessions = new SessionSigner();
  const authStore = new InMemoryAuthStore();
  const app = createApp({
    calendar: new CalendarService(new InMemoryEventRepository(), clock),
    feeds,
    plugins: built.mounts,
    widgets,
    audit: new InMemoryAuditLog(),
    clock,
    provider: new GroundSnapOAuthProvider(authStore, clock, {
      resource: `${base}/mcp`,
      renderConsent: makeConsentRenderer(sessions, clock.now),
    }),
    authStore,
    owner: new OwnerPassword(PASSWORD),
    sessions,
    publicUrl: new URL(base),
    rateLimit: false,
  });
  server.on("request", app);
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

async function ownerCookie(): Promise<string> {
  const res = await fetch(`${base}/admin/login`, {
    method: "POST",
    body: new URLSearchParams({ password: PASSWORD }),
    headers: { origin: base },
    redirect: "manual",
  });
  return res.headers.get("set-cookie")!.split(";")[0]!;
}

describe("Spotify plugin", () => {
  it("fails to sync until connected, and the admin page offers Connect", async () => {
    const [r] = await feeds.syncDue(true);
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("not connected") });
    const page = await (await fetch(`${base}/admin`, { headers: { cookie: await ownerCookie() } })).text();
    expect(page).toContain('href="/plugins/music/connect"');
    expect(page).toContain("click Connect to sign in with Spotify");
    expect(page).not.toContain("Spotify is not connected yet");
  });

  it("only lets the owner start the sign-in", async () => {
    const res = await fetch(`${base}/plugins/music/connect`, { redirect: "manual" });
    expect(res.status).toBe(401);
  });

  it("connects through the authorization code flow and syncs", async () => {
    const start = await fetch(`${base}/plugins/music/connect`, { headers: { cookie: await ownerCookie() }, redirect: "manual" });
    expect(start.status).toBe(302);
    const authorize = new URL(start.headers.get("location")!);
    expect(authorize.origin + authorize.pathname).toBe("https://accounts.spotify.com/authorize");
    expect(authorize.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(authorize.searchParams.get("redirect_uri")).toBe(`${base}/plugins/music/callback`);
    expect(authorize.searchParams.get("scope")).toBe("user-read-currently-playing user-read-recently-played");
    const state = authorize.searchParams.get("state")!;

    // A forged or replayed state is refused.
    expect((await fetch(`${base}/plugins/music/callback?code=good-code&state=forged`)).status).toBe(400);

    // Spotify sends the browser back, without the owner cookie.
    const back = await fetch(`${base}/plugins/music/callback?code=good-code&state=${state}`);
    expect(back.status).toBe(200);
    expect(await back.text()).toContain("Spotify is connected");
    expect(await store.get("refresh_token")).toBe("rt-1");
    expect((await fetch(`${base}/plugins/music/callback?code=good-code&state=${state}`)).status).toBe(400);

    const [r] = await feeds.syncDue(true);
    expect(r).toMatchObject({ ok: true, count: 3 });
    // The rotated refresh token is kept.
    expect(await store.get("refresh_token")).toBe("rt-2");
    const snapshot = await widgets.get("spotify-now")!.snapshot();
    expect(snapshot.data.highlight).toMatchObject({ kind: "now_playing", title: "Morning Tune" });
    expect((snapshot.data.items as { title: string }[]).map((i) => i.title)).toEqual(["Earlier Song", "First Song"]);

    // The client secret only ever goes to the token endpoint.
    const leaked = spotifyCalls.filter((c) => !c.url.startsWith("https://accounts.spotify.com/api/token") && JSON.stringify(c).includes(CLIENT_SECRET));
    expect(leaked).toEqual([]);
  });

  it("reports an error from Spotify instead of crashing", async () => {
    const res = await fetch(`${base}/plugins/music/callback?error=access_denied&state=whatever`);
    expect(res.status).toBe(400);
  });
});
