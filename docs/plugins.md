# Plugins

A plugin adds one kind of **feed**: a source of items that are not calendar events (monitoring alerts, videos, songs, mail alerts), or one kind of **calendar source** (`domain: "calendar"`), whose events merge with the iCal calendars. It can also add widgets that show those items, a flow to connect an account, and a webhook receiver.

Data reaches a feed in one or both ways:

- **Pull:** GroundSnap asks the tool on the feed's schedule and stores the full answer (a snapshot).
- **Push:** the tool calls GroundSnap's webhook when something changes (`POST /hooks/<feed id>`), and GroundSnap applies the change.

With both, the scheduled pull is a resync that corrects any missed push. Widgets and AI agents always read the stored data, so a client request never waits on the outside tool, and an outage there only makes the data older (the age is always shown).

> **Plugins run inside the server, with its rights.** A plugin can read your configuration, your database and the network. Only install plugins whose code you have read or whose author you trust.

## Built-in plugins

| Plugin | What it gives | Needs | Widget |
|---|---|---|---|
| `youtube` | Latest videos from chosen channels | Channel ids (`UC…`), no key | `youtube-latest` |
| `anilist` | Next episodes of the anime you follow, with air times | A public AniList user name, no token | `anime-week` |
| `spotify` | Now playing and recently played | Your own Spotify app (client id and secret) and a one-time sign-in | `spotify-now` |
| `alertmanager` | Prometheus alerts firing now, by push, pull or both | A webhook secret, and/or Alertmanager's URL | `alerts-now` |
| `google-calendar` | A Google calendar through the Calendar API, with push updates | Your own Google Cloud OAuth client and a one-time sign-in | `agenda-today` (calendar) |

Step-by-step setup for each, with links to the pages to visit: [setup/](setup/README.md).

Each feed is a `Feed` object in the configuration ([configuration.md](configuration.md)):

```yaml
apiVersion: groundsnap.dev/v1alpha1
kind: Feed
metadata:
  name: spotify
spec:
  label: Spotify
  plugin: spotify
  options:
    clientId: { valueFrom: { env: SPOTIFY_CLIENT_ID } }
    clientSecret: { valueFrom: { file: /run/secrets/spotify_client_secret } }
```

- `metadata.name` is yours to choose (lowercase, digits, dashes). It is the feed's id in URLs and in the data.
- `spec.refreshMinutes` overrides the plugin's default interval.
- A secret reference (`{ valueFrom: { env: NAME } }` or `{ valueFrom: { file: PATH } }`) can stand wherever a string goes in `options`.
- `spec.webhookSecret` (a secret reference, not in `options`) turns on the feed's webhook; see below.
- Bad options stop the server at start-up with the path of the bad field, never its value.

### Google Calendar

A **calendar** plugin: configure it as a `Calendar` object, not a `Feed`. Its events are merged and deduplicated with the others (a meeting in Google and Proton shows once) and read with `calendar:read`.

```yaml
apiVersion: groundsnap.dev/v1alpha1
kind: Calendar
metadata:
  name: google
spec:
  label: Google
  plugin: google-calendar
  webhookSecret: { valueFrom: { env: GOOGLE_CALENDAR_WEBHOOK_SECRET } }
  options:
    clientId: { valueFrom: { env: GOOGLE_CLIENT_ID } }
    clientSecret: { valueFrom: { env: GOOGLE_CLIENT_SECRET } }
    calendarId: primary
```

- Pull: `events.list` over the sync window, at every calendar sync. Scope `calendar.events.readonly` only.
- Push: with `webhookSecret` and an https `publicUrl`, the plugin opens a Google watch channel to `/hooks/<id>` and renews it a day before it expires. Google's notification carries no data, only "something changed", so the plugin answers `RESYNC` and GroundSnap pulls that calendar at once. The channel token is the webhook secret.
- The admin page says which mode is on: *Push on until …*, *Pull only …*, or *Push failed, pull still works: …*.

Setup: [setup/google-calendar.md](setup/google-calendar.md).

### Alertmanager (Prometheus)

Readable with the `ops:read` scope. Push and pull can be used alone or together:

```yaml
apiVersion: groundsnap.dev/v1alpha1
kind: Feed
metadata:
  name: prod
spec:
  label: Production
  plugin: alertmanager
  webhookSecret: { valueFrom: { env: ALERTMANAGER_WEBHOOK_SECRET } }
  options:
    url: http://alertmanager:9093
```

