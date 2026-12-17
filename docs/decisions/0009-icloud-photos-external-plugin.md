# 0009 — iCloud Photos as an external plugin, fed by icloudpd

Status: accepted (2026-12-18). Point 4 replaced by [0011](0011-tailnet-identity.md): photos are served only to authorized callers.

## Context

The owner wants an "on this day" widget: photos taken on today's date in earlier years, from iCloud Photos. Apple has no public iCloud Photos API; only apps on the device (PhotoKit) can read the library. The ways in:

1. A Mac that syncs the library: read its Photos database. Reliable, but needs a Mac always on.
2. An iPhone Shortcut that posts the day's photos to a webhook each morning. Official, but the phone must run it.
3. icloudpd / pyicloud: sign in like icloud.com and download. Works on any server; unofficial, 2FA every ~2 months.

The owner chose 3. The owner also wants adapters to be implementations of the contract, not part of the server's code.

## Decision

1. icloudpd runs in its own container (compose profile `photos`) and mirrors the library into a volume (`YYYY/MM/DD`, medium size, no videos). It owns the Apple sign-in, the password (typed in its local web page) and the session. GroundSnap never handles Apple credentials.
2. The connector is an **external plugin** in `plugins/icloud-photos/`. It imports only types from `@groundsnap/core` and `@groundsnap/plugin-api` (erased at run time), plus `zod` and Node built-ins, and is loaded through the `plugins` list in the config. Node runs the TypeScript file directly (type stripping), so it needs no build. Its tests and contract suite live next to it.
3. A sync reads only today's month and day folders in earlier years: cheap on any library size. Items are `kind: "photo"`, marked `sensitive`, domain `media` (no new scope, so no change to the server).
4. Images are served by the plugin's own route, `/plugins/<id>/photo`, through signed, expiring links (HMAC with a random per-feed key kept in the plugin store). Widgets load images by URL and cannot send a token.

## Consequences

- No server code changed for this connector: it proves the plugin contract is enough for a new kind of source.
- Photos are readable with `media:read`. A dedicated `photos:read` scope would need a core change; worth it if the owner wants to grant media without photos.
- A signed link opens one photo for anyone holding it until it expires (48 h by default).
- When Apple breaks icloudpd, only downloads stop; the widget shows the last synced day and the admin page shows the error.
- Running a `.ts` plugin needs Node 22.18+ (the Docker image's Node 22 is newer). A plugin with relative imports would need `.ts` extensions; this one is a single file.
