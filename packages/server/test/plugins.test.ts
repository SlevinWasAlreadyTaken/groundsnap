import { readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { InMemoryAuditLog, InMemoryEventRepository } from "../src/adapters/storage/memory.js";
import { InMemoryFeedRepository } from "../src/adapters/storage/feeds.js";
import { InMemoryPluginStore } from "../src/adapters/storage/plugin-store.js";
import { resolveSecrets } from "../src/config.js";
import { CalendarService } from "@groundsnap/core";
import { FeedService } from "@groundsnap/core";
import { WidgetRegistry } from "@groundsnap/core";
import type { Principal } from "../src/auth/principal.js";
import { buildMcpServer } from "../src/interfaces/mcp/server.js";
import { parseAniList } from "@groundsnap/plugin-anilist";
import { buildFeeds, BUILTIN_PLUGINS, loadPlugins, type FeedInstanceConfig } from "../src/plugins/host.js";
import { parseSpotify } from "@groundsnap/plugin-spotify";
import { parseYouTubeFeed } from "@groundsnap/plugin-youtube";
import { fixedClock } from "./helpers.js";

const PLUGIN_OF: Record<string, string> = { "youtube.xml": "youtube", "anilist.json": "anilist", "spotify-current.json": "spotify", "spotify-recent.json": "spotify" };
const fixture = (name: string) => readFileSync(new URL(`../../../plugins/${PLUGIN_OF[name]}/fixtures/${name}`, import.meta.url), "utf8");
const json = (name: string) => JSON.parse(fixture(name)) as unknown;
const NOW = "2026-12-15T08:00:00Z";
const CHANNEL = "UCaaaaaaaaaaaaaaaaaaaaaa";

/** A fetch that answers from fixtures by URL and never touches the network. */
function fakeFetch(calls: string[] = []): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push(url);
    if (url.startsWith("https://www.youtube.com/feeds/videos.xml?channel_id=" + CHANNEL)) return new Response(fixture("youtube.xml"));
    if (url.startsWith("https://www.youtube.com/feeds/")) return new Response("gone", { status: 404 });
    if (url === "https://graphql.anilist.co") return Response.json(json("anilist.json"));
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;
}

describe("feed parsers", () => {
  it("reads a YouTube channel feed", () => {
    const items = parseYouTubeFeed(fixture("youtube.xml"));
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      id: "vid000000001",
      kind: "video",
      title: "Bread in 10 minutes <really>",
      subtitle: "Test Kitchen & Co",
      url: "https://www.youtube.com/watch?v=vid000000001",
      imageUrl: "https://i1.ytimg.com/vi/vid000000001/hqdefault.jpg",
      data: { views: 1234 },
    });
    expect(items[0]!.publishedAt?.toISOString()).toBe("2026-12-14T17:00:00.000Z");
  });

  it("reads an AniList watch list, skipping shows with nothing left to air", () => {
    const items = parseAniList(json("anilist.json"));
    expect(items.map((i) => i.id)).toEqual(["101-11", "202-4"]);
    expect(items[0]).toMatchObject({ title: "Test Anime", subtitle: "Episode 11 of 12", data: { episode: 11, progress: 9, behind: 1 } });
    expect(items[0]!.startsAt?.toISOString()).toBe("2026-12-16T16:00:00.000Z");
    expect(items[1]).toMatchObject({ title: "Nagai Shiriizu", subtitle: "Episode 4" });
  });

  it("reads Spotify now playing and recently played", () => {
    const items = parseSpotify(json("spotify-current.json"), json("spotify-recent.json"), new Date(NOW));
    expect(items.map((i) => i.kind)).toEqual(["now_playing", "track", "track"]);
    expect(items[0]).toMatchObject({
      title: "Morning Tune",
      subtitle: "Artist A, Artist B",
      imageUrl: "https://img.example/300.jpg",
      data: { is_playing: true, progress_ms: 61000, album: "Album X" },
    });
    expect(items[2]).toMatchObject({ title: "First Song" });
    expect(items[2]!.url).toBeUndefined();
    // 204 from Spotify: nothing playing.
    expect(parseSpotify(null, { items: [] }, new Date(NOW))).toEqual([]);
  });
});

