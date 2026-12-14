/**
 * AniList: the next episodes of the anime you are watching, with their air times.
 * Uses AniList's public GraphQL API (https://graphql.anilist.co). Reading a public list needs no token.
 *
 * Crunchyroll has no public API; keep your watch list on AniList (it can import from MyAnimeList)
 * and this plugin tells you when the next episode airs. Air times are the original Japanese
 * broadcast; simulcast platforms usually publish shortly after.
 *
 * Options:
 *   user: AniList user name (the list must be public).
 *   statuses: list statuses to follow (default CURRENT and REPEATING).
 */
import { z } from "zod";
import type { FeedItem } from "../../core/feeds.js";
import { FeedListWidget } from "../../core/feed-widgets.js";
import { definePlugin, descriptorOf } from "../types.js";

const STATUS = z.enum(["CURRENT", "PLANNING", "COMPLETED", "DROPPED", "PAUSED", "REPEATING"]);

const options = z.object({
  user: z.string().min(2).max(40),
  statuses: z.array(STATUS).min(1).default(["CURRENT", "REPEATING"]),
});

export const ANILIST_QUERY = `query ($user: String, $statuses: [MediaListStatus]) {
  MediaListCollection(userName: $user, type: ANIME, status_in: $statuses) {
    lists {
      entries {
        progress
        media {
          id
          siteUrl
          episodes
          title { romaji english }
          coverImage { medium }
          nextAiringEpisode { airingAt episode }
        }
      }
    }
  }
}`;

const response = z.object({
  data: z.object({
    MediaListCollection: z
      .object({
        lists: z.array(
          z.object({
            entries: z.array(
              z.object({
                progress: z.number().nullable(),
                media: z.object({
                  id: z.number(),
                  siteUrl: z.string().nullable(),
                  episodes: z.number().nullable(),
                  title: z.object({ romaji: z.string().nullable(), english: z.string().nullable() }),
                  coverImage: z.object({ medium: z.string().nullable() }).nullable(),
                  nextAiringEpisode: z.object({ airingAt: z.number(), episode: z.number() }).nullable(),
                }),
              }),
            ),
          }),
        ),
      })
      .nullable(),
  }),
});

export function parseAniList(json: unknown): FeedItem[] {
  const parsed = response.parse(json);
  const entries = parsed.data.MediaListCollection?.lists.flatMap((l) => l.entries) ?? [];
  return entries.flatMap(({ progress, media }): FeedItem[] => {
    const next = media.nextAiringEpisode;
    if (!next) return [];
    const title = media.title.english ?? media.title.romaji ?? `Anime ${media.id}`;
    const watched = progress ?? 0;
    return [
      {
        id: `${media.id}-${next.episode}`,
        kind: "episode",
        title,
        subtitle: media.episodes ? `Episode ${next.episode} of ${media.episodes}` : `Episode ${next.episode}`,
        ...(media.siteUrl ? { url: media.siteUrl } : {}),
        ...(media.coverImage?.medium ? { imageUrl: media.coverImage.medium } : {}),
        startsAt: new Date(next.airingAt * 1000),
        // Episodes already out that you have not watched yet.
        data: { episode: next.episode, progress: watched, behind: Math.max(0, next.episode - 1 - watched) },
      },
    ];
  });
}

export default definePlugin({
  apiVersion: 1,
  id: "anilist",
  name: "AniList",
  description: "Next episodes of the anime you follow on AniList, with air times. No token needed.",
  domain: "media",
  defaultRefreshMinutes: 60,
  options,
  createSource(instance, ctx) {
    return {
      descriptor: descriptorOf({ id: "anilist", domain: "media" }, instance),
      async fetchItems() {
        const res = await ctx.fetch("https://graphql.anilist.co", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ query: ANILIST_QUERY, variables: { user: instance.options.user, statuses: instance.options.statuses } }),
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) throw new Error(`AniList: HTTP ${res.status}`);
        return parseAniList(await res.json());
      },
    };
  },
  createWidgets({ feeds, clock, instances }) {
    if (instances.length === 0) return [];
    return [
      new FeedListWidget(feeds, clock, {
        id: "anime-week",
        title: "Episodes this week",
        sourceIds: instances.map((i) => i.id),
        query: (now) => ({
          kinds: ["episode"],
          startsBetween: { from: new Date(now.getTime() - 6 * 3600_000), to: new Date(now.getTime() + 7 * 86_400_000) },
          limit: 12,
        }),
        refreshMinutes: 60,
        max: { small: 1, medium: 3, large: 7 },
      }),
    ];
  },
});
