/**
 * YouTube: latest videos from chosen channels, through each channel's public Atom feed
 * (https://www.youtube.com/feeds/videos.xml?channel_id=...). No API key, no Google account.
 *
 * Options:
 *   channels: channel ids ("UC..."). On a channel page: About > Share channel > Copy channel ID.
 *   perChannel: how many recent videos to keep per channel (default 5, the feed has 15).
 */
import { z } from "zod";
import type { FeedItem } from "../../core/feeds.js";
import { FeedListWidget } from "../../core/feed-widgets.js";
import { definePlugin, descriptorOf } from "../types.js";
import { attr, blocks, text } from "../xml.js";

const options = z.object({
  channels: z.array(z.string().regex(/^UC[A-Za-z0-9_-]{22}$/, "a channel id looks like UC followed by 22 characters")).min(1),
  perChannel: z.number().int().min(1).max(15).default(5),
});

export function parseYouTubeFeed(xml: string): FeedItem[] {
  const channel = text(xml.split("<entry")[0] ?? "", "title");
  return blocks(xml, "entry").flatMap((entry): FeedItem[] => {
    const videoId = text(entry, "yt:videoId");
    const title = text(entry, "title") ?? text(entry, "media:title");
    if (!videoId || !title) return [];
    const author = text(blocks(entry, "author")[0] ?? "", "name") ?? channel;
    const published = text(entry, "published");
    const thumbnail = attr(entry, "media:thumbnail", "url");
    const views = attr(entry, "media:statistics", "views");
    return [
      {
        id: videoId,
        kind: "video",
        title,
        ...(author ? { subtitle: author } : {}),
        url: attr(entry, "link", "href", (a) => /rel="alternate"/.test(a)) ?? `https://www.youtube.com/watch?v=${videoId}`,
        ...(thumbnail ? { imageUrl: thumbnail } : {}),
        ...(published ? { publishedAt: new Date(published) } : {}),
        ...(views ? { data: { views: Number(views) } } : {}),
      },
    ];
  });
}

export default definePlugin({
  apiVersion: 1,
  id: "youtube",
  name: "YouTube",
  description: "Latest videos from the channels you choose, from YouTube's public feeds. No key needed.",
  domain: "media",
  defaultRefreshMinutes: 30,
  options,
  createSource(instance, ctx) {
    return {
      descriptor: descriptorOf({ id: "youtube", domain: "media" }, instance),
      async fetchItems() {
        const results = await Promise.allSettled(
          instance.options.channels.map(async (id) => {
            const res = await ctx.fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${id}`, {
              signal: AbortSignal.timeout(20_000),
            });
            if (!res.ok) throw new Error(`channel ${id}: HTTP ${res.status}`);
            return parseYouTubeFeed(await res.text()).slice(0, instance.options.perChannel);
          }),
        );
        const failed = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
        // One dead channel should not empty the widget; all of them failing is an error.
        if (failed.length === results.length) throw failed[0]!.reason;
        for (const f of failed) ctx.log(`youtube ${instance.id}: ${String(f.reason)}`);
        return results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
      },
    };
  },
  createWidgets({ feeds, clock, instances }) {
    if (instances.length === 0) return [];
    return [
      new FeedListWidget(feeds, clock, {
        id: "youtube-latest",
        title: "New videos",
        sourceIds: instances.map((i) => i.id),
        query: (now) => ({ kinds: ["video"], publishedSince: new Date(now.getTime() - 14 * 86_400_000), limit: 10 }),
        refreshMinutes: 30,
        max: { small: 1, medium: 3, large: 6 },
      }),
    ];
  },
});
