# 0005 — Feeds and an in-process plugin system

Status: accepted (2026-12-14)

## Context

After calendars, the owner wants media and alerts on their widgets and in Claude: YouTube, anime episodes, Spotify, then alerts from mail (listings, train tickets). Each service is different, and other people will want other services. Adding a new port and domain model for each would not scale, and the owner asked for a way to build "mods".

## Options

1. **One domain per service** (videos, episodes, tracks…). Precise types, but every new service touches the core, the MCP tools and the widget API.
2. **A generic feed domain plus plugins.** One `FeedItem` shape with common fields (title, subtitle, url, image, published/starts time, sensitive flag) and a free `data` object. A plugin turns a service into items.
3. **Out-of-process plugins** (separate containers or WebAssembly) with a wire protocol. Isolated, but far more work now, and slower to write a plugin.

## Decision

Option 2, in process.

- `src/core/feeds.ts` holds the feed domain: `FeedSource`, `FeedRepository`, `FeedService` (syncs feeds that are due, one failure never blocks the others, answers queries, reports freshness).
- Each feed belongs to a **domain** (`media` or `mail`) that maps to an OAuth scope (`media:read`, `mail:read`). MCP tools `list_feeds` and `get_feed_items` only show feeds of the domains the token holds.
- A **plugin** (`src/plugins/types.ts`, API version 1) gives: zod-validated options, `createSource`, optional `createWidgets`, optional `setup` (account connection routes under `/plugins/<feed id>/`). It gets an injected `fetch`, a clock and a per-instance key-value store.
- Built-in plugins: YouTube (public channel feeds, no key), AniList (public GraphQL, no token; replaces Crunchyroll, which has no API), Spotify (authorization code flow run by GroundSnap, refresh token kept in the plugin store).
- Community plugins are ES modules listed under `plugins` in the config. The host checks the API version and refuses unknown or duplicate ids.

## Consequences

- A new service is usually one file and a fixture test, with no change to the core, the MCP tools or the widget API.
- Plugins run with the server's rights. The docs say so plainly: only install trusted code. Isolation (option 3) can come later behind the same contract if third-party plugins become common.
- Option values are never echoed in errors, because they can hold secrets.
- The generic shape loses some typing; service-specific fields live in `data`, documented per plugin.
- Spotify's OAuth callback cannot rely on the owner cookie (SameSite=Strict is not sent on a cross-site redirect), so a single-use `state` that only the owner can create protects it.