describe("plugin host", () => {
  const configs: FeedInstanceConfig[] = [
    { id: "yt", label: "YouTube", plugin: "youtube", options: { channels: [CHANNEL, "UCbbbbbbbbbbbbbbbbbbbbbb"] } },
    { id: "anime", label: "Anime", plugin: "anilist", options: { user: "someone" } },
  ];
  const deps = (calls?: string[]) => ({
    clock: fixedClock(NOW),
    fetch: fakeFetch(calls),
    publicUrl: new URL("http://localhost:8080"),
    storeFor: () => new InMemoryPluginStore(),
    log: () => {},
  });

  it("builds sources and widgets, syncs them, and tolerates one dead channel", async () => {
    const calls: string[] = [];
    const built = buildFeeds(configs, BUILTIN_PLUGINS, deps(calls));
    const feeds = new FeedService(built.sources, new InMemoryFeedRepository(), fixedClock(NOW));
    const results = await feeds.syncDue();
    expect(results).toEqual([
      { sourceId: "yt", ok: true, count: 2 },
      { sourceId: "anime", ok: true, count: 2 },
    ]);
    expect(calls).toHaveLength(3);
    // Not due again yet: nothing is fetched.
    expect((await feeds.syncDue()).every((r) => r.skipped)).toBe(true);

    const widgets = new WidgetRegistry(built.widgets(feeds));
    expect(widgets.list().map((w) => w.id)).toEqual(["youtube-latest", "anime-week"]);

    const videos = await widgets.get("youtube-latest")!.snapshot();
    // The video from November is older than 14 days.
    expect((videos.data.items as { title: string }[]).map((i) => i.title)).toEqual(["Bread in 10 minutes <really>"]);
    expect(videos.data.sources).toMatchObject({ yt: { last_success_at: "2026-12-15T08:00:00.000Z", last_error: null } });

    const anime = await widgets.get("anime-week")!.snapshot();
    // Episode 4 airs on the 23rd, outside the 7-day window.
    expect((anime.data.items as { title: string }[]).map((i) => i.title)).toEqual(["Test Anime"]);
  });

  it("records a failure without stopping other feeds", async () => {
    const broken: FeedInstanceConfig[] = [
      ...configs.slice(1),
      { id: "dead", label: "Dead", plugin: "youtube", options: { channels: ["UCbbbbbbbbbbbbbbbbbbbbbb"] } },
    ];
    const built = buildFeeds(broken, BUILTIN_PLUGINS, deps());
    const feeds = new FeedService(built.sources, new InMemoryFeedRepository(), fixedClock(NOW));
    const results = await feeds.syncDue();
    expect(results[0]).toMatchObject({ sourceId: "anime", ok: true });
    expect(results[1]).toMatchObject({ sourceId: "dead", ok: false, error: expect.stringContaining("HTTP 404") });
    expect((await feeds.freshness()).dead).toMatchObject({ last_success_at: null, last_error: expect.stringContaining("404") });
  });

  it("rejects bad config without echoing option values", () => {
    expect(() => buildFeeds([{ id: "x", label: "X", plugin: "nope", options: {} }], BUILTIN_PLUGINS, deps())).toThrow(/unknown plugin "nope"/);
    expect(() => buildFeeds([configs[0]!, configs[0]!], BUILTIN_PLUGINS, deps())).toThrow(/Two feeds use the id "yt"/);
    const secret = "very-secret-client-secret-value";
    let message = "";
    try {
      buildFeeds([{ id: "s", label: "S", plugin: "spotify", options: { clientId: "short", clientSecret: secret } }], BUILTIN_PLUGINS, deps());
    } catch (err) {
      message = String(err);
    }
    expect(message).toMatch(/invalid options at clientId/);
    expect(message).not.toContain(secret);
  });

  it("loads a community plugin module and checks its API version", async () => {
    const good = new URL("./fixtures/plugin-hello.mjs", import.meta.url).pathname;
    const all = await loadPlugins([good]);
    expect(all.map((p) => p.id)).toEqual(["google-calendar", "alertmanager", "youtube", "anilist", "spotify", "hello"]);
    const built = buildFeeds([{ id: "hi", label: "Hi", plugin: "hello", options: { name: "Ada" } }], all, deps());
    expect(await built.sources[0]!.fetchItems!()).toEqual([{ id: "hello", kind: "note", title: "Hello, Ada" }]);

    const bad = new URL("./fixtures/plugin-old-api.mjs", import.meta.url).pathname;
    await expect(loadPlugins([bad])).rejects.toThrow(/plugin API 0/);
  });

  it("resolves env: secrets anywhere in options", () => {
    const env = { A: "alpha", B: "beta" };
    expect(resolveSecrets({ x: "env:A", list: ["env:B", "plain"], n: 3, deep: { y: "env:A" } }, env)).toEqual({
      x: "alpha",
      list: ["beta", "plain"],
      n: 3,
      deep: { y: "alpha" },
    });
    expect(() => resolveSecrets({ x: "env:MISSING" }, env)).toThrow(/MISSING is not set/);
  });
});

