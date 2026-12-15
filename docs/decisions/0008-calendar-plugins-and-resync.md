# 0008 — Calendar plugins, and pushes that trigger a resync

Status: accepted (2026-12-15)

## Context

Calendars are the first use case. The iCal links (Proton, Google's secret address) work but can be hours late for Google. Google's Calendar API is fresh and can push, but:

- It is a calendar source, while plugins (0005) could only make feeds.
- Its push (a "watch channel") carries no data: it only says "this calendar changed". Microsoft Graph and Gmail (via Pub/Sub) behave the same. Decision 0007's pushes carry the changed items.

## Decision

1. A plugin can declare `domain: "calendar"` and provide `createCalendarSource` instead of `createSource`. Its instances are configured under `sources`, next to the iCal calendars, and join the same `SyncService`, so merging, dedup, `calendar:read`, MCP tools and widgets work unchanged.
2. A webhook's `receive` may return `RESYNC` instead of changes. The HTTP layer then runs that source's pull at once (`SyncService.syncSource` or `FeedService.syncOne`). Concurrent resyncs of one source share one run.
3. Webhooks work the same for calendar sources and feeds: `POST /hooks/<id>`, `webhookSecret`, limits, audit.
4. A plugin that registers its webhook with the tool by API gets `ctx.webhook = { url, secret }`. Google's channel token is the secret, so the standard check applies.
5. The OAuth "Connect" flow used by Spotify becomes a shared helper (`oauth-connect.ts`), reused by Google.

## Consequences

- One notification costs one pull of that calendar (one or a few API calls). Google rate-limits notifications, so a burst is cheap; the coalescing keeps it to one pull in flight.
- The scheduled pull stays the safety net: a missed notification, an expired channel or a failed renewal only makes data older, and the admin page says which.
- Google push needs a public https address; without one the plugin is pull-only, and says so.
- Calendar plugins share the sync interval of the iCal sources (no per-source interval yet).
