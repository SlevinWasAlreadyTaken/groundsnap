import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GroundSnapOAuthProvider } from "../src/auth/provider.js";
import { OwnerPassword, SessionSigner } from "../src/auth/secrets.js";
import { InMemoryAuthStore } from "../src/adapters/storage/memory-auth-store.js";
import { InMemoryAuditLog, InMemoryEventRepository } from "../src/adapters/storage/memory.js";
import { CalendarService } from "../src/core/calendar-service.js";
import type { Clock } from "../src/core/ports.js";
import { SyncService } from "../src/core/sync-service.js";
import { AgendaTodayWidget, WidgetRegistry } from "../src/core/widgets.js";
import { createApp, makeConsentRenderer } from "../src/interfaces/http/app.js";
import { fixtureSource } from "./helpers.js";

const PASSWORD = "correct horse battery staple";
const REDIRECT = "https://client.example/callback";

let now = new Date("2026-12-15T08:00:00Z");
const clock: Clock = { now: () => now };

let server: Server;
let base: string;
let store: InMemoryAuthStore;
let audit: InMemoryAuditLog;

beforeAll(async () => {
  process.env.TZ = "UTC";
  server = createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;

  const repo = new InMemoryEventRepository();
  const sources = [fixtureSource("proton", "proton.ics"), fixtureSource("gmail", "gmail.ics")];
  await new SyncService(sources, repo, clock).syncAll();
  const calendar = new CalendarService(repo, clock);
  const widgets = new WidgetRegistry([new AgendaTodayWidget(calendar, sources.map((s) => s.descriptor), clock)]);
  audit = new InMemoryAuditLog();
  store = new InMemoryAuthStore();
  const sessions = new SessionSigner();
  const provider = new GroundSnapOAuthProvider(store, clock, {
    resource: `${base}/mcp`,
    resourceAliases: [base],
    renderConsent: makeConsentRenderer(sessions, clock.now),
  });
  const app = createApp({
    calendar,
    widgets,
    audit,
    clock,
    provider,
    authStore: store,
    owner: new OwnerPassword(PASSWORD),
    sessions,
    publicUrl: new URL(base),
    rateLimit: false,
  });
  server.on("request", app);
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  now = new Date("2026-12-15T08:00:00Z");
});

// ---- helpers: a minimal OAuth client ------------------------------------------------------

const pkce = () => {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
};