describe("feed MCP tools", () => {
  async function connect(principal: Principal) {
    const clock = fixedClock(NOW);
    const built = buildFeeds(
      [
        { id: "yt", label: "YouTube", plugin: "youtube", options: { channels: [CHANNEL] } },
        { id: "anime", label: "Anime", plugin: "anilist", options: { user: "someone" } },
      ],
      BUILTIN_PLUGINS,
      { clock, fetch: fakeFetch(), publicUrl: new URL("http://localhost:8080"), storeFor: () => new InMemoryPluginStore(), log: () => {} },
    );
    const feeds = new FeedService(built.sources, new InMemoryFeedRepository(), clock);
    await feeds.syncDue();
    const audit = new InMemoryAuditLog();
    const calendar = new CalendarService(new InMemoryEventRepository(), clock);
    const server = buildMcpServer({ calendar, feeds, widgets: new WidgetRegistry([]), audit, clock }, principal);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    return { client, audit };
  }
  const parse = (r: unknown) => JSON.parse(((r as { content: { text: string }[] }).content)[0]!.text);

  it("are only offered with media:read or mail:read", async () => {
    const { client } = await connect({ clientId: "c", scopes: ["calendar:read"] });
    expect((await client.listTools()).tools.map((t) => t.name)).not.toContain("get_feed_items");
  });

  it("list feeds and return items, newest first or by air time", async () => {
    const { client, audit } = await connect({ clientId: "c", scopes: ["media:read"] });
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(["get_feed_items", "list_feeds"]);

    const list = parse(await client.callTool({ name: "list_feeds", arguments: {} }));
    expect(list.map((f: { id: string }) => f.id)).toEqual(["yt", "anime"]);

    const videos = parse(await client.callTool({ name: "get_feed_items", arguments: { feed_ids: ["yt"], limit: 1 } }));
    expect(videos).toHaveLength(1);
    expect(videos[0]).toMatchObject({ source: "yt", kind: "video", title: "Bread in 10 minutes <really>" });

    const upcoming = parse(
      await client.callTool({
        name: "get_feed_items",
        arguments: { kinds: ["episode"], starts_from: "2026-12-15T00:00:00Z", starts_to: "2026-12-31T00:00:00Z" },
      }),
    );
    expect(upcoming.map((i: { title: string }) => i.title)).toEqual(["Test Anime", "Nagai Shiriizu"]);

    // A feed id the token may not read is ignored.
    expect(parse(await client.callTool({ name: "get_feed_items", arguments: { feed_ids: ["mail-alerts"] } }))).toEqual([]);
    expect(audit.entries.map((e) => e.action)).toEqual(["list_feeds", "get_feed_items", "get_feed_items", "get_feed_items"]);
  });

  it("do not show media feeds to a mail-only token", async () => {
    const { client } = await connect({ clientId: "c", scopes: ["mail:read"] });
    expect(parse(await client.callTool({ name: "list_feeds", arguments: {} }))).toEqual([]);
    expect(parse(await client.callTool({ name: "get_feed_items", arguments: {} }))).toEqual([]);
  });
});
