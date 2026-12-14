/**
 * Spotify: what is playing now, and what you played recently.
 *
 * Spotify requires OAuth. You create your own (free) app at developer.spotify.com, then connect
 * your account once from GroundSnap's admin page ("Connect" next to the Spotify feed). GroundSnap
 * keeps the refresh token on your server; Spotify never sees GroundSnap's own clients.
 *
 * In the Spotify app settings, add this redirect URI:  <PUBLIC_URL>/plugins/<feed id>/callback
 * Spotify only accepts https redirect URIs, or loopback ones written with an IP address
 * (http://127.0.0.1:8080/...), not "localhost". Check Spotify's current rules for development-mode
 * apps (how many users, whether they must be added in the dashboard) when you create the app.
 *
 * Options:
 *   clientId, clientSecret: from your Spotify app ("env:VAR" to read them from the environment).
 */
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { FeedItem } from "../../core/feeds.js";
import { FeedListWidget } from "../../core/feed-widgets.js";
import { definePlugin, descriptorOf, type PluginContext } from "../types.js";

const options = z.object({
  clientId: z.string().min(10),
  clientSecret: z.string().min(10),
});
type Options = z.infer<typeof options>;

const AUTHORIZE_URL = "https://accounts.spotify.com/authorize";
const TOKEN_URL = "https://accounts.spotify.com/api/token";
const API = "https://api.spotify.com/v1";
const SCOPES = "user-read-currently-playing user-read-recently-played";
const STATE_TTL_MS = 10 * 60 * 1000;

const image = z.object({ url: z.string(), width: z.number().nullable().optional() });
const track = z.object({
  id: z.string().nullable(),
  name: z.string(),
  duration_ms: z.number(),
  external_urls: z.object({ spotify: z.string().optional() }).partial(),
  artists: z.array(z.object({ name: z.string() })),
  album: z.object({ name: z.string(), images: z.array(image) }).optional(),
});
type Track = z.infer<typeof track>;

const currentlyPlaying = z.object({
  is_playing: z.boolean(),
  progress_ms: z.number().nullable(),
  currently_playing_type: z.string().optional(),
  item: track.nullable(),
});
const recentlyPlayed = z.object({ items: z.array(z.object({ played_at: z.string(), track })) });
const tokenResponse = z.object({ access_token: z.string(), refresh_token: z.string().optional(), expires_in: z.number() });

const smallestCover = (t: Track) => [...(t.album?.images ?? [])].sort((a, b) => (a.width ?? 0) - (b.width ?? 0)).at(-2)?.url ?? t.album?.images[0]?.url;

function trackItem(t: Track, extra: Pick<FeedItem, "id" | "kind" | "publishedAt"> & { data?: Record<string, unknown> }): FeedItem {
  const cover = smallestCover(t);
  return {
    ...extra,
    title: t.name,
    subtitle: t.artists.map((a) => a.name).join(", "),
    ...(t.external_urls.spotify ? { url: t.external_urls.spotify } : {}),
    ...(cover ? { imageUrl: cover } : {}),
    data: { album: t.album?.name ?? null, duration_ms: t.duration_ms, ...extra.data },
  };
}

/** Turns Spotify's two responses into feed items. `current` is null when Spotify answered 204. */
export function parseSpotify(current: unknown | null, recent: unknown, now: Date): FeedItem[] {
  const items: FeedItem[] = [];
  if (current) {
    const c = currentlyPlaying.parse(current);
    if (c.item) {
      items.push(
        trackItem(c.item, {
          id: "now-playing",
          kind: "now_playing",
          publishedAt: now,
          data: { is_playing: c.is_playing, progress_ms: c.progress_ms },
        }),
      );
    }
  }
  for (const r of recentlyPlayed.parse(recent).items) {
    items.push(trackItem(r.track, { id: `${r.played_at}-${r.track.id ?? r.track.name}`, kind: "track", publishedAt: new Date(r.played_at) }));
  }
  return items;
}

const basicAuth = (o: Options) => `Basic ${Buffer.from(`${o.clientId}:${o.clientSecret}`).toString("base64")}`;
const redirectUri = (ctx: PluginContext, instanceId: string) => new URL(`/plugins/${instanceId}/callback`, ctx.publicUrl).href;

