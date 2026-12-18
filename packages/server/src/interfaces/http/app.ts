/**
 * The HTTP entry point (Express, because the MCP SDK's OAuth router is Express-based).
 *
 *   /.well-known/*, /authorize, /token, /register, /revoke   OAuth 2.1 (MCP SDK router + our provider)
 *   /consent                                                  the owner approves or denies a client
 *   /admin                                                    clients, device tokens, audit log (owner session)
 *   POST /mcp                                                 MCP, bearer token required
 *   GET /widgets, /widgets/:id, /widgets/:id/data             widget API, bearer token with widgets:read
 *   /plugins/<feed id>/*                                      a plugin's account connection (e.g. Spotify sign-in)
 *   POST /hooks/<feed id>                                     a push from an outside tool (webhook), feed secret required
 *   GET /health                                               liveness, no auth
 */
import express, { type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from "@modelcontextprotocol/sdk/server/auth/router.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { GroundSnapOAuthProvider } from "../../auth/provider.js";
import type { Principal } from "../../auth/principal.js";
import { ALL_SCOPES, isScope, type Scope } from "../../auth/scopes.js";
import type { OwnerPassword, SessionSigner } from "../../auth/secrets.js";
import type { AuthStore } from "../../auth/store.js";
import type { PluginMount, WebhookMount } from "../../plugins/host.js";
import { isResync, WebhookPayloadError } from "@groundsnap/plugin-api";
import type { SyncService } from "@groundsnap/core";
import { buildMcpServer, type McpDeps } from "../mcp/server.js";
import { requireToken } from "./bearer.js";
import { grantSubject, type NetworkIdentity } from "../../auth/network-identity.js";
import { adminPage, consentPage, layout, loginPage, type AdminView } from "./pages.js";

export interface AppDeps extends McpDeps {
  provider: GroundSnapOAuthProvider;
  authStore: AuthStore;
  owner: OwnerPassword;
  sessions: SessionSigner;
  /** Public origin of this server, e.g. https://home.example. */
  publicUrl: URL;
  /** Express "trust proxy" setting, when running behind a tunnel or reverse proxy. */
  trustProxy?: boolean | number | string;
  /** Set false in tests to turn rate limiting off. */
  rateLimit?: boolean;
  /** Plugin instances with an account connection flow. */
  plugins?: PluginMount[];
  /** Feeds and calendars that accept pushes at POST /hooks/<id>. */
  webhooks?: WebhookMount[];
  /** Calendar sync, to re-sync one calendar when its service pushes "something changed". */
  sync?: SyncService;
  /** Calendar sources, for the admin page. */
  calendarSources?: { id: string; label: string; kind: string }[];
  /** How the network listener identifies devices (Tailscale, WireGuard), when it is on. */
  network?: NetworkIdentity;
}

const SESSION_COOKIE = "gs_owner";

const HTML_HEADERS = {
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "same-origin",
  "Cache-Control": "no-store",
};

function sendHtml(res: Response, status: number, html: string) {
  res.status(status).set(HTML_HEADERS).type("html").send(html);
}

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return undefined;
}

const formList = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(String) : value === undefined ? [] : [String(value)];

