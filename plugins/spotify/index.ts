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
import { z } from "zod";
import type { FeedItem } from "@groundsnap/core";
import { FeedListWidget } from "@groundsnap/core";
import { oauthAccess, oauthSetup, type OAuthService } from "@groundsnap/plugin-api";
import { definePlugin, descriptorOf } from "@groundsnap/plugin-api";

const options = z.object({
  clientId: z.string().min(10),
  clientSecret: z.string().min(10),
});
type Options = z.infer<typeof options>;

const AUTHORIZE_URL = "https://accounts.spotify.com/authorize";
const TOKEN_URL = "https://accounts.spotify.com/api/token";
const API = "https://api.spotify.com/v1";
const SCOPES = "user-read-currently-playing user-read-recently-played";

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

const SPOTIFY: OAuthService = {
  name: "Spotify",
  authorizeUrl: AUTHORIZE_URL,
  tokenUrl: TOKEN_URL,
  scopes: SCOPES,
  clientAuth: "basic",
};

export default definePlugin({
  apiVersion: 1,
  id: "spotify",
  name: "Spotify",
  description: "Now playing and recently played, from your own Spotify app. Connect your account once from the admin page.",
  domain: "media",
  defaultRefreshMinutes: 5,
  options,

  createSource(instance, ctx) {
    const access = oauthAccess(SPOTIFY, instance, ctx);

    async function get(path: string): Promise<unknown | null> {
      const res = await ctx.fetch(`${API}${path}`, {
        headers: { authorization: `Bearer ${await access.token()}` },
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status === 204) return null;
      if (res.status === 401) access.invalidate();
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

  setup: oauthSetup(SPOTIFY),
});
