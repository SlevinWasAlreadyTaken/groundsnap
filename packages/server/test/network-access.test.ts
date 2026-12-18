/**
 * Authorization of widget and plugin data routes: bearer tokens on any listener, network identity
 * (Tailscale or WireGuard adapter) only on the network listener. Uses the external icloud-photos
 * plugin, loaded by path as the server does.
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
import { grantSubject, type NetworkIdentity } from "../src/auth/network-identity.js";
import { InMemoryAuthStore } from "../src/adapters/storage/memory-auth-store.js";
import { InMemoryAuditLog, InMemoryEventRepository } from "../src/adapters/storage/memory.js";
import { InMemoryFeedRepository } from "../src/adapters/storage/feeds.js";
import { InMemoryPluginStore } from "../src/adapters/storage/plugin-store.js";
import { TailscaleIdentity } from "../src/adapters/network/tailscale.js";
import { normalizeAddress, WireGuardIdentity } from "../src/adapters/network/wireguard.js";
import { createApp, makeConsentRenderer } from "../src/interfaces/http/app.js";
import { markNetwork } from "../src/interfaces/http/bearer.js";
import { buildFeeds, loadPlugins } from "../src/plugins/host.js";
import { fixedClock } from "./helpers.js";

const PASSWORD = "correct horse battery staple";
const NOW = new Date(2026, 11, 18, 12).toISOString();
const PHOTO = "2020/12/18/IMG_0001.JPG";

async function listen(server: Server): Promise<string> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://localhost:${(server.address() as AddressInfo).port}`;
}

async function startServer(network: NetworkIdentity) {
  const root = mkdtempSync(join(tmpdir(), "network-photos-"));
  mkdirSync(join(root, "2020", "12", "18"), { recursive: true });
  writeFileSync(join(root, ...PHOTO.split("/")), "jpeg bytes");
  const main = createServer();
  const base = await listen(main);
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
  const audit = new InMemoryAuditLog();
  const provider = new GroundSnapOAuthProvider(authStore, clock, { resource: `${base}/mcp`, renderConsent: makeConsentRenderer(sessions, clock.now) });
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
    network,
  });
  main.on("request", app);
  const net = createServer((req, res) => {
    markNetwork(req);
    app(req, res);
  });
  const netBase = await listen(net);
  const close = async () => {
    await new Promise<void>((r) => main.close(() => r()));
    await new Promise<void>((r) => net.close(() => r()));
  };
  return { base, netBase, provider, audit, close };
}

/** Each adapter, with how the private network's front marks a request from the allowed device and from another one. */
const cases: {
  name: string;
  identity: NetworkIdentity;
  device: string;
  as: Record<string, string>;
  other: Record<string, string>;
}[] = [
  {
    name: "Tailscale",
    identity: new TailscaleIdentity(),
    device: "Owner@Example.com",
    as: { "tailscale-user-login": "owner@example.com" },
    other: { "tailscale-user-login": "guest@example.com" },
  },
  {
    name: "WireGuard",
    identity: new WireGuardIdentity({ peers: [{ name: "iphone", address: "10.8.0.2" }, { name: "laptop", address: "fd00::3" }] }),
    device: "iphone",
    // The TLS proxy on the WireGuard interface appends the peer's tunnel address.
    as: { "x-forwarded-for": "203.0.113.9, 10.8.0.2" },
    other: { "x-forwarded-for": "10.8.0.2, 10.8.0.3" },
  },
];