- **Push** (alerts show within seconds): add a receiver in `alertmanager.yml`. Keep `send_resolved: true`, so resolved alerts disappear.

  ```yaml
  receivers:
    - name: groundsnap
      webhook_configs:
        - url: https://groundsnap.example/hooks/prod
          send_resolved: true
          http_config:
            authorization:
              type: Bearer
              credentials_file: /etc/alertmanager/groundsnap-secret   # same value as ALERTMANAGER_WEBHOOK_SECRET
  ```

  Then route the alerts you want to that receiver (with `continue: true` if they also go to your pager).
- **Pull** (works when Alertmanager cannot reach GroundSnap): set `options.url`. GroundSnap reads `GET /api/v2/alerts` every 5 minutes. `options.token` adds a Bearer token if Alertmanager sits behind an authenticating proxy. Silenced and inhibited alerts are left out unless `includeSuppressed` is true.

Each alert is an item of kind `alert`: the title is the `summary` annotation (or the alert name), the subtitle is severity, service or job, and instance, and `data` holds the severity, description, runbook URL and labels. The `alerts-now` widget puts the most severe, longest-running alert on top.

### YouTube

Find a channel id on the channel page: *About*, *Share channel*, *Copy channel ID*. GroundSnap reads `https://www.youtube.com/feeds/videos.xml?channel_id=…`, the public feed YouTube offers for every channel. If one channel fails, the others still show.

### AniList