async function tokenRequest(ctx: PluginContext, o: Options, body: URLSearchParams) {
  const res = await ctx.fetch(TOKEN_URL, {
    method: "POST",
    headers: { authorization: basicAuth(o), "content-type": "application/x-www-form-urlencoded" },
    body,
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Spotify token endpoint: HTTP ${res.status}`);
  return tokenResponse.parse(await res.json());
}

export default definePlugin({
  apiVersion: 1,
  id: "spotify",
  name: "Spotify",
  description: "Now playing and recently played, from your own Spotify app. Connect your account once from the admin page.",
  domain: "media",
  defaultRefreshMinutes: 5,
  options,

  createSource(instance, ctx) {
    let access: { token: string; expiresAt: number } | undefined;

    async function accessToken(): Promise<string> {
      if (access && access.expiresAt > ctx.clock.now().getTime() + 30_000) return access.token;
      const refresh = await ctx.store.get("refresh_token");
      if (!refresh) throw new Error("Spotify is not connected yet: use Connect on the admin page");
      const t = await tokenRequest(ctx, instance.options, new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh }));
      // Spotify may rotate the refresh token; keep the newest one.
      if (t.refresh_token) await ctx.store.set("refresh_token", t.refresh_token);
      access = { token: t.access_token, expiresAt: ctx.clock.now().getTime() + t.expires_in * 1000 };
      return access.token;
    }

    async function get(path: string): Promise<unknown | null> {
      const res = await ctx.fetch(`${API}${path}`, {
        headers: { authorization: `Bearer ${await accessToken()}` },
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status === 204) return null;
      if (res.status === 401) access = undefined;
      if (!res.ok) throw new Error(`Spotify ${path}: HTTP ${res.status}`);
      return res.json();
    }

    return {
      descriptor: descriptorOf({ id: "spotify", domain: "media" }, instance),
      async fetchItems() {
        const current = await get("/me/player/currently-playing");
        const recent = await get("/me/player/recently-played?limit=20");
        return parseSpotify(current, recent ?? { items: [] }, ctx.clock.now());
      },
    };
  },

  createWidgets({ feeds, clock, instances }) {
    if (instances.length === 0) return [];
    return [
      new FeedListWidget(feeds, clock, {
        id: "spotify-now",
        title: "Listening",
        sourceIds: instances.map((i) => i.id),
        query: () => ({ kinds: ["now_playing", "track"], limit: 8 }),
        highlight: (items) => items.find((i) => i.kind === "now_playing"),
        refreshMinutes: 5,
        max: { small: 0, medium: 2, large: 6 },
      }),
    ];
  },

  setup: {
    async status(_instance, ctx) {
      const connected = Boolean(await ctx.store.get("refresh_token"));
      return connected ? { connected } : { connected, detail: "Not connected: click Connect to sign in with Spotify." };
    },

    routes(router, instance, ctx, requireOwner) {
      // Owner only: start the Spotify sign-in.
      router.get("/connect", requireOwner, async (_req, res) => {
        const state = randomBytes(24).toString("base64url");
        await ctx.store.set(`state:${state}`, String(ctx.clock.now().getTime() + STATE_TTL_MS));
        const url = new URL(AUTHORIZE_URL);
        url.search = new URLSearchParams({
          response_type: "code",
          client_id: instance.options.clientId,
          scope: SCOPES,
          redirect_uri: redirectUri(ctx, instance.id),
          state,
        }).toString();
        res.redirect(302, url.href);
      });

      // Spotify sends the browser back here. The owner cookie is SameSite=Strict and is not sent on
      // this cross-site redirect, so the single-use state (only an owner can create one) is the check.
      router.get("/callback", async (req, res) => {
        const state = String(req.query.state ?? "");
        const expires = state ? await ctx.store.get(`state:${state}`) : undefined;
        if (state) await ctx.store.delete(`state:${state}`);
        if (!expires || Number(expires) < ctx.clock.now().getTime()) {
          res.status(400).type("text").send("This sign-in link expired. Start again from the admin page.");
          return;
        }
        if (req.query.error || !req.query.code) {
          res.status(400).type("text").send(`Spotify did not connect: ${String(req.query.error ?? "no code")}`);
          return;
        }
        try {
          const t = await tokenRequest(
            ctx,
            instance.options,
            new URLSearchParams({ grant_type: "authorization_code", code: String(req.query.code), redirect_uri: redirectUri(ctx, instance.id) }),
          );
          if (!t.refresh_token) throw new Error("Spotify returned no refresh token");
          await ctx.store.set("refresh_token", t.refresh_token);
          ctx.log(`spotify ${instance.id}: connected`);
          // A page with a link, not a redirect: the owner cookie (SameSite=Strict) is not sent on a
          // redirect chain that began on Spotify, so /admin would ask to sign in again.
          res
            .status(200)
            .set({ "Content-Security-Policy": "default-src 'none'", "Cache-Control": "no-store" })
            .type("html")
            .send('<!doctype html><meta charset="utf-8"><title>Spotify connected</title><p>Spotify is connected.</p><p><a href="/admin">Back to the admin page</a></p>');
        } catch (err) {
          ctx.log(`spotify ${instance.id}: ${String(err)}`);
          res.status(502).type("text").send("Spotify sign-in failed. Check the client id, secret and redirect URI.");
        }
      });
    },
  },
});
