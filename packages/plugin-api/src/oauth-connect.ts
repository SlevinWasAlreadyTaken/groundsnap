/**
 * "Connect your account" for plugins whose service uses OAuth 2.0 with your own app (Spotify,
 * Google...). The owner clicks Connect on the admin page, signs in at the service, and the service
 * sends the browser back to /plugins/<instance id>/callback. The refresh token is kept in the
 * plugin's store; access tokens are refreshed on demand and kept in memory only.
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { FeedInstance, PluginContext, PluginSetup } from "./contract.js";

export interface OAuthService {
  /** Shown to the owner: "Spotify", "Google". */
  name: string;
  authorizeUrl: string;
  tokenUrl: string;
  /** Space-separated scopes. */
  scopes: string;
  /** How the app authenticates at the token endpoint: HTTP Basic, or client_id/secret in the body. */
  clientAuth: "basic" | "post";
  /** Extra authorize parameters, e.g. Google's access_type=offline. */
  authorizeParams?: Record<string, string>;
}

export interface OAuthAppOptions {
  clientId: string;
  clientSecret: string;
}

const STATE_TTL_MS = 10 * 60 * 1000;
const tokenResponse = z.object({ access_token: z.string(), refresh_token: z.string().optional(), expires_in: z.number() });

export const redirectUri = (ctx: PluginContext, instanceId: string) => new URL(`/plugins/${instanceId}/callback`, ctx.publicUrl).href;

async function tokenRequest(service: OAuthService, app: OAuthAppOptions, ctx: PluginContext, params: Record<string, string>) {
  const body = new URLSearchParams(params);
  const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
  if (service.clientAuth === "basic") {
    headers.authorization = `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString("base64")}`;
  } else {
    body.set("client_id", app.clientId);
    body.set("client_secret", app.clientSecret);
  }
  const res = await ctx.fetch(service.tokenUrl, { method: "POST", headers, body, signal: AbortSignal.timeout(20_000) });
  // Never include the response body: it can echo the request.
  if (!res.ok) throw new Error(`${service.name} token endpoint: HTTP ${res.status}`);
  return tokenResponse.parse(await res.json());
}

/** Access tokens for one connected instance. */
export function oauthAccess(service: OAuthService, instance: FeedInstance<OAuthAppOptions>, ctx: PluginContext) {
  let access: { token: string; expiresAt: number } | undefined;
  return {
    async token(): Promise<string> {
      if (access && access.expiresAt > ctx.clock.now().getTime() + 30_000) return access.token;
      const refresh = await ctx.store.get("refresh_token");
      if (!refresh) throw new Error(`${service.name} is not connected yet: use Connect on the admin page`);
      const t = await tokenRequest(service, instance.options, ctx, { grant_type: "refresh_token", refresh_token: refresh });
      // Some services rotate the refresh token; keep the newest one.
      if (t.refresh_token) await ctx.store.set("refresh_token", t.refresh_token);
      access = { token: t.access_token, expiresAt: ctx.clock.now().getTime() + t.expires_in * 1000 };
      return access.token;
    },
    /** After a 401: drop the cached access token so the next call refreshes it. */
    invalidate() {
      access = undefined;
    },
  };
}

const page = (title: string, message: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><p>${message}</p><p><a href="/admin">Back to the admin page</a></p>`;

/** The admin-page status and the /connect and /callback routes. */
export function oauthSetup<Options extends OAuthAppOptions>(
  service: OAuthService,
  extraStatus?: (instance: FeedInstance<Options>, ctx: PluginContext) => Promise<string | undefined>,
): PluginSetup<Options> {
  return {
    async status(instance, ctx) {
      const connected = Boolean(await ctx.store.get("refresh_token"));
      if (!connected) return { connected, detail: `Not connected: click Connect to sign in with ${service.name}.` };
      const detail = await extraStatus?.(instance, ctx);
      return detail ? { connected, detail } : { connected };
    },

    routes(router, instance, ctx, requireOwner) {
      // Owner only: start the sign-in.
      router.get("/connect", requireOwner, async (_req, res) => {
        const state = randomBytes(24).toString("base64url");
        await ctx.store.set(`state:${state}`, String(ctx.clock.now().getTime() + STATE_TTL_MS));
        const url = new URL(service.authorizeUrl);
        url.search = new URLSearchParams({
          response_type: "code",
          client_id: instance.options.clientId,
          scope: service.scopes,
          redirect_uri: redirectUri(ctx, instance.id),
          state,
          ...service.authorizeParams,
        }).toString();
        res.redirect(302, url.href);
      });

      // The service sends the browser back here. The owner cookie is SameSite=Strict and is not sent
      // on this cross-site redirect, so the single-use state (only an owner can create one) is the check.
      router.get("/callback", async (req, res) => {
        const state = String(req.query.state ?? "");
        const expires = state ? await ctx.store.get(`state:${state}`) : undefined;
        if (state) await ctx.store.delete(`state:${state}`);
        if (!expires || Number(expires) < ctx.clock.now().getTime()) {
          res.status(400).type("text").send("This sign-in link expired. Start again from the admin page.");
          return;
        }
        if (req.query.error || !req.query.code) {
          res.status(400).type("text").send(`${service.name} did not connect: ${String(req.query.error ?? "no code")}`);
          return;
        }
        try {
          const t = await tokenRequest(service, instance.options, ctx, {
            grant_type: "authorization_code",
            code: String(req.query.code),
            redirect_uri: redirectUri(ctx, instance.id),
          });
          if (!t.refresh_token) throw new Error(`${service.name} returned no refresh token`);
          await ctx.store.set("refresh_token", t.refresh_token);
          ctx.log(`${instance.id}: connected to ${service.name}`);
          // A page with a link, not a redirect: the owner cookie (SameSite=Strict) is not sent on a
          // redirect chain that began at the service, so /admin would ask to sign in again.
          res
            .status(200)
            .set({ "Content-Security-Policy": "default-src 'none'", "Cache-Control": "no-store" })
            .type("html")
            .send(page(`${service.name} connected`, `${service.name} is connected.`));
        } catch (err) {
          ctx.log(`${instance.id}: ${String(err)}`);
          res.status(502).type("text").send(`${service.name} sign-in failed. Check the client id, secret and redirect URI.`);
        }
      });
    },
  };
}
