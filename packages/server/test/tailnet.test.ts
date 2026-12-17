/**
 * Authorization of widget and plugin data routes: bearer tokens on any listener, Tailscale identity
 * only on the tailnet listener. Uses the external icloud-photos plugin, loaded by path as the
 * server does.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CalendarService, FeedService, WidgetRegistry } from "@groundsnap/core";
import { GroundSnapOAuthProvider } from "../src/auth/provider.js";
import { OwnerPassword, SessionSigner } from "../src/auth/secrets.js";
import { InMemoryAuthStore } from "../src/adapters/storage/memory-auth-store.js";
import { InMemoryAuditLog, InMemoryEventRepository } from "../src/adapters/storage/memory.js";
import { InMemoryFeedRepository } from "../src/adapters/storage/feeds.js";
import { InMemoryPluginStore } from "../src/adapters/storage/plugin-store.js";
import { createApp, makeConsentRenderer } from "../src/interfaces/http/app.js";
import { markTailnet } from "../src/interfaces/http/bearer.js";
import { buildFeeds, loadPlugins } from "../src/plugins/host.js";
import { fixedClock } from "./helpers.js";

const PASSWORD = "correct horse battery staple";
const NOW = new Date(2026, 11, 18, 12).toISOString();
const LOGIN = "Owner@Example.com";
const PHOTO = "2020/12/18/IMG_0001.JPG";

let publicServer: Server;
let tailnetServer: Server;
let base: string;
let tailnetBase: string;
let provider: GroundSnapOAuthProvider;
const audit = new InMemoryAuditLog();

async function listen(server: Server): Promise<string> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://localhost:${(server.address() as AddressInfo).port}`;
}

beforeAll(async () => {
  const root = mkdtempSync(join(tmpdir(), "tailnet-photos-"));
  mkdirSync(join(root, "2020", "12", "18"), { recursive: true });
  writeFileSync(join(root, ...PHOTO.split("/")), "jpeg bytes");

  publicServer = createServer();
  base = await listen(publicServer);
  const clock = fixedClock(NOW);
  const plugins = await loadPlugins([new URL("../../../plugins/icloud-photos/index.ts", import.meta.url).pathname]);
  const built = buildFeeds([{ id: "photos", label: "Photos", plugin: "icloud-photos", options: { directory: root } }], plugins, {
    clock,
    fetch: (() => Promise.reject(new Error("offline"))) as typeof fetch,
    publicUrl: new URL(base),
    storeFor: () => new InMemoryPluginStore(),
    log: () => {},
  });
  const feeds = new FeedService(built.sources, new InMemoryFeedRepository(), clock);
  await feeds.syncDue(true);
  const sessions = new SessionSigner();
  const authStore = new InMemoryAuthStore();
  provider = new GroundSnapOAuthProvider(authStore, clock, { resource: `${base}/mcp`, renderConsent: makeConsentRenderer(sessions, clock.now) });
  const app = createApp({
    calendar: new CalendarService(new InMemoryEventRepository(), clock),
    feeds,
    plugins: built.mounts,
    widgets: new WidgetRegistry(built.widgets(feeds)),
    audit,
    clock,
    provider,
    authStore,
    owner: new OwnerPassword(PASSWORD),
    sessions,
    publicUrl: new URL(base),
    rateLimit: false,
  });
  publicServer.on("request", app);
  tailnetServer = createServer((req, res) => {
    markTailnet(req);
    app(req, res);
  });
  tailnetBase = await listen(tailnetServer);
});
afterAll(async () => {
  await new Promise<void>((r) => publicServer.close(() => r()));
  await new Promise<void>((r) => tailnetServer.close(() => r()));
});

const asTailscale = (login: string) => ({ "tailscale-user-login": login });

describe("photo routes are behind GroundSnap's authorization", () => {
  it("refuses a request with no credentials, on both listeners", async () => {
    expect((await fetch(`${base}/plugins/photos/photo/${PHOTO}`)).status).toBe(401);
    expect((await fetch(`${tailnetBase}/plugins/photos/photo/${PHOTO}`)).status).toBe(401);
  });

  it("serves a photo to a device token with widgets:read, and audits it", async () => {
    const { token } = await provider.createDeviceToken("Screen", ["widgets:read"]);
    const res = await fetch(`${base}/plugins/photos/photo/${PHOTO}`, { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("jpeg bytes");
    const last = (await audit.recent(1))[0]!;
    expect(last).toMatchObject({ action: "plugin:photos", detail: { path: `/photo/${PHOTO}` } });
  });

  it("refuses a token without a photo scope", async () => {
    const { token } = await provider.createDeviceToken("Calendar screen", ["calendar:read"]);
    const res = await fetch(`${base}/plugins/photos/photo/${PHOTO}`, { headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(403);
  });

  it("links photos from the widget snapshot to the guarded route", async () => {
    const { token } = await provider.createDeviceToken("Widget", ["widgets:read"]);
    const snap = (await (await fetch(`${base}/widgets/photos-on-this-day/data`, { headers: { authorization: `Bearer ${token}` } })).json()) as {
      data: { photos: { image_url: string }[] };
    };
    expect(snap.data.photos[0]!.image_url).toBe(`${base}/plugins/photos/photo/${PHOTO}`);
  });
});

describe("Tailscale identity", () => {
  it("is refused until the owner allows the login", async () => {
    const res = await fetch(`${tailnetBase}/widgets/photos-on-this-day/data`, { headers: asTailscale(LOGIN) });
    expect(res.status).toBe(401);
  });

  it("lets an allowed login read widgets and photos on the tailnet listener, without a token", async () => {
    const grant = await provider.createTailnetGrant("iPhone widgets", LOGIN, ["widgets:read"]);
    expect(grant.subject).toBe("owner@example.com");
    expect((await fetch(`${tailnetBase}/widgets/photos-on-this-day/data`, { headers: asTailscale("owner@example.com") })).status).toBe(200);
    const photo = await fetch(`${tailnetBase}/plugins/photos/photo/${PHOTO}`, { headers: asTailscale(LOGIN) });
    expect(photo.status).toBe(200);
    expect((await audit.recent(1))[0]!.clientId).toBe(grant.clientId);
  });

  it("ignores the Tailscale header on the public listener", async () => {
    const res = await fetch(`${base}/plugins/photos/photo/${PHOTO}`, { headers: asTailscale(LOGIN) });
    expect(res.status).toBe(401);
  });

  it("stays within the granted scopes", async () => {
    expect((await fetch(`${tailnetBase}/plugins/photos/photo/${PHOTO}`, { headers: asTailscale(LOGIN) })).status).toBe(200);
    const mcp = await fetch(`${tailnetBase}/mcp`, { method: "POST", headers: { ...asTailscale(LOGIN), "content-type": "application/json" }, body: "{}" });
    expect([400, 403, 406]).toContain(mcp.status); // authenticated, but this grant has no MCP data scope
  });

  it("cannot be used as a bearer token", async () => {
    const res = await fetch(`${base}/widgets`, { headers: { authorization: `Bearer tailnet:${LOGIN}` } });
    expect(res.status).toBe(401);
  });

  it("stops working once revoked", async () => {
    const grant = (await provider.verifyTailnetLogin(LOGIN))!;
    await provider.revokeDevice(grant.clientId);
    expect((await fetch(`${tailnetBase}/plugins/photos/photo/${PHOTO}`, { headers: asTailscale(LOGIN) })).status).toBe(401);
  });

  it("refuses a second grant for the same login while one is active", async () => {
    await provider.createTailnetGrant("Phone", "someone@github", ["widgets:read"]);
    await expect(provider.createTailnetGrant("Phone again", "SOMEONE@github", ["widgets:read"])).rejects.toThrow(/already allowed/);
    await expect(provider.createTailnetGrant("Bad", "not a login", ["widgets:read"])).rejects.toThrow(/Tailscale login/);
  });
});