Crunchyroll has no public API. Keep your watch list on [AniList](https://anilist.co) (it imports from MyAnimeList) and make the list public. Air times are the original broadcast; simulcasts usually follow within hours. Each item says how many aired episodes you have not watched yet (`data.behind`).

### Spotify

1. At developer.spotify.com, create an app. Choose the Web API.
2. Add the redirect URI `<publicUrl>/plugins/<feed id>/callback`, for example `https://home.example/plugins/spotify/callback`. Spotify accepts https addresses, and loopback addresses written with an IP (`http://127.0.0.1:8080/...`), not `localhost`: if you run locally, set `publicUrl: http://127.0.0.1:8080`.
3. Put the client id and secret in `.env` as `SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`.
4. On the admin page, click **Connect** next to the Spotify feed and sign in with Spotify.

A new Spotify app starts in development mode, which limits who can use it; check the current rules in Spotify's dashboard. For one person using their own app, it is enough.

GroundSnap asks for `user-read-currently-playing` and `user-read-recently-played` only. The refresh token is stored in GroundSnap's database; the client secret only ever goes to Spotify's token endpoint.

## Webhooks

Any feed whose plugin has a `webhook` accepts pushes at `POST <publicUrl>/hooks/<feed id>` once `webhookSecret` is set. The admin page shows the address.

- The caller sends `Authorization: Bearer <webhookSecret>`. A plugin for a tool that signs its payloads instead (an HMAC header, like GitHub or Stripe) checks the signature itself, with the same secret as the key.
- Bodies over 1 MB are refused; calls are rate limited and logged in the audit log (`webhook`, `webhook_rejected`).
- Answers: `202` with how many items were added or removed, `401` for a bad secret, `400` for a payload the plugin cannot read (never echoed back), `404` for an unknown feed.
- A secret must be at least 24 characters. Generate one with `openssl rand -base64 32`.
- Calendar plugins take pushes the same way, at `/hooks/<source id>`.

Two kinds of push:

- **With data** (Alertmanager): `receive` returns the changed items, applied at once.
- **Notify only** (Google Calendar, Microsoft Graph, Gmail via Pub/Sub): the call only says something changed. `receive` returns `RESYNC`, and GroundSnap runs that source's pull now. Concurrent resyncs of one source share one pull. A handshake or a stale call returns `{ upsert: [], remove: [] }`, which does nothing.

## Reading feeds

- **AI agents (MCP):** with the `media:read`, `mail:read` or `ops:read` scope, a client gets two tools: `list_feeds` and `get_feed_items` (filters: feed ids, kinds, `published_since`, or `starts_from` + `starts_to` for upcoming items).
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

## Where plugins live

Every plugin is a workspace package in `plugins/<id>/` (`@groundsnap/plugin-<id>`). It depends on `@groundsnap/core` and `@groundsnap/plugin-api` only, never on the server, and passes the contract suite in `plugins/<id>/contract.test.ts` ([development.md](development.md#contract-tests)).

- **Built-in** plugins (`google-calendar`, `alertmanager`, `youtube`, `anilist`, `spotify`) are dependencies of the server, listed in `BUILTIN_PLUGINS` (`packages/server/src/plugins/host.ts`).
- **External** plugins are loaded by path from the Server's `spec.plugins` list. In this repository: `icloud-photos` ([setup/icloud-photos.md](setup/icloud-photos.md)), loaded as `./plugins/icloud-photos/index.ts`. The image ships the `plugins/` folder.

An external plugin can be TypeScript (Node 22.18+ runs it directly, with type-only imports from the packages) or plain JavaScript.

## Writing a plugin

A plugin is an ES module whose default export follows the contract in [`packages/plugin-api/src/contract.ts`](../packages/plugin-api/src/contract.ts). Plain JavaScript works, no build step needed:

```js
// my-plugins/weather.mjs
import { z } from "zod";

export default {
  apiVersion: 1,                    // the plugin API this was written for
  id: "weather",                    // used as "plugin" in the config
  name: "Weather",
  description: "Today's forecast.",
  domain: "media",                  // which scope reads it: "media", "mail" or "ops"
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

Then list it in the Server's `spec.plugins` and add a Feed:

```yaml
# in the Server object:
spec:
  plugins:
    - ./my-plugins/weather.mjs
---
apiVersion: groundsnap.dev/v1alpha1
kind: Feed
metadata:
  name: weather
spec:
  label: Weather
  plugin: weather
  options:
    city: Paris
```

What the context gives a plugin:

| `ctx.` | Use |
|---|---|
| `fetch` | Use it instead of the global `fetch`, so tests can replace it. |
| `clock` | `ctx.clock.now()`, for the same reason. |
| `store` | A small key-value store for this feed instance (`get`, `set`, `delete`), kept in the database. For tokens and sign-in state. |
| `publicUrl` | The server's public origin, to build OAuth redirect URIs. |
| `log` | Log a message. Never log secrets. |
| `webhook` | `{ url, secret }` when the instance has a `webhookSecret`: the address and token to register with a tool that subscribes by API (Google's watch channels). |

Optional parts:

- `createWidgets({ feeds, clock, instances })` returns widgets. Most are a `FeedListWidget` (see [`packages/core/src/feed-widgets.ts`](../packages/core/src/feed-widgets.ts)) with a query.
- `webhook` adds push: `receive(req, instance, ctx)` turns the payload (`req.body`, parsed JSON; `req.raw`, the bytes) into `{ upsert: [...items], remove: [...ids] }`. The server handles the route, the secret, limits and audit. Return `RESYNC` (from `types.ts`) when the payload only says something changed. Add `verify(req, secret, instance, ctx)` (may be async) only for a tool that signs its payloads. A push-only plugin returns a source without `fetchItems`. The Alertmanager plugin is the reference.
- `createCalendarSource(instance, ctx)` instead of `createSource`, with `domain: "calendar"`, makes a calendar plugin: it returns `{ descriptor, fetchEvents(window) }` and is configured under `sources`. Google Calendar is the reference.
- `setup` adds an account connection. For a standard OAuth provider, `oauthSetup` and `oauthAccess` in [`packages/plugin-api/src/oauth-connect.ts`](../packages/plugin-api/src/oauth-connect.ts) do the whole flow (Spotify and Google use them).
- `setup`, written by hand: `status()` for the admin page, and `routes(router, instance, ctx, requireOwner, requireScope)` mounted under `/plugins/<feed id>/`. A `connect` route is linked from the admin page. Protect owner-only routes with `requireOwner`, and every route that returns data with `requireScope("media:read", ...)`: it admits only clients the owner authorized (token or allowed Tailscale device) with one of the scopes, and audits the call. If `requireScope` is missing (older server), mount no data route. The `icloud-photos` plugin is the reference. An OAuth callback arrives without the owner's cookie (it comes from another site), so check a single-use `state` you saved in `store` instead. The Spotify plugin is the reference.

Guidelines:

- Throw on failure; the host records the error and keeps the last good snapshot.
- Give items stable `id`s within the feed.
- Put the time an item happened in `publishedAt`, the time it will happen in `startsAt`.
- Keep `fetchItems` to a few requests; it runs every `refreshMinutes`.
- Add `contract.test.ts` with `pluginContract` and recorded fixtures; it must pass in CI.

When the plugin API changes in a breaking way, `PLUGIN_API_VERSION` goes up and plugins written for an older version are refused at start-up with a clear message.