async function register(redirect = REDIRECT) {
  const res = await fetch(`${base}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Test client",
      redirect_uris: [redirect],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  return { status: res.status, body: (await res.json()) as { client_id: string; error?: string } };
}

async function startAuthorize(clientId: string, challenge: string, extra: Record<string, string> = {}) {
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "xyz",
    resource: `${base}/mcp`,
    ...extra,
  });
  return fetch(`${base}/authorize?${params}`, { redirect: "manual" });
}

const requestIdOf = (html: string) => /name="request_id" value="([^"]+)"/.exec(html)![1]!;

async function consent(fields: Record<string, string | string[]>, headers: Record<string, string> = { origin: base }) {
  const body = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) for (const one of [v].flat()) body.append(k, one);
  return fetch(`${base}/consent`, { method: "POST", body, headers, redirect: "manual" });
}

async function token(fields: Record<string, string>) {
  const res = await fetch(`${base}/token`, { method: "POST", body: new URLSearchParams(fields) });
  return { status: res.status, body: (await res.json()) as Record<string, string> };
}

/** Runs the whole browser flow and returns tokens for the given scopes. */
async function authorizeAndExchange(scopes: string[]) {
  const { body: client } = await register();
  const { verifier, challenge } = pkce();
  const page = await startAuthorize(client.client_id, challenge);
  const id = requestIdOf(await page.text());
  const res = await consent({ request_id: id, password: PASSWORD, scope: scopes, decision: "approve" });
  const code = new URL(res.headers.get("location")!).searchParams.get("code")!;
  const tokens = await token({
    grant_type: "authorization_code",
    client_id: client.client_id,
    code,
    code_verifier: verifier,
    redirect_uri: REDIRECT,
    resource: `${base}/mcp`,
  });
  return { clientId: client.client_id, code, verifier, ...tokens };
}

async function mcp(accessToken: string | undefined, method: string, params: object = {}) {
  return fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

async function toolNames(accessToken: string) {
  const res = await mcp(accessToken, "tools/list");
  expect(res.status).toBe(200);
  const body = (await res.json()) as { result: { tools: { name: string }[] } };
  return body.result.tools.map((t) => t.name).sort();
}

async function adminCookie() {
  const res = await fetch(`${base}/admin/login`, {
    method: "POST",
    body: new URLSearchParams({ password: PASSWORD }),
    headers: { origin: base },
    redirect: "manual",
  });
  expect(res.status).toBe(303);
  return res.headers.get("set-cookie")!.split(";")[0]!;
}

// ---- tests -------------------------------------------------------------------------------

describe("OAuth 2.1 discovery", () => {
  it("publishes authorization server and protected resource metadata", async () => {
    const as = (await (await fetch(`${base}/.well-known/oauth-authorization-server`)).json()) as Record<string, unknown>;
    expect(as).toMatchObject({
      issuer: `${base}/`,
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      registration_endpoint: `${base}/register`,
      code_challenge_methods_supported: ["S256"],
    });
    const prm = (await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json()) as Record<string, unknown>;
    expect(prm).toMatchObject({ resource: `${base}/mcp`, authorization_servers: [`${base}/`] });
  });

  it("answers an unauthenticated MCP call with 401 and points at the metadata", async () => {
    const res = await mcp(undefined, "tools/list");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain(`resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`);
  });

  it("refuses to register a client whose redirect is plain http on a public host", async () => {
    const { status } = await register("http://evil.example/cb");
    expect(status).toBe(400);
  });
});

describe("authorization code flow", () => {
  it("lets the owner approve a narrowed set of scopes, and enforces them", async () => {
    const t = await authorizeAndExchange(["calendar:read"]);
    expect(t.status).toBe(200);
    expect(t.body.token_type).toBe("Bearer");
    expect(t.body.scope).toBe("calendar:read");
    expect(t.body.access_token).toMatch(/^gs_at_/);

    expect(await toolNames(t.body.access_token!)).toEqual(["list_events", "next_event"]);

    const widget = await fetch(`${base}/widgets/agenda-today/data`, { headers: { authorization: `Bearer ${t.body.access_token}` } });
    expect(widget.status).toBe(403);
    expect(widget.headers.get("www-authenticate")).toContain('error="insufficient_scope"');
  });

  it("asks for the password and rejects a wrong one", async () => {
    const { body: client } = await register();
    const page = await startAuthorize(client.client_id, pkce().challenge);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("Test client wants to read your data");
    const res = await consent({ request_id: requestIdOf(html), password: "wrong password!!", decision: "approve", scope: "calendar:read" });
    expect(res.status).toBe(401);
  });

  it("refuses a consent form posted from another site", async () => {
    const { body: client } = await register();
    const id = requestIdOf(await (await startAuthorize(client.client_id, pkce().challenge)).text());
    const res = await consent({ request_id: id, password: PASSWORD, decision: "approve" }, { origin: "https://evil.example" });
    expect(res.status).toBe(403);
  });

  it("sends access_denied back to the client when the owner denies", async () => {
    const { body: client } = await register();
    const id = requestIdOf(await (await startAuthorize(client.client_id, pkce().challenge)).text());
    const res = await consent({ request_id: id, decision: "deny" });
    const location = new URL(res.headers.get("location")!);
    expect(location.origin + location.pathname).toBe(REDIRECT);
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(location.searchParams.get("state")).toBe("xyz");
  });

  it("rejects unknown scopes and foreign resources before showing the consent page", async () => {
    const { body: client } = await register();
    const badScope = await startAuthorize(client.client_id, pkce().challenge, { scope: "mail:send" });
    expect(new URL(badScope.headers.get("location")!).searchParams.get("error")).toBe("invalid_scope");
    const badResource = await startAuthorize(client.client_id, pkce().challenge, { resource: "https://other.example/mcp" });
    expect(new URL(badResource.headers.get("location")!).searchParams.get("error")).toBe("invalid_target");
  });

  it("rejects a wrong PKCE verifier", async () => {
    const { body: client } = await register();
    const { challenge } = pkce();
    const id = requestIdOf(await (await startAuthorize(client.client_id, challenge)).text());
    const res = await consent({ request_id: id, password: PASSWORD, decision: "approve", scope: "calendar:read" });
    const code = new URL(res.headers.get("location")!).searchParams.get("code")!;
    const t = await token({ grant_type: "authorization_code", client_id: client.client_id, code, code_verifier: pkce().verifier });
    expect(t.status).toBe(400);
    expect(t.body.error).toBe("invalid_grant");
  });

  it("treats a replayed code as a leak: refuses it and revokes what it issued", async () => {
    const t = await authorizeAndExchange(["calendar:read"]);
    const replay = await token({ grant_type: "authorization_code", client_id: t.clientId, code: t.code, code_verifier: t.verifier });
    expect(replay.status).toBe(400);
    expect((await mcp(t.body.access_token, "tools/list")).status).toBe(401);
  });

  it("expires access tokens after an hour", async () => {
    const t = await authorizeAndExchange(["calendar:read"]);
    now = new Date(now.getTime() + 61 * 60 * 1000);
    const res = await mcp(t.body.access_token, "tools/list");
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("Token expired");
  });
});

describe("refresh tokens", () => {
  it("rotate, and a reused refresh token revokes the whole session", async () => {
    const t = await authorizeAndExchange(["calendar:read", "widgets:read"]);
    const r1 = await token({ grant_type: "refresh_token", client_id: t.clientId, refresh_token: t.body.refresh_token! });
    expect(r1.status).toBe(200);
    expect(r1.body.refresh_token).not.toBe(t.body.refresh_token);
    expect(await toolNames(r1.body.access_token!)).toEqual(["get_widget_data", "list_events", "next_event"]);

    const reuse = await token({ grant_type: "refresh_token", client_id: t.clientId, refresh_token: t.body.refresh_token! });
    expect(reuse.status).toBe(400);
    expect((await mcp(r1.body.access_token, "tools/list")).status).toBe(401);
  });

  it("can narrow scopes on refresh but never widen them", async () => {
    const t = await authorizeAndExchange(["calendar:read"]);
    const wider = await token({ grant_type: "refresh_token", client_id: t.clientId, refresh_token: t.body.refresh_token!, scope: "calendar:read widgets:read" });
    expect(wider.status).toBe(400);
    expect(wider.body.error).toBe("invalid_scope");
  });
});

describe("owner admin", () => {
  it("requires a session, and only from this server's own pages", async () => {
    expect(await (await fetch(`${base}/admin`)).text()).toContain("Owner password");
    const res = await fetch(`${base}/admin/login`, { method: "POST", body: new URLSearchParams({ password: PASSWORD }), redirect: "manual" });
    expect(res.status).toBe(403);
  });

  it("revokes a connected client and every token it holds", async () => {
    const t = await authorizeAndExchange(["calendar:read"]);
    const cookie = await adminCookie();
    const page = await (await fetch(`${base}/admin`, { headers: { cookie } })).text();
    expect(page).toContain("Test client");
    const res = await fetch(`${base}/admin/clients/${t.clientId}/revoke`, { method: "POST", headers: { cookie, origin: base }, redirect: "manual" });
    expect(res.status).toBe(303);
    expect((await mcp(t.body.access_token, "tools/list")).status).toBe(401);
    const refresh = await token({ grant_type: "refresh_token", client_id: t.clientId, refresh_token: t.body.refresh_token! });
    expect(refresh.status).toBe(400);
    expect(refresh.body.error).toBe("invalid_client");
  });

  it("issues a device token for a widget, shown once, usable, logged and revocable", async () => {
    const cookie = await adminCookie();
    const created = await fetch(`${base}/admin/devices`, {
      method: "POST",
      headers: { cookie, origin: base },
      body: new URLSearchParams([["label", "iPhone widget"], ["scope", "widgets:read"]]),
    });
    expect(created.status).toBe(201);
    const device = /gs_dt_[A-Za-z0-9_-]+/.exec(await created.text())![0];
    expect([...store.tokens.values()].some((r) => r.hash === device)).toBe(false); // stored hashed

    const data = await fetch(`${base}/widgets/agenda-today/data`, { headers: { authorization: `Bearer ${device}` } });
    expect(data.status).toBe(200);
    expect(((await data.json()) as { widget_id: string }).widget_id).toBe("agenda-today");
    expect(audit.entries.at(-1)).toMatchObject({ clientId: "iPhone widget", action: "widget_data" });

    // A widgets-only token cannot read the calendar tools.
    expect(await toolNames(device)).toEqual(["get_widget_data"]);

    const record = [...store.tokens.values()].find((r) => r.kind === "device")!;
    await fetch(`${base}/admin/devices/${encodeURIComponent(record.clientId)}/revoke`, { method: "POST", headers: { cookie, origin: base } });
    expect((await fetch(`${base}/widgets`, { headers: { authorization: `Bearer ${device}` } })).status).toBe(401);
  });
});