export function createApp(deps: AppDeps): express.Express {
  const app = express();
  app.disable("x-powered-by");
  if (deps.trustProxy !== undefined) app.set("trust proxy", deps.trustProxy);

  const origin = deps.publicUrl.origin;
  const mcpUrl = new URL("/mcp", origin);
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(mcpUrl);
  const secureCookie = deps.publicUrl.protocol === "https:";
  const limiter = (max: number) =>
    deps.rateLimit === false
      ? (_req: Request, _res: Response, next: NextFunction) => next()
      : rateLimit({ windowMs: 15 * 60 * 1000, limit: max, standardHeaders: "draft-7", legacyHeaders: false });

  const isOwner = (req: Request) => deps.sessions.verify(readCookie(req, SESSION_COOKIE), deps.clock.now());
  const startSession = (res: Response) =>
    res.cookie(SESSION_COOKIE, deps.sessions.issue(deps.clock.now()), {
      httpOnly: true,
      sameSite: "strict",
      secure: secureCookie,
      path: "/",
      maxAge: 12 * 60 * 60 * 1000,
    });

  /** Owner forms must come from our own pages (CSRF), on top of the SameSite=Strict cookie. */
  const sameOrigin = (req: Request, res: Response, next: NextFunction) => {
    const from = req.headers.origin ?? (req.headers.referer ? new URL(req.headers.referer).origin : undefined);
    if (from !== origin) {
      sendHtml(res, 403, layout("Forbidden", "<h1>This form must be sent from this server's own page.</h1>"));
      return;
    }
    next();
  };

  app.get("/health", (_req, res) => {
    res.json({ ok: true });
  });

  // ---- OAuth 2.1 authorization server (MCP SDK router) --------------------------------
  app.use(
    mcpAuthRouter({
      provider: deps.provider,
      issuerUrl: new URL(origin),
      resourceServerUrl: mcpUrl,
      scopesSupported: [...ALL_SCOPES],
      resourceName: "GroundSnap",
      ...(deps.rateLimit === false
        ? {
            authorizationOptions: { rateLimit: false },
            tokenOptions: { rateLimit: false },
            clientRegistrationOptions: { rateLimit: false },
            revocationOptions: { rateLimit: false },
          }
        : {}),
    }),
  );
  // Some clients probe the root path before the path-specific one (RFC 9728 §3.1).
  app.get("/.well-known/oauth-protected-resource", (_req, res) => {
    res.json({
      resource: mcpUrl.href,
      authorization_servers: [new URL(origin).href],
      scopes_supported: ALL_SCOPES,
      resource_name: "GroundSnap",
    });
  });

  const form = express.urlencoded({ extended: false, limit: "16kb" });

  // ---- Consent ---------------------------------------------------------------------------
  app.post("/consent", limiter(30), form, sameOrigin, async (req, res, next) => {
    try {
      const id = String(req.body.request_id ?? "");
      const pending = deps.provider.getPending(id);
      if (!pending) {
        sendHtml(res, 400, layout("Expired", "<h1>This request expired.</h1><p>Start again from the application.</p>"));
        return;
      }
      if (req.body.decision === "deny") {
        res.redirect(302, deps.provider.deny(id));
        return;
      }
      let owner = isOwner(req);
      if (!owner && deps.owner.verify(String(req.body.password ?? ""))) {
        owner = true;
        startSession(res);
      }
      if (!owner) {
        sendHtml(res, 401, consentPage(pending, false, "Wrong password."));
        return;
      }
      res.redirect(302, await deps.provider.approve(id, formList(req.body.scope)));
    } catch (err) {
      next(err);
    }
  });

  // ---- Admin -----------------------------------------------------------------------------
  const adminView = async (extra?: Partial<AdminView>): Promise<AdminView> => {
    const fresh = deps.feeds ? await deps.feeds.freshness() : {};
    const mounts = new Map((deps.plugins ?? []).map((m) => [m.instanceId, m]));
    const hooks = new Set((deps.webhooks ?? []).map((h) => h.feedId));
    const calendarRows = (deps.calendarSources ?? []).map((c) => ({ id: c.id, label: c.label, plugin: c.kind, domain: "calendar" }));
    const feeds = await Promise.all(
      [...calendarRows, ...(deps.feeds?.descriptors() ?? [])].map(async (d) => {
        const calState = d.domain === "calendar" ? deps.sync?.state(d.id) : undefined;
        const mount = mounts.get(d.id);
        return {
          id: d.id,
          label: d.label,
          plugin: d.plugin,
          domain: d.domain,
          lastSuccessAt: d.domain === "calendar" ? (calState?.lastSuccessAt?.toISOString() ?? null) : (fresh[d.id]?.last_success_at ?? null),
          lastError: d.domain === "calendar" ? (calState?.lastError ?? null) : (fresh[d.id]?.last_error ?? null),
          ...(hooks.has(d.id) ? { webhookUrl: new URL(`/hooks/${encodeURIComponent(d.id)}`, origin).href } : {}),
          ...(mount ? { setup: await mount.status().catch(() => ({ connected: false, detail: "Status unavailable" })) } : {}),
        };
      }),
    );
    return {
      clients: await deps.authStore.listClients(),
      devices: await deps.authStore.listDeviceTokens(),
      audit: await deps.audit.recent(50),
      feeds,
      ...(deps.network
        ? { network: { label: deps.network.label, idLabel: deps.network.idLabel, ...(deps.network.knownIds ? { knownIds: [...deps.network.knownIds] } : {}) } }
        : {}),
      ...extra,
    };
  };
  const requireOwner = (req: Request, res: Response, next: NextFunction) => {
    if (isOwner(req)) return next();
    sendHtml(res, 401, loginPage());
  };

  app.get("/admin", async (req, res, next) => {
    try {
      if (!isOwner(req)) return sendHtml(res, 200, loginPage());
      sendHtml(res, 200, adminPage(await adminView(), ALL_SCOPES));
    } catch (err) {
      next(err);
    }
  });
  app.post("/admin/login", limiter(10), form, sameOrigin, (req, res) => {
    if (!deps.owner.verify(String(req.body.password ?? ""))) return sendHtml(res, 401, loginPage("Wrong password."));
    startSession(res);
    res.redirect(303, "/admin");
  });
  app.post("/admin/logout", form, sameOrigin, (_req, res) => {
    res.clearCookie(SESSION_COOKIE, { path: "/" });
    res.redirect(303, "/admin");
  });
  app.post("/admin/clients/:id/revoke", form, sameOrigin, requireOwner, async (req, res, next) => {
    try {
      await deps.provider.revokeClient(String(req.params.id));
      res.redirect(303, "/admin");
    } catch (err) {
      next(err);
    }
  });
  app.post("/admin/devices", form, sameOrigin, requireOwner, async (req, res, next) => {
    try {
      const label = String(req.body.label ?? "").trim();
      const scopes = formList(req.body.scope);
      if (!label || scopes.length === 0) return sendHtml(res, 400, adminPage(await adminView(), ALL_SCOPES));
      const { token, record } = await deps.provider.createDeviceToken(label, scopes);
      await deps.audit.record({ at: deps.clock.now(), clientId: "owner", action: "device_token_created", detail: { label: record.label, scopes: record.scopes } });
      sendHtml(res, 201, adminPage(await adminView({ newDeviceToken: { label: record.label ?? label, token } }), ALL_SCOPES));
    } catch (err) {
      next(err);
    }
  });
  app.post("/admin/network-devices", form, sameOrigin, requireOwner, async (req, res, next) => {
    try {
      const network = deps.network;
      const label = String(req.body.label ?? "").trim();
      const id = network?.normalizeId(String(req.body.device ?? ""));
      const scopes = formList(req.body.scope);
      let record;
      try {
        if (!network) throw new Error("No network listener is configured (spec.network in the Server config)");
        if (!id) throw new Error(`Not a valid ${network.idLabel}`);
        record = await deps.provider.createNetworkGrant(label, grantSubject(network, id), scopes);
      } catch (err) {
        return sendHtml(res, 400, adminPage(await adminView({ error: err instanceof Error ? err.message : "Invalid input" }), ALL_SCOPES));
      }
      await deps.audit.record({
        at: deps.clock.now(),
        clientId: "owner",
        action: "network_device_allowed",
        detail: { label: record.label, device: record.subject, scopes: record.scopes },
      });
      res.redirect(303, "/admin");
    } catch (err) {
      next(err);
    }
  });
  app.post("/admin/devices/:id/revoke", form, sameOrigin, requireOwner, async (req, res, next) => {
    try {
      await deps.provider.revokeDevice(String(req.params.id));
      res.redirect(303, "/admin");
    } catch (err) {
      next(err);
    }
  });

  app.post("/admin/feeds/sync", form, sameOrigin, requireOwner, async (_req, res, next) => {
    try {
      await Promise.all([deps.feeds?.syncDue(true), deps.sync?.syncAll()]);
      res.redirect(303, "/admin");
    } catch (err) {
      next(err);
    }
  });

  // ---- Plugin routes: account connections (owner) and data routes (authorized clients) ----
  for (const mount of deps.plugins ?? []) {
    const requireScope = (...scopes: string[]) => {
      const unknown = scopes.filter((s) => !isScope(s));
      // Fail closed: a plugin asking for a scope the server does not know gets no route at all.
      if (scopes.length === 0 || unknown.length > 0) throw new Error(`Plugin ${mount.instanceId}: unknown scope(s) ${unknown.join(", ") || "(none)"}`);
      const check = requireToken(deps.provider, resourceMetadataUrl, scopes as Scope[], deps.network);
      return (req: Request, res: Response, next: NextFunction) =>
        void check(req, res, () => {
          const principal = res.locals.principal as Principal;
          deps.audit
            .record({ at: deps.clock.now(), clientId: principal.clientId, action: `plugin:${mount.instanceId}`, detail: { path: req.path } })
            .then(() => next(), next);
        });
    };
    app.use(`/plugins/${encodeURIComponent(mount.instanceId)}`, limiter(120), mount.router(requireOwner, requireScope));
  }

  // ---- Webhooks (push from outside tools) ------------------------------------------------
  // Transport only: auth, size and rate limits, audit. The plugin turns the payload into changes.
  const hooks = new Map((deps.webhooks ?? []).map((h) => [h.feedId, h]));
  const rawBody = express.raw({ type: () => true, limit: "1mb" });
  app.post("/hooks/:feedId", limiter(600), rawBody, async (req, res, next) => {
    try {
      const feedId = String(req.params.feedId);
      const hook = hooks.get(feedId);
      if (!hook) return void res.status(404).json({ error: "unknown webhook" });
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      let body: unknown;
      try {
        body = raw.length ? JSON.parse(raw.toString("utf8")) : undefined;
      } catch {
        body = undefined;
      }
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : v]));
      const request = { body, raw, headers };
      if (!(await hook.authenticate(request))) {
        await deps.audit.record({ at: deps.clock.now(), clientId: `webhook:${feedId}`, action: "webhook_rejected" });
        return void res.status(401).json({ error: "unauthorized" });
      }
      let changes;
      try {
        changes = await hook.receive(request);
      } catch (err) {
        // Never echo the payload back: it may hold internal data.
        const badPayload = err instanceof WebhookPayloadError || (err instanceof Error && err.name === "ZodError");
        if (badPayload) return void res.status(400).json({ error: "payload not understood" });
        // The plugin could not finish (its tool's API failed): ask the caller to retry later.
        console.error(`webhook ${feedId}: ${err instanceof Error ? err.message : String(err)}`);
        return void res.status(503).set("Retry-After", "60").json({ error: "try again later" });
      }
      let result: Record<string, unknown>;
      if (isResync(changes)) {
        // The payload only said "something changed": pull that source now (concurrent calls share one run).
        const synced = hook.target === "calendar" ? await deps.sync?.syncSource(feedId) : await deps.feeds?.syncOne(feedId);
        if (!synced?.ok) {
          console.error(`webhook ${feedId}: resync failed: ${synced?.error ?? "no sync service"}`);
          return void res.status(503).set("Retry-After", "60").json({ error: "try again later" });
        }
        result = { resynced: true, count: synced.count ?? 0 };
      } else if (changes.upsert.length === 0 && changes.remove.length === 0) {
        result = { upserted: 0, removed: 0 }; // e.g. a subscription handshake
      } else if (hook.target === "feed" && deps.feeds) {
        result = await deps.feeds.ingest(feedId, changes);
      } else {
        throw new Error(`webhook ${feedId}: item changes for a ${hook.target}`);
      }
      await deps.audit.record({ at: deps.clock.now(), clientId: `webhook:${feedId}`, action: "webhook", detail: result });
      res.status(202).json({ ok: true, ...result });
    } catch (err) {
      next(err);
    }
  });

  // ---- MCP ------------------------------------------------------------------------------
  const anyToken = requireToken(deps.provider, resourceMetadataUrl, undefined, deps.network);
  app.post("/mcp", anyToken, express.json({ limit: "1mb" }), async (req, res, next) => {
    try {
      const principal = res.locals.principal as Principal;
      const server = buildMcpServer(deps, principal);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      next(err);
    }
  });
  app.all("/mcp", (_req, res) => {
    res.set("Allow", "POST").status(405).json({ error: "method_not_allowed" });
  });

  // ---- Widget API -----------------------------------------------------------------------
  const widgetsToken = requireToken(deps.provider, resourceMetadataUrl, "widgets:read", deps.network);
  app.get("/widgets", widgetsToken, (_req, res) => {
    res.json(deps.widgets.list());
  });
  app.get("/widgets/:id", widgetsToken, (req, res) => {
    const provider = deps.widgets.get(String(req.params.id));
    if (!provider) return void res.status(404).json({ error: "unknown widget" });
    res.json(provider.descriptor);
  });
  app.get("/widgets/:id/data", widgetsToken, async (req, res, next) => {
    try {
      const id = String(req.params.id);
      const provider = deps.widgets.get(id);
      if (!provider) return void res.status(404).json({ error: "unknown widget" });
      const principal = res.locals.principal as Principal;
      await deps.audit.record({ at: deps.clock.now(), clientId: principal.label ?? principal.clientId, action: "widget_data", detail: { id } });
      res.set("Cache-Control", "no-store").json(await provider.snapshot());
    } catch (err) {
      next(err);
    }
  });

  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: "not found" });
  });
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    if (!res.headersSent) res.status(500).json({ error: "internal error" });
  });

  return app;
}

/** The consent page renderer the provider calls from /authorize. */
export function makeConsentRenderer(sessions: SessionSigner, now: () => Date) {
  return (pending: Parameters<typeof consentPage>[0], res: Response) => {
    const owner = sessions.verify(readCookie(res.req, SESSION_COOKIE), now());
    sendHtml(res, 200, consentPage(pending, owner));
  };
}
