# Plugins

A plugin adds one kind of **feed**: a source of items that are not calendar events (videos, anime episodes, songs, mail alerts). It can also add widgets that show those items, and a flow to connect an account.

GroundSnap pulls each feed on its own schedule and stores the result. Widgets and AI agents read that stored snapshot, so a client request never waits on YouTube or Spotify, and an outage there only makes the data older (the age is always shown).

> **Plugins run inside the server, with its rights.** A plugin can read your configuration, your database and the network. Only install plugins whose code you have read or whose author you trust.

## Built-in plugins

| Plugin | What it gives | Needs | Widget |
|---|---|---|---|
| `youtube` | Latest videos from chosen channels | Channel ids (`UC…`), no key | `youtube-latest` |
| `anilist` | Next episodes of the anime you follow, with air times | A public AniList user name, no token | `anime-week` |
| `spotify` | Now playing and recently played | Your own Spotify app (client id and secret) and a one-time sign-in | `spotify-now` |

Feeds are configured in `config/sources.json`:

```json
{
  "feeds": [
    { "id": "youtube", "label": "YouTube", "plugin": "youtube",
      "options": { "channels": ["UCxxxxxxxxxxxxxxxxxxxxxx"], "perChannel": 5 } },
    { "id": "anime", "label": "Anime", "plugin": "anilist", "options": { "user": "your-name" } },
    { "id": "spotify", "label": "Spotify", "plugin": "spotify",
      "options": { "clientId": "env:SPOTIFY_CLIENT_ID", "clientSecret": "env:SPOTIFY_CLIENT_SECRET" } }
  ]
}
```

- `id` is yours to choose (lowercase, digits, dashes). It appears in URLs and in the data.
- `refreshMinutes` overrides the plugin's default interval.
- Any string `"env:NAME"` in `options` is read from the environment, so secrets stay in `.env`.
- Bad options stop the server at start-up with the path of the bad field, never its value.

### YouTube

Find a channel id on the channel page: *About*, *Share channel*, *Copy channel ID*. GroundSnap reads `https://www.youtube.com/feeds/videos.xml?channel_id=…`, the public feed YouTube offers for every channel. If one channel fails, the others still show.

### AniList

Crunchyroll has no public API. Keep your watch list on [AniList](https://anilist.co) (it imports from MyAnimeList) and make the list public. Air times are the original broadcast; simulcasts usually follow within hours. Each item says how many aired episodes you have not watched yet (`data.behind`).

### Spotify

1. At developer.spotify.com, create an app. Choose the Web API.
2. Add the redirect URI `<PUBLIC_URL>/plugins/<feed id>/callback`, for example `https://home.example/plugins/spotify/callback`. Spotify accepts https addresses, and loopback addresses written with an IP (`http://127.0.0.1:8080/...`), not `localhost`: if you run locally, set `PUBLIC_URL=http://127.0.0.1:8080`.
3. Put the client id and secret in `.env` as `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`.
4. On the admin page, click **Connect** next to the Spotify feed and sign in with Spotify.

A new Spotify app starts in development mode, which limits who can use it; check the current rules in Spotify's dashboard. For one person using their own app, it is enough.

GroundSnap asks for `user-read-currently-playing` and `user-read-recently-played` only. The refresh token is stored in GroundSnap's database; the client secret only ever goes to Spotify's token endpoint.

## Reading feeds

- **AI agents (MCP):** with the `media:read` scope (or `mail:read` for mail feeds), a client gets two tools: `list_feeds` and `get_feed_items` (filters: feed ids, kinds, `published_since`, or `starts_from` + `starts_to` for upcoming items).
- **Widgets:** with `widgets:read`, `GET /widgets/<id>/data`. Every feed widget returns `items`, the freshness of each feed under `sources`, and for some a `highlight` (Spotify's now playing).

Each item has the same shape:

```json
{
  "source": "anime", "kind": "episode", "title": "…", "subtitle": "Episode 11 of 12",
  "url": "…", "image_url": "…", "published_at": null, "starts_at": "2026-12-16T16:00:00.000Z",
  "sensitive": false, "data": { "episode": 11, "progress": 9, "behind": 1 }
}
```

`sensitive: true` marks items a lock screen or shared display should hide (a flat listing's address, for example).

## Writing a plugin

A plugin is an ES module whose default export follows the contract in [`src/plugins/types.ts`](../src/plugins/types.ts). Plain JavaScript works, no build step needed:

```js
// my-plugins/weather.mjs
import { z } from "zod";

export default {
  apiVersion: 1,                    // the plugin API this was written for
  id: "weather",                    // used as "plugin" in the config
  name: "Weather",
  description: "Today's forecast.",
  domain: "media",                  // which scope can read it: "media" or "mail"
  defaultRefreshMinutes: 60,
  options: z.object({ city: z.string() }),   // validated before the plugin runs

  createSource(instance, ctx) {
    return {
      descriptor: {
        id: instance.id, label: instance.label, plugin: "weather",
        domain: "media", refreshMinutes: instance.refreshMinutes,
      },
      async fetchItems() {
        const res = await ctx.fetch(`https://weather.example/today?city=${encodeURIComponent(instance.options.city)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);   // recorded, shown on the admin page
        const day = await res.json();
        return [{ id: day.date, kind: "forecast", title: `${day.max}° · ${day.summary}`, startsAt: new Date(day.date) }];
      },
    };
  },
};
```

Then list it in `config/sources.json`:

```json
{ "plugins": ["./my-plugins/weather.mjs"],
  "feeds": [{ "id": "weather", "label": "Weather", "plugin": "weather", "options": { "city": "Paris" } }] }
```

What the context gives a plugin:

| `ctx.` | Use |
|---|---|
| `fetch` | Use it instead of the global `fetch`, so tests can replace it. |
| `clock` | `ctx.clock.now()`, for the same reason. |
| `store` | A small key-value store for this feed instance (`get`, `set`, `delete`), kept in the database. For tokens and sign-in state. |
| `publicUrl` | The server's public origin, to build OAuth redirect URIs. |
| `log` | Log a message. Never log secrets. |

Optional parts:

- `createWidgets({ feeds, clock, instances })` returns widgets. Most are a `FeedListWidget` (see [`src/core/feed-widgets.ts`](../src/core/feed-widgets.ts)) with a query.
- `setup` adds an account connection: `status()` for the admin page, and `routes(router, instance, ctx, requireOwner)` mounted under `/plugins/<feed id>/`. A `connect` route is linked from the admin page. Protect owner-only routes with `requireOwner`. An OAuth callback arrives without the owner's cookie (it comes from another site), so check a single-use `state` you saved in `store` instead. The Spotify plugin is the reference.

Guidelines:

- Throw on failure; the host records the error and keeps the last good snapshot.
- Give items stable `id`s within the feed.
- Put the time an item happened in `publishedAt`, the time it will happen in `startsAt`.
- Keep `fetchItems` to a few requests; it runs every `refreshMinutes`.
- Test with a fixture and a fake `fetch` (see `test/plugins.test.ts`).

When the plugin API changes in a breaking way, `PLUGIN_API_VERSION` goes up and plugins written for an older version are refused at start-up with a clear message.