for (const c of cases) {
  describe(`network access through ${c.name}`, () => {
    let s: Awaited<ReturnType<typeof startServer>>;
    beforeAll(async () => {
      s = await startServer(c.identity);
    });
    afterAll(() => s.close());

    it("refuses requests with no credentials on both listeners", async () => {
      expect((await fetch(`${s.base}/plugins/photos/photo/${PHOTO}`)).status).toBe(401);
      expect((await fetch(`${s.netBase}/plugins/photos/photo/${PHOTO}`)).status).toBe(401);
    });

    it("refuses the device until the owner allows it", async () => {
      expect((await fetch(`${s.netBase}/widgets/photos-on-this-day/data`, { headers: c.as })).status).toBe(401);
    });

    it("lets an allowed device read widgets and photos on the network listener, without a token, and audits it", async () => {
      const id = c.identity.normalizeId(c.device)!;
      const grant = await s.provider.createNetworkGrant("iPhone widgets", grantSubject(c.identity, id), ["widgets:read"]);
      expect((await fetch(`${s.netBase}/widgets/photos-on-this-day/data`, { headers: c.as })).status).toBe(200);
      const photo = await fetch(`${s.netBase}/plugins/photos/photo/${PHOTO}`, { headers: c.as });
      expect(photo.status).toBe(200);
      expect(await photo.text()).toBe("jpeg bytes");
      expect((await s.audit.recent(1))[0]!.clientId).toBe(grant.clientId);
    });

    it("refuses another device on the same network", async () => {
      expect((await fetch(`${s.netBase}/plugins/photos/photo/${PHOTO}`, { headers: c.other })).status).toBe(401);
    });

    it("ignores the network's identity on the main listener", async () => {
      expect((await fetch(`${s.base}/plugins/photos/photo/${PHOTO}`, { headers: c.as })).status).toBe(401);
    });

    it("stays within the granted scopes", async () => {
      const mcp = await fetch(`${s.netBase}/mcp`, { method: "POST", headers: { ...c.as, "content-type": "application/json" }, body: "{}" });
      expect([400, 403, 406]).toContain(mcp.status);
    });

    it("still accepts tokens", async () => {
      const { token } = await s.provider.createDeviceToken("Screen", ["widgets:read"]);
      expect((await fetch(`${s.base}/plugins/photos/photo/${PHOTO}`, { headers: { authorization: `Bearer ${token}` } })).status).toBe(200);
      const { token: cal } = await s.provider.createDeviceToken("Calendar screen", ["calendar:read"]);
      expect((await fetch(`${s.base}/plugins/photos/photo/${PHOTO}`, { headers: { authorization: `Bearer ${cal}` } })).status).toBe(403);
    });

    it("stops working once revoked", async () => {
      const grant = (await s.provider.verifyNetworkSubject(grantSubject(c.identity, c.identity.normalizeId(c.device)!)))!;
      await s.provider.revokeDevice(grant.clientId);
      expect((await fetch(`${s.netBase}/plugins/photos/photo/${PHOTO}`, { headers: c.as })).status).toBe(401);
    });
  });
}

describe("network identity adapters", () => {
  it("Tailscale normalizes logins and refuses anything else", () => {
    const t = new TailscaleIdentity();
    expect(t.normalizeId(" You@GitHub ")).toBe("you@github");
    expect(t.normalizeId("not a login")).toBeUndefined();
  });

  it("WireGuard knows only its configured peers and normalizes addresses", () => {
    const w = new WireGuardIdentity({ peers: [{ name: "iphone", address: "10.8.0.2" }] });
    expect(w.knownIds).toEqual(["iphone"]);
    expect(w.normalizeId("laptop")).toBeUndefined();
    expect(normalizeAddress("::FFFF:10.8.0.2")).toBe("10.8.0.2");
    expect(normalizeAddress("[fe80::1%wg0]")).toBe("fe80::1");
    expect(() => new WireGuardIdentity({ peers: [{ name: "a", address: "10.8.0.2" }, { name: "b", address: "::ffff:10.8.0.2" }] })).toThrow(/Two WireGuard peers/);
  });

  it("WireGuard in socket mode reads the connection's address, not headers", () => {
    const w = new WireGuardIdentity({ clientAddress: "socket", peers: [{ name: "iphone", address: "10.8.0.2" }] });
    const req = { headers: { "x-forwarded-for": "10.8.0.2" }, socket: { remoteAddress: "::ffff:10.8.0.9" } } as never;
    expect(w.identify(req)).toBeUndefined();
    const ok = { headers: {}, socket: { remoteAddress: "::ffff:10.8.0.2" } } as never;
    expect(w.identify(ok)).toBe("iphone");
  });

  it("cannot share grants between adapters", () => {
    expect(grantSubject(new TailscaleIdentity(), "iphone")).not.toBe(grantSubject(new WireGuardIdentity({ peers: [{ name: "iphone", address: "10.8.0.2" }] }), "iphone"));
  });
});
